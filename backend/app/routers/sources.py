from __future__ import annotations

import asyncio
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import quote_plus, urlparse

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from supabase import Client

from app.config import get_settings
from app.db import get_user_db
from app.services.gov_compliance import run_gov_compliance_checks
from app.services.pdf_verifier import is_junk_pdf_candidate, verify_candidate_pdfs
from app.services.scan_analyzer import (
    analyze_scan_results,
    audit_and_plan_gap_fill,
    is_useful_photo_url,
    reconcile_audit_with_gemini,
    synthesize_with_gemini,
)
from app.services.web_research import (
    ddg_search_async,
    direct_fetch_pages,
    hop1_entity_planner,
    reddit_json_search,
    verify_hostel_photos_with_vision,
)

router = APIRouter(prefix='/sources', tags=['web sources'])
TINYFISH_SEARCH = 'https://api.search.tinyfish.ai'
TINYFISH_FETCH = 'https://api.fetch.tinyfish.ai'
NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse'
NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search'
SCAN_FRESH_DAYS = 180
MAX_FETCH_URLS = 11

TRUSTED_PORTAL_HOSTS = (
    'justdial.', 'magicbricks.', 'nobroker.', 'housing.com', '99acres.',
    'collegedunia.', 'shiksha.', 'sulekha.', 'zollege.',
    'hostel360.in', 'roomniva.com', 'propjd.com', 'magicpin.in',
    'yappe.in', 'cofynd.com', 'your-space.in', 'zolostays.com', 'stanzaliving.com',
)
GOV_REGULATORY_SUFFIXES = ('.gov.in', '.nic.in', '.delhi.gov.in')

STOP_TOKENS = {
    'hostel', 'pg', 'paying', 'guest', 'accommodation', 'stay', 'boys', 'girls',
    'co', 'living', 'coliving', 'of', 'in', 'the', 'near', 'at', 'for', 'and', 'delhi', 'new',
}

INSTITUTE_ALIASES: dict[str, tuple[str, ...]] = {
    'igdtuw': ('igdtuw', 'indira gandhi delhi technical', 'indira gandhi institute'),
    'nsut': ('nsut', 'nsit', 'netaji subhas'),
    'dtu': ('dtu', 'delhi technological university', 'dce'),
    'msit': ('msit', 'maharaja surajmal', 'surajmal', 'msi'),
    'mait': ('mait', 'maharaja agrasen'),
    'bpit': ('bpit', 'bhagwan parshuram'),
    'usict': ('usict', 'ggsipu', 'guru gobind singh indraprastha'),
    'iiitd': ('iiitd', 'iiit delhi', 'indraprastha institute of information technology'),
    'iitd': ('iitd', 'iit delhi'),
    'jnu': ('jnu', 'jawaharlal nehru university'),
    'jamia': ('jamia', 'jmi', 'jamia millia'),
    'du': ('delhi university', 'university of delhi'),
    'aud': ('aud.delhi.gov.in', 'ambedkar university'),
}

OFFICIAL_DOMAINS: dict[str, tuple[str, ...]] = {
    'igdtuw': ('igdtuw.ac.in',),
    'nsut': ('nsut.ac.in', 'nsit.ac.in'),
    'dtu': ('dtu.ac.in', 'hostels.dtu.ac.in'),
    'msit': ('msit.in', 'msijanakpuri.com', 'surajmalmemorial.org'),
    'mait': ('mait.ac.in',),
    'bpit': ('bpitindia.ac.in', 'bpitindia.com'),
    'usict': ('ipu.ac.in',),
    'iiitd': ('iiitd.ac.in',),
    'iitd': ('iitd.ac.in', 'home.iitd.ac.in'),
    'jnu': ('jnu.ac.in',),
    'jamia': ('jmi.ac.in',),
    'du': ('du.ac.in',),
    'aud': ('aud.delhi.gov.in', 'aud.ac.in'),
}

BLOCKED_PHOTO_HOSTS = (
    'zollege.', 'collegebatch.', 'careers360.',
    'shiksha.', 'collegedunia.', 'i.ytimg.com', 'img.youtube.com',
    'getmyuni.', 'collegepravesh.', 'sarvgyan.', 'jagranjosh.', 'vidyavision.',
    'universitykart.', 'admissionindia.', 'sulekha.',
    'booking.com', 'hostelworld.', 'agoda.',
    'reddit.com', 'redd.it', 'imgur.com', 'facebook.com', 'instagram.com',
)

OTHER_COLLEGE_PHOTO_TOKENS = (
    'amity', 'sharda', 'galgotias', 'bennett', 'manipal', 'vit.ac', 'srm', 'lpu',
    'chitkara', 'chandigarh', 'nitgoa', 'iitb', 'iitm', 'iitk',
    'header-image', 'home-banners', 'ico-skip', 'screenreader', '/themes/',
    'emblem', 'ashoka', 'satyamev', 'ministry', 'seal', 'digital-india', 'digitalindia',
    'azadi', 'swachh', 'swatch', 'mygov', 'gov_logo', 'gov-logo', 'nic.png', 'india-gov', 'g20',
    '/faculty/', '/staff/', '/place/small/', '/_next/image', '/blog/', '/static/img/team/', 'share-default',
    'shiksha.', 'collegedunia.', 'i.ytimg.com', 'img.youtube.com', '_205x160', '/articles/', '_m.jpeg', 'mediadata/images/articles',
)


class DiscoveryInput(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    locality: str = Field(default='', max_length=100)
    city: str = Field(default='Delhi', min_length=2, max_length=100)
    address: str | None = Field(default=None, max_length=500)
    property_id: str | None = None
    force_refresh: bool = False


class NearbySearchInput(BaseModel):
    locality: str = Field(min_length=2, max_length=120)
    city: str = Field(default='Delhi', min_length=2, max_length=100)


def _optional_user_id(request: Request, db: Client) -> str | None:
    auth = request.headers.get('authorization', '')
    token = auth.removeprefix('Bearer ').strip()
    if not token:
        return None
    try:
        user = db.auth.get_user(token).user
        return user.id if user else None
    except Exception:
        return None


def _staff_db(request: Request) -> tuple[Client, str, str]:
    db = get_user_db(request)
    token = request.headers.get('authorization', '').removeprefix('Bearer ').strip()
    try:
        auth_user = db.auth.get_user(token).user
    except Exception as exc:
        raise HTTPException(401, 'Invalid or expired session') from exc
    if not auth_user:
        raise HTTPException(401, 'Invalid or expired session')
    profile = db.table('users').select('role').eq('id', auth_user.id).single().execute().data
    role = profile.get('role') if profile else None
    if role not in ('admin', 'moderator'):
        raise HTTPException(403, 'Staff authorization required to start a web scan.')
    return db, auth_user.id, role


def _safe_http_url(value: object) -> str | None:
    if not isinstance(value, str) or len(value) > 2048:
        return None
    parsed = urlparse(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname:
        return None
    host = parsed.hostname.lower().rstrip('.')
    if host in ('localhost', '127.0.0.1', '::1') or host.endswith('.local'):
        return None
    return value


def _host_matches_domain(host: str, domain: str) -> bool:
    return host == domain or host.endswith(f'.{domain}')


def _source_type(url: str) -> str:
    host = (urlparse(url).hostname or '').lower()
    if host == 'reddit.com' or host.endswith('.reddit.com'):
        return 'reddit'
    if host == 'google.com' or host.endswith('.google.com') or host == 'maps.google.com':
        return 'google'
    if (
        host.endswith('.gov.in')
        or host.endswith('.nic.in')
        or host.endswith('.delhi.gov.in')
        or host.endswith('.ac.in')
        or any(_host_matches_domain(host, d) for doms in OFFICIAL_DOMAINS.values() for d in doms)
    ):
        return 'official'
    if any(token in host for token in (
        'tripadvisor.', 'justdial.', 'mouthshut.', 'magicbricks.', '99acres.',
        'booking.com', 'hostelworld.', 'agoda.', 'goibibo.', 'makemytrip.',
        'trustpilot.', 'housing.com', 'facebook.com', 'yelp.', 'sulekha.', 'nobroker.',
        'hostel360.in', 'roomniva.com', 'propjd.com', 'magicpin.in', 'yappe.in', 'cofynd.com',
        'your-space.in', 'zolostays.com', 'stanzaliving.com',
        'shiksha.', 'collegedunia.', 'zollege.', 'collegebatch.', 'careers360.',
        'getmyuni.', 'collegepravesh.', 'sarvgyan.', 'jagranjosh.', 'vidyavision.',
        'universitykart.', 'admissionindia.', 'ambitionbox.', 'glassdoor.', 'quora.',
        'youtube.', 'instagram.', 'pinterest.', 'indiamart.',
    )):
        return 'review_platform'
    return 'other'


def _is_allowed_official_photo(
    img_url: str,
    source_url: str,
    source_type: str,
    target_insts: set[str],
    property_name: str,
    match_status: str = 'unreviewed',
) -> bool:
    if not is_useful_photo_url(img_url):
        return False
    img_host = (urlparse(img_url).hostname or '').lower()
    src_host = (urlparse(source_url).hostname or '').lower()
    img_lower = img_url.lower()
    # Never extract photos from government portals (.gov.in / .nic.in) — prevents Ashoka emblems & ministry logos.
    if any(img_host.endswith(suf) or src_host.endswith(suf) for suf in GOV_REGULATORY_SUFFIXES):
        return False
    if any(b in src_host or b in img_host for b in BLOCKED_PHOTO_HOSTS):
        return False
    if any(tok in img_lower for tok in OTHER_COLLEGE_PHOTO_TOKENS):
        return False
    if source_type in ('reddit', 'google', 'other'):
        return False

    is_trusted_portal = any(p in src_host for p in TRUSTED_PORTAL_HOSTS) and not any(
        b in src_host for b in ('shiksha.', 'collegedunia.')
    )
    if target_insts:
        if source_type == 'official':
            allowed_domains = [d for inst in target_insts for d in OFFICIAL_DOMAINS.get(inst, ())]
            if allowed_domains and not (
                any(_host_matches_domain(src_host, d) for d in allowed_domains)
                or any(inst in src_host for inst in target_insts)
            ):
                return False
            return bool(
                any(_host_matches_domain(img_host, d) for d in allowed_domains)
                or any(inst in img_host for inst in target_insts)
            )
        if is_trusted_portal and match_status == 'confirmed_match':
            return not any(b in img_lower for b in ('collegedunia%20team', 'team.jpeg', 'author', 'avatar', 'ad_', 'promo'))
        return False

    # Private PG / Hostel: allow from official property website OR Name+Address-matched Justdial/listing portals
    if source_type == 'official':
        return True
    if source_type == 'property_site':
        name_tokens = [t for t in _core_tokens(property_name) if len(t) >= 4]
        return bool(name_tokens and any(t in src_host for t in name_tokens))
    if is_trusted_portal and match_status == 'confirmed_match':
        return not any(b in img_lower for b in ('team.jpeg', 'avatar', 'logo', 'icon', 'banner', 'ad-'))
    return False


def _result_url(item: dict) -> str | None:
    return _safe_http_url(item.get('url') or item.get('link'))


def _looks_like_pdf(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.path.lower().endswith('.pdf') or '.pdf?' in url.lower() or 'format=pdf' in parsed.query.lower()


def _document_category(title: str, excerpt: str) -> str:
    text = f'{title} {excerpt}'.lower()
    for needles, label in (
        (('fire safety', 'fire noc', 'fire certificate', 'fire no objection', 'dfs.delhi', 'firefighting'), 'Fire safety'),
        (('building plan', 'building approval', 'sanctioned plan', 'occupancy certificate', 'completion certificate'), 'Building approval'),
        (('lodging', 'boarding establishment', 'trade license', 'trade licence'), 'Lodging or trade licence'),
        (('fssai', 'food safety', 'hygiene', 'sanitation'), 'Food / hygiene'),
        (('ecourts', 'court', 'sealing', 'demolition', 'notice', 'w.p.(c)'), 'Legal / enforcement'),
        (('mandatory disclosure', 'aqar', 'information bulletin', 'brochure', 'allotment', 'hostel fee'), 'Official brochure / disclosure'),
        (('registration certificate', 'registration number', 'gstin', 'property tax'), 'Registration / tax'),
    ):
        if any(needle in text for needle in needles):
            return label
    return 'Public document'


def _google_maps_url(name: str, address: str | None, locality: str, city: str) -> str:
    parts = [p for p in (name, address, locality, city) if p]
    return f'https://www.google.com/maps/search/?api=1&query={quote_plus(" ".join(parts))}'


def _is_fresh(started_at: str, days: int = SCAN_FRESH_DAYS) -> bool:
    try:
        started = datetime.fromisoformat(started_at.replace('Z', '+00:00'))
        return datetime.now(timezone.utc) - started < timedelta(days=days)
    except Exception:
        return False


def _core_tokens(name: str) -> list[str]:
    words = re.findall(r'[a-zA-Z0-9]+', name.lower())
    tokens = [w for w in words if len(w) >= 2 and w not in STOP_TOKENS]
    expanded = list(tokens)
    if 'pratap' in tokens and 'mahendra' not in expanded:
        expanded.append('mahendra')
    if 'msit' in tokens:
        expanded.extend(['surajmal', 'msi'])
    for inst, aliases in INSTITUTE_ALIASES.items():
        if inst in tokens:
            for alias in aliases:
                for part in re.findall(r'[a-zA-Z0-9]+', alias):
                    if part not in STOP_TOKENS and part not in expanded:
                        expanded.append(part)
    return list(dict.fromkeys(expanded))


def _detect_target_institutes(name: str, locality: str = '') -> set[str]:
    text = f'{name} {locality}'.lower()
    found: set[str] = set()
    for inst, aliases in INSTITUTE_ALIASES.items():
        for alias in aliases:
            if re.search(rf'\b{re.escape(alias)}\b', text):
                found.add(inst)
                break
    return found


def _blob_mentions_institute(blob_lower: str, inst: str) -> bool:
    for alias in INSTITUTE_ALIASES.get(inst, ()):
        if re.search(rf'\b{re.escape(alias)}\b', blob_lower):
            return True
    return False


def _assess_name_address_match(
    name: str,
    address: str,
    locality: str,
    city: str,
    url: str,
    title: str,
    excerpt: str,
) -> tuple[bool, str]:
    """Verify PG/hostel relevance by BOTH name and address/locality, filtering competing cities & institutes."""
    target_insts = _detect_target_institutes(name, locality)
    url_title = f'{url} {title}'.lower()
    full_blob = f'{url_title} {excerpt}'.lower()

    if target_insts:
        has_target_header = any(_blob_mentions_institute(url_title, inst) for inst in target_insts)
        has_target_any = any(_blob_mentions_institute(full_blob, inst) for inst in target_insts)
        for other_inst in INSTITUTE_ALIASES:
            if other_inst in target_insts:
                continue
            if _blob_mentions_institute(url_title, other_inst) and not has_target_header:
                return False, 'unreviewed'
            if _blob_mentions_institute(full_blob, other_inst) and not has_target_any:
                return False, 'unreviewed'
        loc_tokens = [w for w in re.findall(r'[a-zA-Z0-9]+', f'{address} {locality} {city}'.lower()) if len(w) >= 3 and w not in STOP_TOKENS]
        addr_hit = any(re.search(rf'\b{re.escape(t)}\b', full_blob) for t in loc_tokens)
        return True, ('confirmed_match' if (has_target_any and addr_hit) else 'possible_match')

    # Private PG / Guest House: check distinctive name tokens + address/locality + reject wrong cities
    name_tokens = [w for w in re.findall(r'[a-zA-Z0-9]+', name.lower()) if len(w) >= 3 and w not in STOP_TOKENS]
    if not name_tokens:
        name_tokens = [w for w in re.findall(r'[a-zA-Z0-9]+', name.lower()) if len(w) >= 2]
    addr_tokens = [w for w in re.findall(r'[a-zA-Z0-9]+', f'{address} {locality}'.lower()) if len(w) >= 3 and w not in STOP_TOKENS]
    city_lower = (city or 'Delhi').strip().lower()

    other_cities = (
        'mumbai', 'pune', 'bengaluru', 'bangalore', 'hyderabad', 'chennai', 'kolkata',
        'kota', 'jaipur', 'ahmedabad', 'chandigarh', 'bharatpur',
        'noida', 'gurgaon', 'gurugram', 'ghaziabad', 'faridabad',
    )
    if city_lower and city_lower not in other_cities:
        if any(re.search(rf'\b{re.escape(c)}\b', url_title) for c in other_cities) and city_lower not in full_blob:
            return False, 'unreviewed'

    name_hits = sum(1 for tok in name_tokens if re.search(rf'\b{re.escape(tok)}\b', full_blob))
    req_name = 1 if len(name_tokens) <= 1 else min(2, len(name_tokens))
    addr_hits = sum(1 for tok in addr_tokens if re.search(rf'\b{re.escape(tok)}\b', full_blob))
    city_hit = bool(city_lower and re.search(rf'\b{re.escape(city_lower)}\b', full_blob))

    host = (urlparse(url).hostname or '').lower()
    if any(b in host for b in ('springer.com', 'researchgate.net', 'academia.edu', 'arxiv.org', 'ieee.org', 'sciencedirect.com')):
        return False, 'unreviewed'
    if any(j in url_title for j in ('applicant_user_manual', 'martyrs', 'citizen charter', 'holiday')):
        return False, 'unreviewed'

    if name_hits < req_name:
        # Allow official government registry hits ONLY if locality/street address matches (never generic Delhi homepages)
        if any(host.endswith(s) for s in GOV_REGULATORY_SUFFIXES) and addr_hits >= 1:
            return True, 'possible_match'
        return False, 'unreviewed'

    if addr_tokens and addr_hits >= 1:
        return True, 'confirmed_match'
    if city_hit:
        return True, 'possible_match'
    return True, 'possible_match'


def _is_source_disambiguated(name: str, locality: str, url: str, title: str, excerpt: str) -> bool:
    ok, _ = _assess_name_address_match(name, '', locality, 'Delhi', url, title, excerpt)
    return ok


def _is_relevant_reddit(name: str, item: dict, locality: str = '', address: str = '', city: str = 'Delhi') -> bool:
    url = (item.get('url') or item.get('link') or '').lower()
    title = (item.get('title') or '').lower()
    snippet = (item.get('snippet') or item.get('description') or '').lower()
    blob = f'{url} {title} {snippet}'
    target_insts = _detect_target_institutes(name, locality)
    raw_tokens = [w for w in re.findall(r'[a-zA-Z0-9]+', name.lower()) if len(w) >= 2 and w not in STOP_TOKENS]
    if not raw_tokens:
        return True

    if target_insts:
        if not _is_source_disambiguated(name, locality, url, title, snippet):
            return False
        has_inst = any(_blob_mentions_institute(blob, inst) for inst in target_insts)
        if not has_inst:
            return False
        non_inst_tokens = [t for t in raw_tokens if t not in target_insts]
        if any(re.search(rf'\b{re.escape(tok)}\b', blob) for tok in non_inst_tokens):
            return True
        return any(w in blob for w in ('hostel', 'pg', 'fee', 'fees', 'mess', 'room', 'allotment', 'curfew', 'infra'))

    # Private PG / Guest House: strictly reject off-topic gaming/anime/book threads and cross-locality matches
    if any(off in blob for off in ('masfandom', 'ddlc', 'doki', 'moinka', 'anime', 'character', 'fms delhi', 'suggestmeabook', 'thrillers')):
        return False
    loc_words = set(re.findall(r'[a-zA-Z0-9]+', f'{address} {locality}'.lower()))
    brand_tokens = [tok for tok in _core_tokens(name) if len(tok) >= 3 and tok not in loc_words]
    if not brand_tokens:
        brand_tokens = _core_tokens(name)
    brand_hits = sum(1 for tok in brand_tokens if re.search(rf'\b{re.escape(tok)}\b', blob))
    loc_tokens = [w for w in loc_words if len(w) >= 4 and w not in STOP_TOKENS]
    loc_hit = any(re.search(rf'\b{re.escape(t)}\b', blob) for t in loc_tokens)
    pg_ctx = any(w in blob for w in ('paying guest', 'girls pg', 'boys pg', 'hostel', 'pg near', 'pg in ', 'coliving', 'co-living', 'warden', 'curfew', 'rent'))
    # Require brand name match + accommodation context (or locality + accommodation context)
    if brand_hits >= 1 and pg_ctx and (loc_hit or brand_hits >= min(2, len(brand_tokens))):
        return True
    return False


def _build_search_queries(name: str, address: str, locality: str, city: str) -> list[tuple[str, str]]:
    area = ' '.join(p for p in (locality, city) if p)
    addr_area = ' '.join(p for p in (address, locality, city) if p)
    tokens = _core_tokens(name)
    target_insts = _detect_target_institutes(name, locality)
    alias_parts: list[str] = []
    if 'pratap' in tokens:
        alias_parts.append('"Raja Mahendra Pratap"')
    for inst in sorted(target_insts):
        aliases = INSTITUTE_ALIASES.get(inst, ())
        if len(aliases) > 1:
            alias_parts.append(f'"{aliases[1]}"')
    alias_hint = ' '.join(alias_parts[:2])

    reddit_anchors = [f'"{name}"']
    if target_insts:
        inst = next(iter(sorted(target_insts)))
        non_inst = ' '.join(w for w in re.findall(r'[a-zA-Z0-9]+', name.lower()) if w not in STOP_TOKENS and w not in target_insts)
        if non_inst:
            reddit_anchors.append(f'("{non_inst}" AND "{inst.upper()}")')
        reddit_anchors.append(f'"{inst.upper()} hostel"')
    else:
        if locality:
            reddit_anchors.append(f'("{name}" AND "{locality}")')
        elif len(tokens) >= 2:
            reddit_anchors.append('("' + '" AND "'.join(tokens[:2]) + '")')
    reddit_terms = ' OR '.join(reddit_anchors[:3])
    identity = f'"{name}" "{address}" {area}'.strip() if address else f'"{name}" {area}'.strip()

    official_sites = [d for inst in sorted(target_insts) for d in OFFICIAL_DOMAINS.get(inst, ())]
    if official_sites:
        inst_upper = next(iter(sorted(target_insts))).upper()
        primary_site = official_sites[0]
        alt_site = official_sites[1] if len(official_sites) > 1 else primary_site
        queries = [
            (f'site:{primary_site} hostel fee structure rules notice', 'official'),
            (f'site:{alt_site} hostel fee notice', 'official'),
            (f'site:{primary_site} mandatory disclosure fire safety building', 'official'),
            (f'"{name}" {area} hostel fee structure allotment fire NOC', 'official'),
            (f'"{name}" {area} hostel fees reviews photos collegedunia shiksha', 'review_platform'),
            (f'site:reddit.com ("{name}" OR "{inst_upper}") hostel fees mess rooms review', 'reddit'),
        ]
        return queries

    # Private PG / Guest House queries: clean syntax that returns rich hits on BOTH ddgs and TinyFish Search
    queries = [
        (f'{name} {area} PG hostel address rent rooms', 'property_site'),
        (f'{name} {area} hostel360 roomniva magicpin propjd fees', 'review_platform'),
        (f'site:justdial.com {name} {locality or city}', 'review_platform'),
        (f'{name} {city} reviews photos magicbricks nobroker housing', 'review_platform'),
        (f'"{name}" {locality or city} "Fire NOC" OR "MCD" OR "sealing" OR "High Court"', 'official'),
        (f'site:reddit.com "{name}" {locality or city} PG hostel', 'reddit'),
    ]
    return queries


def _canonical_hostel_key(name: str, analysis: dict | None = None, locality: str = '') -> str:
    official = ((analysis or {}).get('official_identity') or {}).get('official_name') or ''
    combined = f'{name} {official} {locality}'.lower()
    insts = _detect_target_institutes(combined)
    primary_source = official or name
    head = re.split(r'[,(\-–]', primary_source)[0]
    head = re.sub(r'\bof\b.*$', '', head, flags=re.IGNORECASE).strip() or name
    raw_words = re.findall(r'[a-zA-Z0-9]+', head.lower())
    inst_words: set[str] = set()
    for inst in insts:
        for alias in INSTITUTE_ALIASES.get(inst, ()):
            inst_words.update(re.findall(r'[a-zA-Z0-9]+', alias.lower()))
    noise = STOP_TOKENS | inst_words | {'university', 'institute', 'college', 'technical', 'women', 'girls', 'boys', 'campus', 'raja', 'maharaja', 'mahendra'}
    hostel_tokens = {w for w in raw_words if len(w) >= 2 and w not in noise}
    if not hostel_tokens:
        hostel_tokens = {w for w in re.findall(r'[a-zA-Z0-9]+', name.lower()) if len(w) >= 2 and w not in noise}
    parts = sorted(hostel_tokens) + sorted(insts)
    if not parts and locality:
        parts = sorted(w for w in re.findall(r'[a-zA-Z0-9]+', locality.lower()) if len(w) >= 2 and w not in STOP_TOKENS)
    return ' '.join(parts) or name.strip().lower()


def _is_valid_fee_text(raw: object) -> bool:
    if not isinstance(raw, str):
        return False
    val = raw.strip()
    if not val or len(val) > 130:
        return False
    lower = val.lower()
    if any(p in lower for p in (
        'not published', 'not specified', 'managed internally',
        'not explicitly quantified', 'ask for fees', 'ask for rent', 'unavailable',
    )):
        return False
    return bool(re.search(r'[₹0-9]', val))


def _scan_quality_score(scan: dict, name: str, locality: str) -> tuple:
    analysis = _sanitize_analysis(scan.get('analysis'), name, locality)
    pg = analysis.get('pg_details') or {}
    has_fee = 1 if _is_valid_fee_text(pg.get('rent_display')) else 0
    quotes = len(((analysis.get('reddit_summary') or {}).get('student_quotes')) or [])
    imgs = len(analysis.get('hostel_images') or [])
    is_done = 1 if scan.get('status') == 'completed' else 0
    return (
        has_fee,
        1 if quotes > 0 else 0,
        1 if imgs > 0 else 0,
        is_done,
        scan.get('documents_found') or 0,
        scan.get('sources_found') or 0,
        scan.get('started_at') or '',
    )


def _sanitize_analysis(analysis: dict | None, name: str, locality: str) -> dict:
    if not isinstance(analysis, dict):
        return {}
    cleaned = dict(analysis)
    overview = cleaned.get('overview_summary')
    if isinstance(overview, str) and 'tinyfish' in overview.lower():
        cleaned['overview_summary'] = re.sub(r'\bTinyFish\s+scanned\b', 'Reviewed', overview, flags=re.IGNORECASE)
    pg = cleaned.get('pg_details')
    if isinstance(pg, dict) and not _is_valid_fee_text(pg.get('rent_display')):
        cleaned['pg_details'] = {**pg, 'rent_display': 'Ask for fees'}
    imgs = cleaned.get('hostel_images')
    if isinstance(imgs, list):
        target_insts = _detect_target_institutes(name, locality)
        cleaned['hostel_images'] = [
            img for img in imgs
            if isinstance(img, dict) and _is_allowed_official_photo(
                str(img.get('url') or ''),
                str(img.get('source_url') or img.get('url') or ''),
                str(img.get('source_type') or 'other'),
                target_insts,
                name,
                str(img.get('match_status') or 'unreviewed'),
            )
        ]
    return cleaned


def _load_scan_bundle(db: Client, scan: dict) -> dict:
    scan_id = scan['id']
    sources = db.table('property_sources').select(
        'id,source_type,site_name,title,source_url,excerpt,retrieved_at,match_status,metadata'
    ).eq('scan_id', scan_id).order('retrieved_at', desc=True).limit(120).execute().data or []
    documents = db.table('property_documents').select(
        'id,source_id,title,document_type,document_url,source_url,retrieved_at,match_status'
    ).eq('scan_id', scan_id).order('retrieved_at', desc=True).limit(60).execute().data or []
    gmaps = _google_maps_url(
        scan.get('search_name') or '',
        scan.get('search_address'),
        scan.get('search_locality') or '',
        scan.get('search_city') or 'Delhi',
    )
    analysis = _sanitize_analysis(
        scan.get('analysis'),
        scan.get('search_name') or '',
        scan.get('search_locality') or '',
    )
    if not analysis and scan.get('status') in ('completed', 'partial'):
        analysis = analyze_scan_results(
            scan.get('search_name') or 'Property',
            scan.get('search_locality') or '',
            scan.get('search_city') or 'Delhi',
            sources,
            documents,
            gmaps,
        )
    return {
        **scan,
        'sources': sources,
        'documents': documents,
        'analysis': analysis,
        'google_maps_url': gmaps,
    }


async def _search(client: httpx.AsyncClient, api_key: str, query: str) -> list[dict]:
    response = await client.get(
        TINYFISH_SEARCH,
        params={
            'query': query,
            'location': 'IN',
            'language': 'en',
            'purpose': 'Find official Delhi safety PDFs, hostel fee/room/food details, reviews, and relevant Reddit threads.',
        },
        headers={'X-API-Key': api_key},
        timeout=14.0,
    )
    response.raise_for_status()
    return response.json().get('results') or []


async def _run_scan(db: Client, property_id: str | None, scan_id: str, property_row: dict) -> None:
    settings = get_settings()
    name = (property_row.get('name') or property_row.get('search_name') or '').strip()
    address = (property_row.get('address') or property_row.get('search_address') or '').strip()
    locality = (property_row.get('locality') or property_row.get('search_locality') or '').strip()
    city = (property_row.get('city') or property_row.get('search_city') or 'Delhi').strip() or 'Delhi'
    gmaps = _google_maps_url(name, address, locality, city)
    queries = _build_search_queries(name, address, locality, city)
    target_insts = _detect_target_institutes(name, locality)

    def _ingest_search_items(
        entries: dict[str, dict],
        query: str,
        preferred_type: str,
        items: list[dict],
        active_addr: str = '',
    ) -> list[str]:
        added_urls: list[str] = []
        addr_hint = active_addr or address
        for item in items:
            url = _result_url(item)
            if not url:
                continue
            kind = _source_type(url)
            if kind == 'google':
                continue
            raw_title = str(item.get('title') or '')
            raw_snippet = str(item.get('snippet') or item.get('description') or '')
            if kind == 'reddit':
                if not _is_relevant_reddit(name, item, locality, addr_hint, city):
                    continue
                src_match_status = 'possible_match'
            else:
                ok, src_match_status = _assess_name_address_match(name, addr_hint, locality, city, url, raw_title, raw_snippet)
                if not ok:
                    continue
            host_lower = (urlparse(url).hostname or '').lower()
            is_trusted_portal = any(p in host_lower for p in TRUSTED_PORTAL_HOSTS)
            name_tokens_for_host = [t for t in _core_tokens(name) if len(t) >= 4]
            is_own_domain = bool(name_tokens_for_host and any(t in host_lower for t in name_tokens_for_host))
            if kind == 'other' and preferred_type in ('property_site', 'review_platform'):
                if not is_trusted_portal and not is_own_domain and src_match_status != 'confirmed_match':
                    continue
            resolved_type = preferred_type if kind == 'other' and preferred_type in ('property_site', 'review_platform') else kind
            if url not in entries:
                entries[url] = {
                    'url': url,
                    'title': raw_title[:300] or 'Untitled result',
                    'excerpt': raw_snippet[:1000],
                    'full_text': '',
                    'site_name': str(item.get('site_name') or urlparse(url).hostname or '')[:200],
                    'source_type': resolved_type,
                    'match_status': src_match_status,
                    'search_query': query[:500],
                    'pdf_url': _safe_http_url(item.get('pdf_url')),
                    'retrieved_at': datetime.now(timezone.utc).isoformat(),
                    'image_urls': [],
                }
                added_urls.append(url)
        return added_urls

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(28.0, connect=6.0), follow_redirects=True) as client:
            # HOP 1 (~4-6s): Hybrid free DuckDuckGo + TinyFish Search across ALL clean queries + Reddit JSON search -> Gemini Entity Planner
            ddg_queries = queries
            tf_coros = (
                [_search(client, settings.tinyfish_api_key, q) for q, _ in queries]
                if settings.tinyfish_api_key
                else []
            )
            ddg_coros = [ddg_search_async(q, 8, 10.0) for q, _ in ddg_queries]
            reddit_coro = reddit_json_search(client, f'"{name}" {locality or city} PG hostel')

            hop1_batches = await asyncio.gather(*tf_coros, *ddg_coros, reddit_coro, return_exceptions=True)
            tf_count = len(tf_coros)
            ddg_count = len(ddg_coros)
            tf_results = hop1_batches[:tf_count]
            ddg_results = hop1_batches[tf_count:tf_count + ddg_count]
            red_hits = hop1_batches[-1] if not isinstance(hop1_batches[-1], Exception) else []

            entries: dict[str, dict] = {}
            failures = 0
            for (query, preferred_type), result in zip(queries, tf_results):
                if isinstance(result, Exception):
                    failures += 1
                    continue
                _ingest_search_items(entries, query, preferred_type, result)
            for (query, preferred_type), result in zip(ddg_queries, ddg_results):
                if not isinstance(result, Exception):
                    _ingest_search_items(entries, query, preferred_type, result)
            if isinstance(red_hits, list) and red_hits:
                _ingest_search_items(entries, f'reddit_json:{name}', 'reddit', red_hits)

            # Gemini Hop-1 Entity & Address Resolution (~1.5s)
            raw_candidates = [
                {'url': e['url'], 'title': e['title'], 'snippet': e['excerpt']}
                for e in list(entries.values())[:20]
            ]
            plan = await hop1_entity_planner(name, address, locality, city, raw_candidates)
            canon_name = plan.get('canonical_name') or name
            exact_address = plan.get('exact_address') or address
            official_website = _safe_http_url(plan.get('official_website'))
            if official_website and official_website not in entries:
                entries[official_website] = {
                    'url': official_website,
                    'title': f'{canon_name} — Official Website'[:300],
                    'excerpt': f'Resolved official portal for {canon_name} ({exact_address or locality}).',
                    'full_text': '',
                    'site_name': (urlparse(official_website).hostname or '')[:200],
                    'source_type': 'official' if target_insts else 'property_site',
                    'match_status': 'confirmed_match',
                    'search_query': 'hop1_official_site',
                    'pdf_url': None,
                    'retrieved_at': datetime.now(timezone.utc).isoformat(),
                    'image_urls': [],
                }

            # Persist Hop-1 sources immediately so the UI shows discovery progress
            source_for_url: dict[str, str] = {}
            inserted_sources: list[dict] = []
            for item in entries.values():
                row = {
                    'property_id': property_id,
                    'scan_id': scan_id,
                    'source_type': item['source_type'],
                    'site_name': item['site_name'],
                    'title': item['title'],
                    'source_url': item['url'],
                    'excerpt': item['excerpt'],
                    'search_query': item['search_query'],
                    'match_status': item.get('match_status') or 'unreviewed',
                    'retrieved_at': item['retrieved_at'],
                    'metadata': {'fetched': False, 'image_urls': []},
                }
                saved = db.table('property_sources').insert(row).execute().data
                if saved:
                    source_for_url[item['url']] = saved[0]['id']
                inserted_sources.append({**row, 'full_text': ''})

            stage1_analysis = analyze_scan_results(
                canon_name, locality, city, inserted_sources, [], gmaps, stage='fetching',
            )
            if exact_address:
                stage1_analysis.setdefault('official_identity', {})['address'] = exact_address
            db.table('property_scans').update({
                'sources_found': len(entries),
                'documents_found': 0,
                'analysis': stage1_analysis,
            }).eq('id', scan_id).execute()

            # HOP 2 (~6-10s): Prioritize unblocked PG portals, official pages, Hop-2 address follow-ups & LIVE MCD/DFS govt checks!
            buckets: dict[str, list[str]] = {'official': [], 'property_site': [], 'review_platform': [], 'reddit': [], 'other': []}
            for url, entry in entries.items():
                buckets.setdefault(entry['source_type'], buckets['other']).append(url)

            def _blob(u: str) -> str:
                e = entries[u]
                return f"{u} {e.get('title', '')} {e.get('excerpt', '')}".lower()

            legacy_skip = ('ece.php', 'mechanical.php', 'itservices.php', 'tenders.php', 'rti.php', 'option=com_content', 'managementdept.php')
            official_clean = [u for u in buckets['official'] if not any(tok in u.lower() for tok in legacy_skip)] or buckets['official']
            fee_official = [
                u for u in official_clean
                if any(k in _blob(u) for k in ('fee', 'fees', 'charge', 'bulletin', 'hostel', 'allotment', 'kaveri', 'krishna', 'pratap', 'mahendra'))
            ]
            safety_official = [
                u for u in official_clean
                if any(k in _blob(u) for k in ('mandatory', 'disclosure', 'fire', 'building', 'dfs.delhi', 'mcdonline', 'aqar', 'sanctioned', 'noc'))
            ]
            html_official = [
                u for u in official_clean
                if not _looks_like_pdf(u) and any(k in _blob(u) for k in ('hostel', 'campus', 'gallery', 'infra', 'raja-mahendra', 'welcome', 'igdtuw', 'msijanakpuri'))
            ]
            rich_dir_hosts = ('hostel360.in', 'roomniva.com', 'propjd.com', 'magicpin.in', 'yappe.in', 'cofynd.com', 'your-space.in')
            buckets['review_platform'].sort(
                key=lambda u: (0 if any(h in u.lower() for h in rich_dir_hosts) else 1, 0 if entries[u].get('match_status') == 'confirmed_match' else 1)
            )
            buckets['property_site'].sort(key=lambda u: 0 if any(k in _blob(u) for k in ('hostel', 'fee', 'facility', 'campus', 'kamla', 'delhi')) else 1)

            # Always reserve up to 3 slots for Reddit threads so real student comments are fetched in Hop 2
            reddit_reserved = [u for u in buckets['reddit'] if u in entries][:3]
            non_reddit_limit = max(6, MAX_FETCH_URLS - len(reddit_reserved))
            fetch_urls: list[str] = []
            for u in (
                (plan.get('urls_to_fetch') or [])
                + ([official_website] if official_website else [])
                + html_official[:2]
                + fee_official[:2]
                + safety_official[:2]
                + buckets['review_platform'][:5]
                + buckets['property_site'][:2]
            ):
                if len(fetch_urls) >= non_reddit_limit:
                    break
                if u and u in entries and 'justdial.com' not in u.lower() and 'reddit.com' not in u.lower() and u not in fetch_urls:
                    fetch_urls.append(u)
            for b in (buckets['review_platform'], official_clean, buckets['property_site'], buckets['other']):
                for u in b:
                    if len(fetch_urls) >= non_reddit_limit:
                        break
                    if 'justdial.com' not in u.lower() and u not in fetch_urls:
                        fetch_urls.append(u)
            for u in reddit_reserved:
                if u not in fetch_urls:
                    fetch_urls.append(u)

            extra_photo_probe_urls: list[str] = []
            for inst in sorted(target_insts):
                doms = OFFICIAL_DOMAINS.get(inst, ())
                if doms:
                    root_url = f'https://www.{doms[0]}' if not doms[0].startswith('www.') else f'https://{doms[0]}'
                    if root_url not in entries and root_url not in extra_photo_probe_urls:
                        extra_photo_probe_urls.append(root_url)
                        entries[root_url] = {
                            'url': root_url,
                            'title': f'{inst.upper()} Official Portal',
                            'excerpt': f'Official website of {inst.upper()}.',
                            'full_text': '',
                            'site_name': doms[0],
                            'source_type': 'official',
                            'search_query': 'official portal',
                            'pdf_url': None,
                            'retrieved_at': datetime.now(timezone.utc).isoformat(),
                            'image_urls': [],
                        }
                        break

            # Run Direct Chrome-TLS Structured Extraction + Live MCD/DFS Govt Checks + Hop-2 queries concurrently!
            street_hint = exact_address.split(',')[0].strip() if exact_address else ''
            hop2_qs: list[tuple[str, str]] = []
            for hq in (plan.get('hop2_queries') or [])[:2]:
                hop2_qs.append((hq, 'review_platform'))
            if canon_name and street_hint:
                hop2_qs.append((f'site:reddit.com "{canon_name}" OR "{street_hint}"', 'reddit'))

            all_to_fetch = (fetch_urls + extra_photo_probe_urls)[:12]
            direct_task = direct_fetch_pages(all_to_fetch)
            gov_task = run_gov_compliance_checks(canon_name, exact_address, locality, city)
            hop2_search_tasks = [ddg_search_async(q, 5, 9.0) for q, _ in hop2_qs]

            hop2_out = await asyncio.gather(direct_task, gov_task, *hop2_search_tasks, return_exceptions=True)
            direct_pages = hop2_out[0] if isinstance(hop2_out[0], dict) else {}
            gov_res = hop2_out[1] if isinstance(hop2_out[1], dict) else {'mcd_check': {}, 'dfs_check': {}, 'source_records': [], 'candidate_pdfs': []}

            # Ingest any new Hop-2 hits (especially Reddit/address follow-ups)
            hop2_extra_urls: list[str] = []
            for (hq, ptype), hres in zip(hop2_qs, hop2_out[2:]):
                if isinstance(hres, list):
                    for nu in _ingest_search_items(entries, hq, ptype, hres, exact_address):
                        if 'justdial.com' not in nu.lower() and not _looks_like_pdf(nu) and len(hop2_extra_urls) < 3:
                            hop2_extra_urls.append(nu)
                        row = {
                            'property_id': property_id,
                            'scan_id': scan_id,
                            'source_type': entries[nu]['source_type'],
                            'site_name': entries[nu]['site_name'],
                            'title': entries[nu]['title'],
                            'source_url': nu,
                            'excerpt': entries[nu]['excerpt'],
                            'search_query': hq[:500],
                            'match_status': entries[nu].get('match_status') or 'unreviewed',
                            'retrieved_at': entries[nu]['retrieved_at'],
                            'metadata': {'fetched': False, 'image_urls': []},
                        }
                        try:
                            saved = db.table('property_sources').insert(row).execute().data
                            if saved:
                                source_for_url[nu] = saved[0]['id']
                        except Exception:
                            pass

            # Persist live MCD/DFS government verification sources into entries + DB
            for gsrc in gov_res.get('source_records') or []:
                gurl = gsrc['source_url']
                entries[gurl] = {
                    'url': gurl,
                    'title': gsrc['title'],
                    'excerpt': gsrc['excerpt'],
                    'full_text': gsrc['full_text'],
                    'site_name': gsrc['site_name'],
                    'source_type': 'official',
                    'match_status': 'confirmed_match',
                    'search_query': 'live_delhi_govt_check',
                    'pdf_url': None,
                    'retrieved_at': datetime.now(timezone.utc).isoformat(),
                    'image_urls': [],
                    'metadata': gsrc.get('metadata') or {},
                }
                try:
                    saved = db.table('property_sources').insert({
                        'property_id': property_id,
                        'scan_id': scan_id,
                        'source_type': 'official',
                        'site_name': gsrc['site_name'],
                        'title': gsrc['title'],
                        'source_url': gurl,
                        'excerpt': gsrc['excerpt'],
                        'search_query': 'live_delhi_govt_check',
                        'match_status': 'confirmed_match',
                        'retrieved_at': datetime.now(timezone.utc).isoformat(),
                        'metadata': gsrc.get('metadata') or {},
                    }).execute().data
                    if saved:
                        source_for_url[gurl] = saved[0]['id']
                except Exception:
                    pass

            # TinyFish Fetch ONLY on non-Justdial URLs where Chrome-TLS didn't yield rich body text (e.g. JS SPAs or Reddit threads)
            remaining_for_tf = [
                u for u in (all_to_fetch + hop2_extra_urls)
                if u not in direct_pages
                and not _looks_like_pdf(u)
                and 'justdial.com' not in u.lower()
            ][:6]

            async def _fetch_chunk(chunk_urls: list[str]) -> list[dict]:
                nonlocal failures
                if not chunk_urls or not settings.tinyfish_api_key:
                    return []
                try:
                    response = await client.post(
                        TINYFISH_FETCH,
                        headers={'X-API-Key': settings.tinyfish_api_key},
                        json={
                            'urls': chunk_urls,
                            'format': 'markdown',
                            'links': True,
                            'image_links': True,
                            'purpose': 'Extract PG/hostel fees, fire safety, building plan, food quality, rules, official PDFs, and hostel images.',
                            'per_url_timeout_ms': 8500,
                            'ttl': 0,
                        },
                        timeout=22.0,
                    )
                    response.raise_for_status()
                    body = response.json()
                    return body.get('results') or []
                except httpx.HTTPError:
                    failures += len(chunk_urls)
                    return []

            tf_chunks = [remaining_for_tf[i:i + 3] for i in range(0, len(remaining_for_tf), 3)]
            tf_batches = await asyncio.gather(*(_fetch_chunk(c) for c in tf_chunks)) if tf_chunks else []
            fetch_results: list[dict] = list(direct_pages.values()) + [item for batch in tf_batches for item in batch]

            candidate_pdfs: list[dict] = []
            seen_pdf_urls: set[str] = set()
            for gpdf in gov_res.get('candidate_pdfs') or []:
                pu = _safe_http_url(gpdf.get('document_url'))
                if pu and pu not in seen_pdf_urls:
                    seen_pdf_urls.add(pu)
                    candidate_pdfs.append({
                        'property_id': property_id,
                        'scan_id': scan_id,
                        'source_id': source_for_url.get(gpdf.get('source_url') or ''),
                        'title': str(gpdf.get('title') or 'Delhi Govt Compliance PDF')[:240],
                        'document_type': gpdf.get('document_type') or 'Fire safety',
                        'document_url': pu,
                        'source_url': gpdf.get('source_url') or '',
                        'retrieved_at': datetime.now(timezone.utc).isoformat(),
                        'match_status': 'confirmed_match',
                    })

            for item in entries.values():
                for candidate_pdf in (item['url'], item.get('pdf_url')):
                    if candidate_pdf and _looks_like_pdf(candidate_pdf) and candidate_pdf not in seen_pdf_urls:
                        seen_pdf_urls.add(candidate_pdf)
                        filename = urlparse(candidate_pdf).path.split('/')[-1] or item['title']
                        candidate_pdfs.append({
                            'property_id': property_id,
                            'scan_id': scan_id,
                            'source_id': source_for_url.get(item['url']),
                            'title': item['title'] if candidate_pdf == item['url'] else filename[:240],
                            'document_type': _document_category(filename, item['excerpt']),
                            'document_url': candidate_pdf,
                            'source_url': item['url'],
                            'retrieved_at': datetime.now(timezone.utc).isoformat(),
                            'match_status': item.get('match_status') or 'unreviewed',
                        })

            for fetched in fetch_results:
                url = _safe_http_url(fetched.get('url'))
                if not url or url not in entries or _source_type(url) == 'google':
                    continue
                fetched_title = str(fetched.get('title') or '').strip()
                text = str(fetched.get('text') or '')
                blocked_page = any(
                    marker in f'{fetched_title} {text[:300]}'.lower()
                    for marker in ('prove your humanity', 'access denied', 'attention required', 'just a moment')
                )
                if text and not blocked_page:
                    entries[url]['full_text'] = text[:8000]
                    entries[url]['excerpt'] = str(fetched.get('excerpt') or text)[:1200]
                    if fetched_title:
                        entries[url]['title'] = fetched_title[:300]
                    _, refined_match = _assess_name_address_match(
                        name, exact_address, locality, city, url, entries[url]['title'], entries[url]['full_text'][:3500],
                    )
                    entries[url]['match_status'] = refined_match
                    if source_for_url.get(url):
                        try:
                            db.table('property_sources').update({
                                'title': entries[url]['title'],
                                'excerpt': entries[url]['excerpt'],
                                'match_status': refined_match,
                            }).eq('id', source_for_url[url]).execute()
                        except Exception:
                            pass

                imgs = [
                    x for x in (fetched.get('image_links') or fetched.get('image_urls') or [])
                    if _is_allowed_official_photo(
                        x,
                        url,
                        entries[url]['source_type'],
                        target_insts,
                        name,
                        entries[url].get('match_status') or 'unreviewed',
                    )
                ][:12]
                if imgs:
                    entries[url]['image_urls'] = imgs

                for link in (fetched.get('links') or fetched.get('pdf_links') or []):
                    if isinstance(link, dict):
                        link_url = _safe_http_url(link.get('url') or link.get('href'))
                        link_label = str(link.get('text') or link.get('title') or '').strip()
                    else:
                        link_url = _safe_http_url(link)
                        link_label = ''
                    if link_url and _looks_like_pdf(link_url) and link_url not in seen_pdf_urls:
                        seen_pdf_urls.add(link_url)
                        filename = urlparse(link_url).path.split('/')[-1]
                        doc_title = (link_label or filename or entries[url]['title'])[:240]
                        if not is_junk_pdf_candidate(link_url, doc_title):
                            candidate_pdfs.append({
                                'property_id': property_id,
                                'scan_id': scan_id,
                                'source_id': source_for_url.get(url),
                                'title': doc_title,
                                'document_type': _document_category(doc_title, link_url),
                                'document_url': link_url,
                                'source_url': url,
                                'retrieved_at': datetime.now(timezone.utc).isoformat(),
                                'match_status': entries[url].get('match_status') or 'unreviewed',
                            })

            # Pure-Python pypdf verification + OSM Nominatim geocoding on resolved exact address
            geo_task = _forward_geocode(client, canon_name, exact_address, locality, city)
            pdf_task = verify_candidate_pdfs(
                candidate_pdfs, name, exact_address, locality, target_insts, INSTITUTE_ALIASES,
            )
            geo_coords, verified_pdfs = await asyncio.gather(geo_task, pdf_task)

            db_docs = [
                {k: v for k, v in d.items() if k != 'extracted_text'}
                for d in verified_pdfs
            ]
            if db_docs:
                db.table('property_documents').insert(db_docs).execute()

            all_docs = verified_pdfs
            enriched_sources = []
            for item in entries.values():
                item_meta = dict(item.get('metadata') or {})
                item_meta.update({
                    'fetched': bool(item.get('full_text')),
                    'image_urls': item.get('image_urls', []),
                })
                enriched_sources.append({
                    'source_type': item['source_type'],
                    'site_name': item['site_name'],
                    'title': item['title'],
                    'source_url': item['url'],
                    'excerpt': item['excerpt'],
                    'full_text': item.get('full_text', ''),
                    'retrieved_at': item['retrieved_at'],
                    'match_status': item.get('match_status') or 'unreviewed',
                    'metadata': item_meta,
                })

            gmaps_resolved = _google_maps_url(canon_name, exact_address, locality, city)
            baseline = analyze_scan_results(
                canon_name, locality, city, enriched_sources, all_docs, gmaps_resolved, stage='analyzing',
            )
            if exact_address:
                baseline.setdefault('official_identity', {})['address'] = exact_address
            if geo_coords:
                baseline.setdefault('official_identity', {}).update({
                    'lat': geo_coords['lat'],
                    'lon': geo_coords['lon'],
                })
            db.table('property_scans').update({
                'documents_found': len(db_docs),
                'analysis': baseline,
            }).eq('id', scan_id).execute()

            # HOP 3 (~4-6s): Gemini structured synthesis across JSON-LD directories, MCD/DFS live records, pypdf docs & Reddit
            final_analysis = await synthesize_with_gemini(
                canon_name, locality, city, enriched_sources, all_docs, gmaps_resolved, baseline,
            )

            # HOP 4 (~4-7s): Gemini Self-Audit (validity + missing-info check) & targeted Reddit thread comment gap-fill
            audit_plan = await audit_and_plan_gap_fill(canon_name, locality, city, final_analysis, enriched_sources)
            has_quotes = bool(((final_analysis.get('reddit_summary') or {}).get('student_quotes')) or [])
            needs_reddit_gap_fill = bool(
                audit_plan.get('issues_found')
                or audit_plan.get('missing_fields')
                or not has_quotes
            )
            if needs_reddit_gap_fill:
                extra_red_queries = [q for q in (audit_plan.get('reddit_queries') or []) if 'reddit' in q.lower()][:2]
                if extra_red_queries:
                    red_search_batches = await asyncio.gather(
                        *(ddg_search_async(rq, 6, 9.0) for rq in extra_red_queries),
                        reddit_json_search(client, f'{canon_name} {locality or city} fees mess review'),
                        return_exceptions=True,
                    )
                    for rb in red_search_batches:
                        if isinstance(rb, list):
                            for nu in _ingest_search_items(entries, 'audit_reddit_gap_fill', 'reddit', rb, exact_address):
                                try:
                                    saved = db.table('property_sources').insert({
                                        'property_id': property_id,
                                        'scan_id': scan_id,
                                        'source_type': entries[nu]['source_type'],
                                        'site_name': entries[nu]['site_name'],
                                        'title': entries[nu]['title'],
                                        'source_url': nu,
                                        'excerpt': entries[nu]['excerpt'],
                                        'search_query': 'audit_reddit_gap_fill',
                                        'match_status': entries[nu].get('match_status') or 'possible_match',
                                        'retrieved_at': entries[nu]['retrieved_at'],
                                        'metadata': {'fetched': False, 'image_urls': []},
                                    }).execute().data
                                    if saved:
                                        source_for_url[nu] = saved[0]['id']
                                except Exception:
                                    pass

                # Fetch actual comment threads via TinyFish Fetch for any unfetched Reddit threads (up to 3)
                unfetched_reddit = [
                    u for u, e in entries.items()
                    if e.get('source_type') == 'reddit' and not e.get('full_text')
                ][:3]
                if unfetched_reddit and settings.tinyfish_api_key:
                    red_fetched = await _fetch_chunk(unfetched_reddit)
                    for rf in red_fetched:
                        rurl = _safe_http_url(rf.get('url'))
                        rtxt = str(rf.get('text') or '').strip()
                        if rurl and rurl in entries and rtxt:
                            entries[rurl]['full_text'] = rtxt[:8000]
                            entries[rurl]['excerpt'] = rtxt[:1200]
                            if source_for_url.get(rurl):
                                try:
                                    db.table('property_sources').update({
                                        'excerpt': entries[rurl]['excerpt'],
                                        'metadata': {'fetched': True, 'image_urls': []},
                                    }).eq('id', source_for_url[rurl]).execute()
                                except Exception:
                                    pass

            all_sources_for_audit = [
                {
                    'source_type': item['source_type'],
                    'site_name': item['site_name'],
                    'title': item['title'],
                    'source_url': item['url'],
                    'excerpt': item['excerpt'],
                    'full_text': item.get('full_text', ''),
                    'match_status': item.get('match_status') or 'unreviewed',
                    'retrieved_at': item['retrieved_at'],
                }
                for item in entries.values()
            ]
            # Run Gemini Vision photo authentication concurrently with Reddit audit reconciliation
            vision_photo_task = verify_hostel_photos_with_vision(
                final_analysis.get('hostel_images') or [], canon_name,
            )
            reconcile_task = reconcile_audit_with_gemini(
                canon_name, locality, city, final_analysis, all_sources_for_audit, audit_plan,
            )
            final_analysis, verified_photos = await asyncio.gather(reconcile_task, vision_photo_task)
            if isinstance(verified_photos, list):
                final_analysis['hostel_images'] = verified_photos
            final_analysis = _sanitize_analysis(final_analysis, canon_name, locality)

            final_analysis['govt_verification'] = {
                'mcd_check': gov_res.get('mcd_check') or {},
                'dfs_check': gov_res.get('dfs_check') or {},
            }
            if exact_address and not ((final_analysis.get('official_identity') or {}).get('address')):
                final_analysis.setdefault('official_identity', {})['address'] = exact_address
            if geo_coords:
                final_analysis.setdefault('official_identity', {}).update({
                    'lat': geo_coords['lat'],
                    'lon': geo_coords['lon'],
                })

        db.table('property_scans').update({
            'status': 'completed' if failures == 0 else 'partial',
            'completed_at': datetime.now(timezone.utc).isoformat(),
            'sources_found': len(entries),
            'documents_found': len(all_docs),
            'search_failures': failures,
            'analysis': final_analysis,
        }).eq('id', scan_id).execute()
        try:
            db.rpc('ensure_property_for_scan', {'p_scan_id': scan_id}).execute()
        except Exception:
            pass
    except Exception as exc:
        db.table('property_scans').update({
            'status': 'failed',
            'error_summary': f'Web source scan failed ({type(exc).__name__}).',
            'completed_at': datetime.now(timezone.utc).isoformat(),
        }).eq('id', scan_id).execute()


async def _forward_geocode(
    client: httpx.AsyncClient,
    name: str,
    address: str,
    locality: str,
    city: str,
) -> dict | None:
    """Resolve property address/area into coordinates via free OpenStreetMap Nominatim ($0, no API key)."""
    queries = []
    if address:
        queries.append(', '.join(p for p in (address, locality, city, 'India') if p))
    queries.append(', '.join(p for p in (name, locality, city, 'India') if p))
    if locality:
        queries.append(', '.join(p for p in (locality, city, 'India') if p))
    for q in queries:
        try:
            resp = await client.get(
                NOMINATIM_SEARCH,
                params={'q': q, 'format': 'jsonv2', 'limit': 1},
                headers={'User-Agent': 'SafeStay/0.2 (+student-housing-research)'},
                timeout=6.0,
            )
            if resp.status_code == 200:
                hits = resp.json()
                if isinstance(hits, list) and hits:
                    return {
                        'lat': round(float(hits[0]['lat']), 6),
                        'lon': round(float(hits[0]['lon']), 6),
                        'display_name': str(hits[0].get('display_name') or q),
                    }
        except Exception:
            continue
    return None


@router.get('/geocode')
async def geocode_address(
    q: str = Query(..., min_length=2, max_length=240),
):
    """Free OpenStreetMap Nominatim forward geocode for embedded map preview."""
    async with httpx.AsyncClient(timeout=httpx.Timeout(8.0, connect=4.0)) as client:
        coords = await _forward_geocode(client, q, '', '', '')
    if not coords:
        return {'lat': None, 'lon': None, 'display_name': q}
    return coords


@router.get('/reverse-geocode')
async def reverse_geocode(
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
):
    """Resolve GPS coordinates into locality and city using OpenStreetMap Nominatim ($0, no API key)."""
    timeout = httpx.Timeout(10.0, connect=4.0)
    try:
        async with httpx.AsyncClient(timeout=timeout, headers={'User-Agent': 'SafeStay/0.1 (student accommodation research)'}) as client:
            response = await client.get(
                NOMINATIM_REVERSE,
                params={'format': 'jsonv2', 'lat': lat, 'lon': lng, 'zoom': 15, 'addressdetails': 1},
            )
            response.raise_for_status()
            data = response.json()
    except httpx.HTTPError as exc:
        raise HTTPException(502, 'Could not resolve your current location name.') from exc

    addr = data.get('address') or {}
    locality = (
        addr.get('suburb')
        or addr.get('neighbourhood')
        or addr.get('quarter')
        or addr.get('city_district')
        or addr.get('town')
        or addr.get('village')
        or ''
    )
    city = addr.get('city') or addr.get('state_district') or addr.get('state') or 'Delhi'
    return {
        'locality': locality or city,
        'city': 'Delhi' if 'delhi' in str(city).lower() or 'new delhi' in str(city).lower() else city,
        'display_name': data.get('display_name') or '',
    }


@router.get('/public-scans')
def list_public_scans(
    request: Request,
    q: str = Query(default='', max_length=160),
    locality: str = Query(default='', max_length=100),
    limit: int = Query(default=24, ge=1, le=50),
):
    """Return cached completed/partial public scans from Supabase (DB-first, 180-day window)."""
    db = get_user_db(request)
    query = db.table('property_scans').select(
        'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,search_name,search_address,search_locality,search_city,analysis'
    ).in_('status', ['completed', 'partial']).neq('search_name', '').order('started_at', desc=True)

    if q.strip():
        escaped = q.strip().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        query = query.ilike('search_name', f'%{escaped}%')
    if locality.strip():
        escaped_loc = locality.strip().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        query = query.ilike('search_locality', f'%{escaped_loc}%')

    rows = query.limit(min(100, limit * 3)).execute().data or []
    best_by_key: dict[str, dict] = {}
    for row in rows:
        raw_name = (row.get('search_name') or '').strip()
        if not raw_name:
            continue
        key = _canonical_hostel_key(raw_name, row.get('analysis'), row.get('search_locality') or '')
        rank = (
            1 if row.get('status') == 'completed' else 0,
            -(row.get('search_failures') or 0),
            row.get('documents_found') or 0,
            row.get('sources_found') or 0,
            row.get('started_at') or '',
        )
        prev = best_by_key.get(key)
        if prev is None or rank > prev['_rank']:
            best_by_key[key] = {**row, '_rank': rank}

    output: list[dict] = []
    for row in list(best_by_key.values())[:limit]:
        row.pop('_rank', None)
        cleaned_row = {
            **row,
            'analysis': _sanitize_analysis(
                row.get('analysis'),
                row.get('search_name') or '',
                row.get('search_locality') or '',
            ),
            'fresh': _is_fresh(row.get('started_at') or ''),
            'google_maps_url': _google_maps_url(
                row.get('search_name') or '',
                row.get('search_address'),
                row.get('search_locality') or '',
                row.get('search_city') or 'Delhi',
            ),
        }
        output.append(cleaned_row)
    return output


@router.post('/nearby')
async def discover_nearby_pgs(payload: NearbySearchInput, request: Request):
    """Discover nearby Delhi PGs for a locality, flagged with existing dossier status."""
    settings = get_settings()
    if not settings.tinyfish_api_key:
        raise HTTPException(503, 'Live search key is not configured on the backend.')

    db = get_user_db(request)
    locality = payload.locality.strip()
    city = payload.city.strip() or 'Delhi'
    escaped_loc = locality.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
    cached_rows = db.table('property_scans').select(
        'id,search_name,search_locality,search_city,started_at,sources_found,documents_found,status'
    ).ilike('search_locality', f'%{escaped_loc}%').in_('status', ['completed', 'partial']).order('started_at', desc=True).limit(30).execute().data or []
    cached_by_name = {
        (r.get('search_name') or '').strip().lower(): r
        for r in cached_rows
        if r.get('search_name') and _is_fresh(r.get('started_at') or '')
    }

    queries = [
        f'PG hostel in {locality} {city} accommodation',
        f'best boys girls PG near {locality} {city} rent rooms',
    ]
    timeout = httpx.Timeout(20.0, connect=6.0)
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            batches = await asyncio.gather(
                *(_search(client, settings.tinyfish_api_key, q) for q in queries),
                return_exceptions=True,
            )
    except Exception as exc:
        raise HTTPException(502, 'Could not search nearby stays right now.') from exc

    candidates: list[dict] = []
    seen_urls: set[str] = set()
    for batch in batches:
        if isinstance(batch, Exception):
            continue
        for item in batch:
            url = _result_url(item)
            if not url or url in seen_urls:
                continue
            kind = _source_type(url)
            if kind == 'google':
                continue
            seen_urls.add(url)
            raw_title = re.sub(r'\$([A-Za-z0-9_]+)', r'\1', str(item.get('title') or '')).strip()
            if not raw_title:
                continue
            clean_name = re.split(r'\s*[|\-–:]\s*', raw_title)[0].strip()[:120] or raw_title[:120]
            cached = cached_by_name.get(clean_name.lower())
            candidates.append({
                'name': clean_name,
                'title': raw_title[:240],
                'snippet': str(item.get('snippet') or item.get('description') or '')[:320],
                'source_url': url,
                'site_name': str(item.get('site_name') or urlparse(url).hostname or '')[:120],
                'locality': locality,
                'city': city,
                'cached_scan_id': cached['id'] if cached else None,
                'cached_sources': cached['sources_found'] if cached else 0,
            })
            if len(candidates) >= 16:
                break
        if len(candidates) >= 16:
            break

    return {
        'locality': locality,
        'city': city,
        'cached_scans': [r for r in cached_rows if _is_fresh(r.get('started_at') or '')],
        'candidates': candidates,
    }


@router.post('/public-scan', status_code=status.HTTP_202_ACCEPTED)
def start_public_scan(payload: DiscoveryInput, request: Request, background_tasks: BackgroundTasks):
    """Run one TinyFish scan per PG/hostel and reuse cached Supabase results for 180 days."""
    db = get_user_db(request)
    if not get_settings().tinyfish_api_key:
        raise HTTPException(503, 'TinyFish is not configured on the backend.')

    actor = _optional_user_id(request, db)
    name = payload.name.strip()
    locality = payload.locality.strip()
    city = (payload.city or 'Delhi').strip() or 'Delhi'
    address = (payload.address or '').strip()

    escaped_name = name.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
    escaped_city = city.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')

    recent_rows = db.table('property_scans').select(
        'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary,search_name,search_address,search_locality,search_city,analysis'
    ).ilike('search_city', escaped_city).in_('status', ['completed', 'partial']).order('started_at', desc=True).limit(30).execute().data or []

    target_key = _canonical_hostel_key(name, None, locality)
    if not payload.force_refresh:
        for row in recent_rows:
            if (row.get('search_failures') or 0) > 4:
                continue
            row_name = (row.get('search_name') or '').strip()
            row_key = _canonical_hostel_key(row_name, row.get('analysis'), row.get('search_locality') or '')
            if row_name.lower() != name.lower() and row_key != target_key:
                continue
            row_loc = (row.get('search_locality') or '').strip().lower()
            if locality and row_loc and locality.lower() != row_loc and row_key != target_key:
                continue
            if _is_fresh(row.get('started_at') or ''):
                return {
                    'cached': True,
                    'running': False,
                    'scan': _load_scan_bundle(db, row),
                    'message': 'Loaded existing verified dossier for this hostel.',
                }

    running_rows = db.table('property_scans').select(
        'id,property_id,status,started_at,search_name,search_locality,search_city'
    ).ilike('search_name', escaped_name).ilike('search_city', escaped_city).eq('status', 'running').order('started_at', desc=True).limit(1).execute().data or []
    if running_rows and _is_fresh(running_rows[0].get('started_at') or '', days=1):
        started = datetime.fromisoformat(running_rows[0]['started_at'].replace('Z', '+00:00'))
        if datetime.now(timezone.utc) - started < timedelta(minutes=2):
            return {
                'cached': True,
                'running': True,
                'scan': running_rows[0],
                'message': 'A scan for this PG/hostel is already running.',
            }

    candidate = {
        'search_name': name,
        'search_address': address,
        'search_locality': locality,
        'search_city': city,
    }
    scan = db.table('property_scans').insert({
        'property_id': payload.property_id,
        'triggered_by': actor,
        'provider': 'tinyfish',
        'status': 'running',
        'scan_kind': 'property',
        **candidate,
    }).execute().data[0]
    background_tasks.add_task(_run_scan, db, payload.property_id, scan['id'], candidate)
    return {
        'cached': False,
        'running': True,
        'scan': scan,
        'message': 'Research started. Checking official records, hostel details, reviews, and student discussions.',
    }


@router.get('/public-scan/{scan_id}')
def get_public_scan(scan_id: str, request: Request):
    db = get_user_db(request)
    row = db.table('property_scans').select(
        'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary,search_name,search_address,search_locality,search_city,analysis'
    ).eq('id', scan_id).maybe_single().execute().data
    if not row:
        raise HTTPException(404, 'Scan not found.')
    return _load_scan_bundle(db, row)


@router.get('/property/{property_id}')
async def property_sources_public(property_id: str, request: Request):
    db = get_user_db(request)

    def _q_listing():
        return db.table('properties').select('id,name,address,locality,city,published').eq('id', property_id).eq('published', True).maybe_single().execute().data

    def _q_latest_scan():
        return db.table('property_scans').select(
            'id,status,started_at,completed_at,sources_found,documents_found,analysis'
        ).eq('property_id', property_id).in_('status', ['completed', 'partial']).order('started_at', desc=True).limit(8).execute().data or []

    listing, scans = await asyncio.gather(
        asyncio.to_thread(_q_listing),
        asyncio.to_thread(_q_latest_scan),
    )
    if not listing:
        raise HTTPException(404, 'Published property not found.')

    best_scan = (
        max(scans, key=lambda sc: _scan_quality_score(sc, listing.get('name') or '', listing.get('locality') or ''))
        if scans
        else None
    )
    ordered_scans = [best_scan, *[s for s in scans if s is not best_scan]] if best_scan else []
    latest_scan_id = best_scan['id'] if best_scan else None

    def _q_sources():
        if latest_scan_id:
            rows = db.table('property_sources').select(
                'id,scan_id,source_type,site_name,title,source_url,excerpt,retrieved_at,match_status,metadata'
            ).eq('scan_id', latest_scan_id).order('retrieved_at', desc=True).limit(80).execute().data or []
            if rows:
                return rows
        return db.table('property_sources').select(
            'id,scan_id,source_type,site_name,title,source_url,excerpt,retrieved_at,match_status,metadata'
        ).eq('property_id', property_id).order('retrieved_at', desc=True).limit(80).execute().data or []

    def _q_docs():
        if latest_scan_id:
            rows = db.table('property_documents').select(
                'id,scan_id,source_id,title,document_type,document_url,source_url,retrieved_at,match_status'
            ).eq('scan_id', latest_scan_id).order('retrieved_at', desc=True).limit(45).execute().data or []
            if rows:
                return rows
        return db.table('property_documents').select(
            'id,scan_id,source_id,title,document_type,document_url,source_url,retrieved_at,match_status'
        ).eq('property_id', property_id).order('retrieved_at', desc=True).limit(45).execute().data or []

    sources, documents = await asyncio.gather(
        asyncio.to_thread(_q_sources),
        asyncio.to_thread(_q_docs),
    )
    gmaps = _google_maps_url(listing.get('name') or '', listing.get('address'), listing.get('locality') or '', listing.get('city') or 'Delhi')
    latest_analysis = _sanitize_analysis(
        (best_scan.get('analysis') if best_scan else None),
        listing.get('name') or '',
        listing.get('locality') or '',
    )
    if not latest_analysis and (sources or documents):
        latest_analysis = analyze_scan_results(
            listing.get('name') or 'Property',
            listing.get('locality') or '',
            listing.get('city') or 'Delhi',
            sources,
            documents,
            gmaps,
        )
    return {
        'scans': ordered_scans[:1],
        'sources': sources,
        'documents': documents,
        'analysis': latest_analysis,
        'google_maps_url': gmaps,
    }


@router.post('/property/{property_id}/scan', status_code=status.HTTP_202_ACCEPTED)
def start_property_scan(property_id: str, request: Request, background_tasks: BackgroundTasks):
    db, actor, role = _staff_db(request)
    if not get_settings().tinyfish_api_key:
        raise HTTPException(503, 'TinyFish is not configured. Put a TinyFish key in backend/.env and restart the API.')
    property_row = db.table('properties').select('id,name,address,city,locality').eq('id', property_id).maybe_single().execute().data
    if not property_row:
        raise HTTPException(404, 'Property not found.')
    recent = db.table('property_scans').select('id,status,started_at,sources_found,documents_found').eq('property_id', property_id).in_('status', ['completed', 'partial']).order('started_at', desc=True).limit(1).execute().data or []
    if recent and _is_fresh(recent[0]['started_at']):
        return {'cached': True, 'scan': recent[0], 'message': 'A completed scan is still fresh. Request the next scan after the 180-day refresh window.'}
    running = db.table('property_scans').select('id,status,started_at').eq('property_id', property_id).eq('status', 'running').limit(1).execute().data or []
    if running:
        return {'cached': True, 'scan': running[0], 'message': 'A scan is already running for this property.'}
    scan = db.table('property_scans').insert({
        'property_id': property_id,
        'triggered_by': actor,
        'status': 'running',
        'provider': 'tinyfish',
        'search_name': property_row.get('name'),
        'search_address': property_row.get('address'),
        'search_locality': property_row.get('locality'),
        'search_city': property_row.get('city'),
    }).execute().data[0]
    background_tasks.add_task(_run_scan, db, property_id, scan['id'], property_row)
    return {'cached': False, 'scan': scan, 'message': 'Web scan started. Results will appear on the property source page when it finishes.'}


@router.get('/discoveries')
def list_discoveries(request: Request):
    db, _, _ = _staff_db(request)
    rows = db.table('property_scans').select(
        'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary,search_name,search_address,search_locality,search_city,analysis'
    ).neq('search_name', '').order('started_at', desc=True).limit(40).execute().data or []
    output = []
    for scan in rows:
        if not scan.get('search_name'):
            continue
        scan_id = scan['id']
        sources = db.table('property_sources').select(
            'id,source_type,site_name,title,source_url,excerpt,retrieved_at,match_status'
        ).eq('scan_id', scan_id).order('retrieved_at', desc=True).limit(40).execute().data or []
        documents = db.table('property_documents').select(
            'id,title,document_type,document_url,source_url,retrieved_at,match_status'
        ).eq('scan_id', scan_id).order('retrieved_at', desc=True).limit(30).execute().data or []
        output.append({**scan, 'sources': sources, 'documents': documents})
    return output


@router.post('/discover', status_code=status.HTTP_202_ACCEPTED)
def discover_property(payload: DiscoveryInput, request: Request, background_tasks: BackgroundTasks):
    db, actor, _ = _staff_db(request)
    if not get_settings().tinyfish_api_key:
        raise HTTPException(503, 'TinyFish is not configured. Put the API key in backend/.env and restart the API.')
    candidate = {
        'search_name': payload.name.strip(),
        'search_address': (payload.address or '').strip(),
        'search_locality': payload.locality.strip(),
        'search_city': payload.city.strip(),
    }
    recent = db.table('property_scans').select(
        'id,property_id,status,started_at,completed_at,sources_found,documents_found'
    ).eq('search_name', candidate['search_name']).eq('search_locality', candidate['search_locality']).eq(
        'search_city', candidate['search_city']
    ).in_('status', ['completed', 'partial']).order('started_at', desc=True).limit(1).execute().data or []
    if recent and _is_fresh(recent[0]['started_at']):
        return {'cached': True, 'scan': recent[0], 'message': 'A scan for this name and area is still fresh for this semester.'}
    running = db.table('property_scans').select('id,status,started_at').eq(
        'search_name', candidate['search_name']
    ).eq('search_locality', candidate['search_locality']).eq('search_city', candidate['search_city']).eq(
        'status', 'running'
    ).limit(1).execute().data or []
    if running:
        return {'cached': True, 'scan': running[0], 'message': 'A scan for this name and area is already running.'}
    scan = db.table('property_scans').insert({
        'property_id': None,
        'triggered_by': actor,
        'provider': 'tinyfish',
        'status': 'running',
        **candidate,
    }).execute().data[0]
    background_tasks.add_task(_run_scan, db, None, scan['id'], candidate)
    return {'cached': False, 'scan': scan, 'message': 'Discovery scan started. No property listing is created until staff promotes the reviewed results.'}


@router.get('/discovery/{scan_id}')
def get_discovery(scan_id: str, request: Request):
    db, _, _ = _staff_db(request)
    row = db.table('property_scans').select(
        'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary,search_name,search_address,search_locality,search_city,analysis'
    ).eq('id', scan_id).maybe_single().execute().data
    if not row or not row.get('search_name'):
        raise HTTPException(404, 'Discovery scan not found.')
    return _load_scan_bundle(db, row)


@router.post('/discovery/{scan_id}/promote')
def promote_discovery(scan_id: str, request: Request):
    db, actor, role = _staff_db(request)
    try:
        result = db.rpc('promote_discovery_scan', {'p_scan_id': scan_id}).execute().data
    except Exception as exc:
        raise HTTPException(409, 'Apply migration 0008 before adding scanned candidates to SafeStay.') from exc
    property_id = result if isinstance(result, str) else (result[0] if isinstance(result, list) and result else None)
    if not property_id:
        raise HTTPException(409, 'This discovery scan cannot be promoted yet.')
    audit_row = db.table('properties').select('id,name').eq('id', property_id).maybe_single().execute().data or {}
    if role == 'admin':
        db.table('admin_audit_logs').insert({
            'actor_id': actor,
            'action': 'property.promoted_from_discovery',
            'target_type': 'property',
            'target_id': property_id,
            'details': {'scan_id': scan_id},
        }).execute()
    return {'property_id': property_id, 'name': audit_row.get('name'), 'published': False}


@router.get('/scan/{scan_id}')
def scan_status(scan_id: str, request: Request):
    db, _, _ = _staff_db(request)
    row = db.table('property_scans').select('id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary,analysis').eq('id', scan_id).maybe_single().execute().data
    if not row:
        raise HTTPException(404, 'Scan not found.')
    return row
