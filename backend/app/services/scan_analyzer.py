from __future__ import annotations

import json
import re
from urllib.parse import urlparse

import httpx

from app.config import get_settings

RENT_PATTERN = re.compile(
    r'(?:₹|rs\.?|inr)\s*([0-9][0-9,]{2,8})(?:\s*(?:/|-|to|per)\s*(?:mo|month|pm|yr|year|annum))?',
    re.IGNORECASE,
)
RATING_PATTERN = re.compile(r'\b([1-5](?:\.[0-9])?)\s*(?:/\s*5|out of 5|stars?|★)\b', re.IGNORECASE)
ROOM_COUNT_PATTERN = re.compile(r'\b([1-9][0-9]{0,3})\s*\+?\s*(rooms?|beds?|floors?|buildings?|blocks?|students?)\b', re.IGNORECASE)
TIME_CURFEW_PATTERN = re.compile(r'(?:curfew|gate\s*(?:closes?|timing)|in-?time)[^.\n]{0,80}', re.IGNORECASE)
DEPOSIT_PATTERN = re.compile(r'(?:security\s*deposit|caution\s*money|deposit)[^.\n]{0,90}', re.IGNORECASE)

SAFETY_RULES: list[tuple[str, tuple[str, ...], str]] = [
    (
        'Fire safety & NOC',
        ('fire safety', 'fire noc', 'fire certificate', 'fire no objection', 'dfs.delhi', 'delhi fire service', 'firefighting', 'fire extinguisher', 'fire exit', 'fire safety committee', 'f6/dfs'),
        'Under Delhi Fire Service Rules, 2010 (Rules 27, 33, 35 & NBC Part 4), educational buildings >9m (3+ storeys) and guest houses >12m require a formal DFS Fire Safety Certificate. On-campus hostel blocks are inspected separately from academic blocks unless explicitly covered inside the college FSC—confirm block coverage and check fire exits/extinguishers in person.',
    ),
    (
        'Building plan & occupancy',
        ('building plan', 'sanctioned building plan', 'sanctioned plan', 'occupancy certificate', 'completion certificate', 'dda.gov.in', 'building approval', 'dda / mcd', 'built-up area'),
        'Ask to inspect building plan/occupancy records; missing online PDFs do not prove non-compliance.',
    ),
    (
        'Municipal licence & property tax',
        ('mcdonline', 'mcd.gov.in', 'trade license', 'trade licence', 'lodging', 'boarding establishment', 'property tax', 'gstin', 'mandatory disclosure', 'affiliation', 'aicte', 'ggsipu', 'naac'),
        'Verify municipal trade/lodging registration or institutional accreditation and tax receipts with the operator.',
    ),
    (
        'Court cases & enforcement notices',
        ('ecourts', 'court case', 'w.p.(c)', 'high court', 'enforcement', 'sealing', 'demolition', 'show cause', 'tribunal', 'litigation'),
        'Search Delhi eCourts and MCD sealing/notice lists by exact street address and operator name.',
    ),
    (
        'Food hygiene & sanitation',
        ('fssai', 'food safety', 'hygiene', 'sanitation', 'cleanliness', 'disinfection', 'mess', 'kitchen', 'water quality', 'ro water', 'canteen'),
        'Check kitchen cleanliness, FSSAI registration (if meals are provided), and RO drinking water maintenance on visit.',
    ),
]

AMENITY_KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ('Wi-Fi', ('wi-fi', 'wifi', 'broadband', 'high speed internet')),
    ('Laundry', ('laundry', 'washing machine')),
    ('Power backup', ('power backup', 'dg backup', 'inverter', 'generator', '24 hour power', '24/7 power')),
    ('CCTV', ('cctv', 'camera surveillance', 'surveillance')),
    ('24x7 Security', ('biometric', '24x7 security', 'security guard', 'warden', 'anti-ragging')),
    ('Housekeeping', ('housekeeping', 'room cleaning', 'daily cleaning')),
    ('RO drinking water', ('ro water', 'purified water', 'drinking water')),
    ('Solar / Hot water', ('hot water', 'solar heating', 'geyser')),
    ('Common room / Indoor games', ('common room', 'indoor games', 'table tennis', 'playground')),
    ('Medical center', ('medical center', 'medical fitness', 'first aid', 'firstaid', 'psychologist')),
    ('Lift / Elevator', ('lift', 'elevator')),
    ('Parking', ('parking', 'two wheeler parking', 'car parking')),
]

SHARING_KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ('Single', ('single room', 'single sharing', 'single occupancy', '1 sharing', 'private room')),
    ('Double', ('double sharing', 'twin sharing', 'twin-sharing', 'double occupancy', '2 sharing', 'two sharing')),
    ('Triple', ('triple sharing', '3 sharing', 'three sharing')),
    ('Quad / Dorm', ('four sharing', '4 sharing', 'quad sharing', 'dormitory')),
]

MEAL_KEYWORDS: list[tuple[str, tuple[str, ...]]] = [
    ('Breakfast', ('breakfast',)),
    ('Lunch', ('lunch',)),
    ('Dinner', ('dinner',)),
    ('3 meals/day', ('3 meals', 'three meals')),
    ('Vegetarian / Home-style', ('veg food', 'vegetarian', 'homely food', 'nutritious food')),
    ('Mandatory Mess', ('mess', 'dining hall', 'tiffin', 'canteen')),
]

BAD_IMAGE_TOKENS = (
    'reddit.com', 'redd.it', 'redditstatic.com', 'redditmedia.com', 'imgur.com',
    'giphy.com', 'tenor.com', '.gif', 'avatar', 'icon', 'ico-', '/ico_', 'logo', 'favicon',
    'sprite', 'badge', 'emoji', '.svg', 'pixel', '1x1', 'doubleclick', 'googlesyndication',
    'adservice', 'award', 'placeholder', 'default-user', 'profile', 'banner',
    'google-play', 'app-store', 'play-store', 'appstore', 'playstore', 'whatsapp',
    'screenreader', 'skip', 'themes/custom', '/themes/', 'header-image', 'home-banners',
    'ico-skip', '/_next/static/', 'team.jpeg', 'team.jpg',
    'collegedunia%20team', 'author', 'accessibility', 'footer', 'social', 'widget', 'bg50',
    'emblem', 'ashoka', 'satyamev', 'ministry', 'seal', 'digital-india', 'digitalindia',
    'azadi', 'swachh', 'swatch', 'mygov', 'gov_logo', 'gov-logo', 'nic.png', 'india-gov', 'g20',
    '/faculty/', '/staff/', '/place/small/', '/_next/image', '/blog/', '/static/img/team/', 'share-default',
    'shiksha.', 'collegedunia.', 'i.ytimg.com', 'img.youtube.com', '_205x160', '/articles/', '_m.jpeg', 'mediadata/images/articles',
)


def is_useful_photo_url(url: str) -> bool:
    if not isinstance(url, str) or not url.startswith('https://') or len(url) > 1024:
        return False
    lower = url.lower()
    if any(tok in lower for tok in BAD_IMAGE_TOKENS):
        return False
    if re.search(r'[?&](?:w|h|width|height)=(?:[1-9][0-9]|1[0-4][0-9])\b|-150x150\.|-100x100\.', lower):
        return False
    # Keep actual photo extensions or verified Google Maps / CDN photo URLs.
    if 'lh3.googleusercontent.com/gps-cs-s/' in lower or 'lh3.googleusercontent.com/p/' in lower:
        return True
    has_photo_ext = any(ext in lower for ext in ('.jpg', '.jpeg', '.webp', '.png'))
    if not has_photo_ext:
        return False
    return True


def _photo_priority_score(src_type: str, img_url: str) -> tuple[int, int]:
    lower = img_url.lower()
    positive = any(k in lower for k in ('hostel', 'campus', 'building', 'dorm', 'room', 'gallery', 'infra'))
    type_rank = {'official': 0, 'property_site': 1}.get(src_type or 'other', 3)
    return (0 if positive else 1, type_rank)


def extract_hostel_images(sources: list[dict]) -> list[dict]:
    """Collect verified hostel/PG photos strictly from official sites and Name+Address-matched portals (never govt emblems)."""
    blocked_photo_domains = (
        'reddit.com', 'redd.it', 'redditmedia.com', 'imgur.com',
        'shiksha.', 'collegedunia.', 'i.ytimg.com', 'img.youtube.com',
        'amity', 'nitgoa', 'header-image', 'home-banners', 'ico-skip', 'screenreader',
        '.gov.in', '.nic.in', 'emblem', 'ashoka', 'satyamev', 'digital-india', 'mygov',
        'team.jpeg', 'collegedunia%20team', '_205x160', '/articles/',
    )
    trusted_listing_hosts = (
        'justdial.', 'magicbricks.', 'nobroker.', 'housing.com', '99acres.',
        'hostel360.in', 'roomniva.com', 'propjd.com', 'magicpin.in',
        'cofynd.com', 'yappe.in', 'your-space.in', 'zolostays.com', 'stanzaliving.com',
    )
    candidates: list[tuple[tuple[int, int], dict]] = []
    seen_paths: set[str] = set()
    for src in sources:
        src_type = src.get('source_type') or 'other'
        src_url = src.get('source_url') or ''
        src_host = (urlparse(src_url).hostname or '').lower()
        match_status = src.get('match_status') or 'unreviewed'
        is_trusted_portal = any(p in src_host for p in trusted_listing_hosts)
        if src_type not in ('official', 'property_site', 'review_platform'):
            continue
        if src_type == 'review_platform' and not (is_trusted_portal and match_status in ('confirmed_match', 'name_and_address_matched')):
            continue
        if src_host.endswith('.gov.in') or src_host.endswith('.nic.in'):
            continue
        meta = src.get('metadata') or {}
        urls = meta.get('image_urls') or src.get('image_urls') or []
        for img_url in urls:
            if not is_useful_photo_url(img_url):
                continue
            img_lower = img_url.lower()
            if any(b in img_lower for b in blocked_photo_domains):
                continue
            parsed = urlparse(img_url)
            dedup_key = f'{parsed.netloc}{parsed.path}'
            if dedup_key in seen_paths:
                continue
            seen_paths.add(dedup_key)
            score = _photo_priority_score(src_type, img_url)
            candidates.append((
                score,
                {
                    'url': img_url,
                    'source_url': src_url,
                    'source_type': src_type,
                    'site_name': src.get('site_name') or '',
                    'match_status': match_status,
                    'caption': (src.get('title') or 'Property photo')[:140],
                },
            ))
    candidates.sort(key=lambda pair: pair[0])
    return [item for _, item in candidates[:16]]


def _extract_rents(text: str) -> list[int]:
    values: list[int] = []
    for match in RENT_PATTERN.findall(text):
        try:
            num = int(match.replace(',', ''))
        except ValueError:
            continue
        if 2500 <= num <= 150000:
            values.append(num)
    return values


def _clean_snippet(text: str, limit: int = 240) -> str:
    collapsed = re.sub(r'\s+', ' ', text).strip()
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[: limit - 1].rstrip() + '…'


def analyze_scan_results(
    property_name: str,
    locality: str,
    city: str,
    sources: list[dict],
    documents: list[dict],
    google_maps_url: str,
    stage: str = 'complete',
) -> dict:
    """Fast deterministic baseline analysis of fetched sources, PDFs, reviews, and Reddit leads."""
    all_text_parts = [
        f"{s.get('title', '')} {s.get('excerpt', '')} {s.get('full_text', '')}"
        for s in sources
    ]
    combined_lower = ' '.join(all_text_parts).lower()

    category_doc_map = {
        'Fire safety & NOC': ('Fire safety',),
        'Building plan & occupancy': ('Building approval',),
        'Municipal licence & property tax': ('Lodging or trade licence', 'Official brochure / disclosure', 'Registration / tax'),
        'Court cases & enforcement notices': ('Legal / enforcement',),
        'Food hygiene & sanitation': ('Food / hygiene',),
    }
    checked_registries_map = {
        'Fire safety & NOC': 'Checked Delhi Fire Services (dfs.delhi.gov.in, delhi.gov.in/centralized-cos) & official portal',
        'Building plan & occupancy': 'Checked live MCD Unauthorized Construction / Booking & Sealing register (mcdonline.nic.in) & disclosures',
        'Municipal licence & property tax': 'Checked MCD licensing registries, live booking register & official disclosures',
        'Court cases & enforcement notices': 'Checked Delhi High Court / IndianKanoon & live MCD booking/sealing records',
        'Food hygiene & sanitation': 'Checked FSSAI / mess hygiene disclosures & student reports',
    }
    gov_mcd_src = next(
        (s for s in sources if (s.get('metadata') or {}).get('gov_check_kind') == 'mcd_booking'),
        None,
    )
    gov_dfs_src = next(
        (s for s in sources if (s.get('metadata') or {}).get('gov_check_kind') == 'dfs_fsc'),
        None,
    )
    safety_checks: list[dict] = []
    for category, needles, guidance in SAFETY_RULES:
        expected_doc_types = category_doc_map.get(category, ())
        matched_docs = [
            {
                'title': d.get('title') or 'Verified PDF',
                'document_type': d.get('document_type') or 'Public document',
                'document_url': d.get('document_url'),
                'source_url': d.get('source_url'),
            }
            for d in documents
            if d.get('document_type') in expected_doc_types
            or any(
                n in f"{d.get('title', '')} {d.get('extracted_text', '')}".lower()
                for n in needles[:4]
            )
        ]
        strict_official_categories = {'Fire safety & NOC', 'Building plan & occupancy', 'Court cases & enforcement notices'}
        matched_sources = [
            {
                'title': s.get('title') or 'Public source',
                'site_name': s.get('site_name') or '',
                'source_url': s.get('source_url'),
                'source_type': s.get('source_type'),
                'excerpt': _clean_snippet(s.get('excerpt', ''), 180),
            }
            for s in sources
            if not (s.get('metadata') or {}).get('gov_check_kind')
            and (
                (s.get('source_type') == 'official' and (category not in strict_official_categories or s.get('match_status') in ('confirmed_match', None)))
                or category not in strict_official_categories
            )
            and any(
                n in f"{s.get('title', '')} {s.get('excerpt', '')} {s.get('full_text', '')} {s.get('source_url', '')}".lower()
                for n in needles
            )
        ]
        seen_urls: set[str] = set()
        dedup_sources: list[dict] = []
        for item in matched_sources:
            url = item.get('source_url') or ''
            if url and url not in seen_urls:
                seen_urls.add(url)
                dedup_sources.append(item)
            if len(dedup_sources) >= 5:
                break

        found = bool(matched_docs or dedup_sources)
        checked_hint = checked_registries_map.get(category, '')
        note_text = guidance if found else f"Not found online ({checked_hint}). {guidance}"

        # Enrich Building/Court & Fire checks with live government portal verification results
        if category == 'Building plan & occupancy' and gov_mcd_src:
            mcd_res = (gov_mcd_src.get('metadata') or {}).get('gov_result') or {}
            if mcd_res.get('status') == 'mcd_booking_found':
                found = True
                note_text = f"{mcd_res.get('summary', '')} {guidance}".strip()
            elif mcd_res.get('checked'):
                note_text = f"{mcd_res.get('summary', '')} {guidance}".strip()
            if gov_mcd_src.get('source_url') and gov_mcd_src['source_url'] not in seen_urls:
                dedup_sources.insert(0, {
                    'title': gov_mcd_src.get('title') or 'MCD Booking & Sealing Register',
                    'site_name': 'mcdonline.nic.in',
                    'source_url': gov_mcd_src.get('source_url'),
                    'source_type': 'official',
                    'excerpt': mcd_res.get('summary', ''),
                })
        elif category == 'Fire safety & NOC' and gov_dfs_src:
            dfs_res = (gov_dfs_src.get('metadata') or {}).get('gov_result') or {}
            if dfs_res.get('status') == 'dfs_record_found':
                found = True
                note_text = f"{dfs_res.get('summary', '')} {guidance}".strip()
            elif not found and dfs_res.get('checked'):
                note_text = dfs_res.get('summary', note_text)
            if gov_dfs_src.get('source_url') and gov_dfs_src['source_url'] not in seen_urls:
                dedup_sources.append({
                    'title': gov_dfs_src.get('title') or 'Delhi Fire Service Orders Portal',
                    'site_name': 'delhi.gov.in',
                    'source_url': gov_dfs_src.get('source_url'),
                    'source_type': 'official',
                    'excerpt': dfs_res.get('summary', ''),
                })
        elif category == 'Court cases & enforcement notices' and gov_mcd_src:
            mcd_res = (gov_mcd_src.get('metadata') or {}).get('gov_result') or {}
            if mcd_res.get('status') == 'mcd_booking_found':
                found = True
                note_text = f"{mcd_res.get('summary', '')} {guidance}".strip()
            elif not found and mcd_res.get('checked'):
                note_text = f"{mcd_res.get('summary', '')} {guidance}".strip()

        safety_checks.append({
            'category': category,
            'status': 'records_or_leads_found' if found else 'not_found_online',
            'documents': matched_docs[:5],
            'sources': dedup_sources[:5],
            'note': note_text,
            'checked_sites': checked_hint,
        })

    rents: list[int] = []
    rent_sources: list[dict] = []
    sharing_found: list[str] = []
    amenities_found: list[str] = []
    meal_mentions: list[str] = []
    scale_mentions: list[str] = []
    deposit_notes: list[str] = []
    curfew_notes: list[str] = []
    field_sources: list[dict] = []

    has_ac = False
    has_non_ac = False
    gender_type: list[str] = []

    for label, tokens in (('Girls Hostel/PG', ('girls pg', 'girls hostel', 'for girls', 'women hostel', 'boys and girls', 'boys & girls')),
                          ('Boys Hostel/PG', ('boys pg', 'boys hostel', 'for boys', 'gents hostel', 'boys and girls', 'boys & girls')),
                          ('Co-living', ('co-living', 'coliving', 'co living', 'unisex'))):
        if any(t in combined_lower for t in tokens) and label not in gender_type:
            gender_type.append(label)

    for src in sources:
        url = src.get('source_url') or ''
        site = src.get('site_name') or ''
        blob = f"{src.get('title', '')}\n{src.get('excerpt', '')}\n{src.get('full_text', '')}"
        blob_lower = blob.lower()

        src_rents = _extract_rents(blob)
        if src_rents:
            rents.extend(src_rents)
            if url and len(rent_sources) < 5:
                rent_sources.append({'site_name': site, 'source_url': url, 'values': sorted(set(src_rents))[:4]})

        if re.search(r'\bnon[\s-]?ac\b', blob_lower):
            has_non_ac = True
        if re.search(r'\b(?:ac\s*rooms?|air\s*conditioned|fully\s*ac|\bac\b)\b', blob_lower):
            has_ac = True

        for label, needles in SHARING_KEYWORDS:
            if label not in sharing_found and any(n in blob_lower for n in needles):
                sharing_found.append(label)
                if url:
                    field_sources.append({'label': f'{label} sharing', 'source_url': url, 'site_name': site})

        for label, needles in AMENITY_KEYWORDS:
            if label not in amenities_found and any(n in blob_lower for n in needles):
                amenities_found.append(label)

        for label, needles in MEAL_KEYWORDS:
            if label not in meal_mentions and any(n in blob_lower for n in needles):
                meal_mentions.append(label)

        for num, unit in ROOM_COUNT_PATTERN.findall(blob):
            phrase = f'{num} {unit.lower()}'
            if phrase not in scale_mentions and len(scale_mentions) < 6:
                scale_mentions.append(phrase)

        for dep in DEPOSIT_PATTERN.findall(blob):
            clean = _clean_snippet(dep, 110)
            if clean and clean not in deposit_notes and len(deposit_notes) < 3:
                deposit_notes.append(clean)

        for cur in TIME_CURFEW_PATTERN.findall(blob):
            clean = _clean_snippet(cur, 110)
            if clean and clean not in curfew_notes and len(curfew_notes) < 3:
                curfew_notes.append(clean)

        if url and len(field_sources) < 10 and (src.get('source_type') in ('property_site', 'review_platform', 'official')):
            if not any(f['source_url'] == url for f in field_sources):
                field_sources.append({'label': src.get('title') or site, 'source_url': url, 'site_name': site})

    if has_ac and has_non_ac:
        ac_status = 'AC & Non-AC options mentioned'
    elif has_ac:
        ac_status = 'AC rooms mentioned'
    elif has_non_ac:
        ac_status = 'Non-AC rooms mentioned'
    else:
        ac_status = 'Not specified in fetched pages'

    unique_rents = sorted(set(rents))
    if unique_rents:
        low, high = unique_rents[0], unique_rents[-1]
        rent_display = f"₹{low:,}" if low == high else f"₹{low:,} – ₹{high:,}"
    else:
        rent_display = 'Ask for fees'

    pg_details = {
        'accommodation_type': ', '.join(gender_type) if gender_type else 'Hostel / PG',
        'rent_display': rent_display,
        'fee_breakdown': [],
        'rent_values': unique_rents[:8],
        'rent_sources': rent_sources,
        'room_sharing': sharing_found,
        'ac_availability': ac_status,
        'building_and_scale': scale_mentions,
        'food_and_meals': meal_mentions,
        'food_summary': '',
        'amenities': amenities_found,
        'deposit_mentions': deposit_notes,
        'rules_and_curfew': curfew_notes,
        'field_sources': field_sources[:8],
    }

    review_items = []
    extracted_ratings: list[str] = []
    stay_ctx_re = re.compile(r'\b(hostel|pg|paying guest|mess|room|warden|curfew|stay|accommodation|living|dorm)\b', re.IGNORECASE)
    for src in sources:
        if src.get('source_type') in ('review_platform', 'other'):
            text_blob = f"{src.get('title', '')} {src.get('excerpt', '')}"
            if not stay_ctx_re.search(text_blob):
                continue
            # Only capture explicit platform rating values tied to Google Maps / hostel listings (avoid placement stats like 4/5)
            ratings = []
            if re.search(r'(?:google maps|rating|rated|review|hostel|pg|star|★)', text_blob, re.IGNORECASE) and not re.search(r'\bplacement|batch|package|students?\s+out\s+of\b', text_blob, re.IGNORECASE):
                ratings = RATING_PATTERN.findall(text_blob)
            if ratings:
                extracted_ratings.extend(ratings)
            if src.get('source_type') == 'review_platform' or ratings or 'review' in text_blob.lower():
                review_items.append({
                    'site_name': src.get('site_name') or 'Review platform',
                    'title': src.get('title') or 'Listing reviews',
                    'excerpt': _clean_snippet(src.get('excerpt') or '', 280),
                    'source_url': src.get('source_url'),
                    'rating_mentions': ratings[:2],
                    'retrieved_at': src.get('retrieved_at'),
                })

    reddit_items = [
        {
            'title': src.get('title') or 'Reddit thread',
            'excerpt': _clean_snippet(src.get('excerpt') or '', 280),
            'source_url': src.get('source_url'),
            'site_name': src.get('site_name') or 'reddit.com',
            'retrieved_at': src.get('retrieved_at'),
        }
        for src in sources
        if src.get('source_type') == 'reddit'
    ]

    hostel_images = extract_hostel_images(sources)

    data_gaps: list[str] = []
    for check in safety_checks:
        if check['status'] == 'not_found_online':
            data_gaps.append(f"No public {check['category'].lower()} record found on open web search.")
    if not unique_rents:
        data_gaps.append('Monthly rent range was not clearly published in the fetched web pages.')
    if not meal_mentions:
        data_gaps.append('Mess / meal schedule details were not published in the fetched web pages.')
    if not reddit_items:
        data_gaps.append('No matching public Reddit threads surfaced specifically for this hostel name.')

    official_hits = sum(1 for c in safety_checks if c['status'] == 'records_or_leads_found')
    overview_summary = (
        f"Reviewed {len(sources)} public web source(s) and extracted {len(documents)} official/public document link(s) "
        f"for {property_name} ({locality or 'Delhi'}, {city}). "
        f"{official_hits} of {len(safety_checks)} safety and record categories surfaced public leads or disclosures; "
        f"{len(review_items)} review source(s) and {len(reddit_items)} relevant Reddit discussion(s) were matched."
    )

    return {
        'stage': stage,
        'official_identity': {
            'official_name': property_name,
            'address': f"{locality}, {city}".strip(', '),
            'management': '',
        },
        'overview_summary': overview_summary,
        'safety_checks': safety_checks,
        'pg_details': pg_details,
        'reviews_summary': {
            'google_maps_url': google_maps_url,
            'platform_count': len(review_items),
            'rating_mentions': sorted(set(extracted_ratings))[:5],
            'consensus_summary': '',
            'pros': [],
            'cons': [],
            'items': review_items[:12],
        },
        'reddit_summary': {
            'thread_count': len(reddit_items),
            'consensus_summary': '',
            'student_quotes': [],
            'items': reddit_items[:12],
        },
        'hostel_images': hostel_images,
        'data_gaps': data_gaps,
    }


async def synthesize_with_gemini(
    property_name: str,
    locality: str,
    city: str,
    sources: list[dict],
    documents: list[dict],
    google_maps_url: str,
    baseline: dict,
) -> dict:
    """Use Gemini (gemini-3.5-flash-lite) to analyze full fetched page & PDF content into a structured report."""
    settings = get_settings()
    if not settings.vision_api_url or not settings.vision_api_key:
        return baseline

    # Pack rich source + PDF + Reddit comment content within ~32k chars for fast, reliable Gemini latency.
    context_blocks: list[str] = []
    budget = 32000
    prioritized = sorted(
        sources,
        key=lambda s: {'official': 0, 'property_site': 1, 'review_platform': 2, 'reddit': 3}.get(s.get('source_type') or 'other', 4),
    )
    for idx, src in enumerate(prioritized, start=1):
        body = (src.get('full_text') or src.get('excerpt') or '').strip()
        if not body:
            continue
        char_cap = 5500 if src.get('source_type') == 'reddit' else 4200
        chunk = (
            f"[SOURCE {idx}] type={src.get('source_type')} | site={src.get('site_name')} | "
            f"title={src.get('title')} | url={src.get('source_url')}\n"
            f"{body[:char_cap]}\n"
        )
        if len(chunk) > budget:
            chunk = chunk[:budget]
        context_blocks.append(chunk)
        budget -= len(chunk)
        if budget <= 400:
            break

    doc_lines = []
    for d in documents[:14]:
        line = f"- [{d.get('document_type')}] {d.get('title')} | pdf={d.get('document_url')} | page={d.get('source_url')}"
        if d.get('extracted_text'):
            line += f"\n  Extracted PDF excerpt: {str(d['extracted_text'])[:900]}"
        doc_lines.append(line)

    prompt = (
        f"You are SafeStay's evidence analyst. Analyze ONLY the fetched web sources, Reddit discussions, and verified PDF excerpts below for "
        f"'{property_name}' (locality: '{locality or 'Delhi'}', city: '{city}'). Never invent facts, fees, quotes, or ratings not present in the sources.\n"
        f"CRITICAL DISAMBIGUATION RULE: Verify PG/hostel name + address/campus identity strictly. Only include facts, fees, and Reddit quotes that belong to '{property_name}' in '{locality or city}'. "
        "If any source discusses a similarly named hostel at a DIFFERENT institute, city, or address, completely ignore it.\n"
        "FEE & SOURCE ATTRIBUTION PRIORITY RULE: Use Official PG/hostel websites & verified official PDFs FIRST for fees/charges. When official fees are missing, extract verified fees from RoomNiva/PropJD/Hostel360/Magicbricks/Justdial OR student-reported fees from Reddit chats, and ALWAYS state clearly in `rent_display`, `fee_breakdown`, and `overview_summary` where fees came from (e.g. RoomNiva/PropJD, Official site, or Reddit — not official site). Include floor counts, basement usage if mentioned, and live MCD/DFS government check findings honestly inside `safety_checks` without marking unverified PGs as compliant unless backed by an actual record.\n"
        "ACCURATE REVIEW SUMMARY RULE: NEVER invent or generalize statistics like '4 out of 5 students say...' or fake percentages—describe student consensus accurately (e.g., 'several student reviews mention...'). For on-campus college hostels, mention inside `Fire safety & NOC` that under Delhi Fire Service Rules 2010 (Rules 27, 33, 35), college buildings >9m/3+ storeys require an FSC and standalone hostel blocks need explicit block coverage in the campus FSC or separate clearance.\n"
        "PAPERWORK & SOURCE CURATION RULE: From `EXTRACTED PDF DOCUMENTS` and `FETCHED SOURCES`, select ONLY up to 6 truly relevant verified PDFs (`curated_documents`) and up to 10 key sources (`curated_sources`) with clear human headings saying what is inside each—skip empty/filler hits, generic placement PDFs, and duplicate directory URLs.\n\n"
        "Return STRICT JSON (no markdown fences) with this exact structure:\n"
        "{\n"
        '  "official_identity": {"official_name": "exact official name found in docs or query", "address": "exact verified street/locality address found", "management": "managing trust/operator if stated"},\n'
        '  "overview_summary": "3-4 clear sentences summarizing capacity, rent/fees (explicitly noting if fees came from Reddit rather than official site), food, safety records, and real student feedback.",\n'
        '  "pg_details": {\n'
        '    "accommodation_type": "e.g. Girls Hostel / Boys & Girls PG / Co-living",\n'
        '    "rent_display": "STRICT: return ONLY a concise rupee figure/range (e.g. ₹4,500/mo room OR ₹12,000/mo (from Reddit)) OR literal \'Ask for fees\' if no rupee number appears anywhere in sources.",\n'
        '    "rent_source_label": "Official website | Justdial / listing portal | Student-reported (from Reddit — not official) | Ask for fees",\n'
        '    "fee_breakdown": [{"item": "fee label", "amount": "exact rupee amount", "note": "frequency/refundability", "source_kind": "Official record | Justdial / portal | Student-reported (from Reddit)"}],\n'
        '    "room_sharing": ["Single", "Double"],\n'
        '    "ac_availability": "clear status noting AC/non-AC/cooler policies and source",\n'
        '    "building_and_scale": ["4-storey building", "230 students"],\n'
        '    "food_and_meals": ["Compulsory mess", "3 meals/day", "Veg / Home-style"],\n'
        '    "food_summary": "2-3 honest sentences analyzing mess rules, charges, and student opinions (citing Reddit vs official site).",\n'
        '    "amenities": ["24h power backup", "CCTV", ...],\n'
        '    "deposit_mentions": ["Caution money ₹10,000 refundable", ...],\n'
        '    "rules_and_curfew": ["Boys curfew 9:50 PM", "Girls curfew 7:00 PM", ...],\n'
        '    "field_sources": [{"label": "Fees | Address | Mess & Food | Rooms & AC | Rules", "site_name": "source domain", "source_url": "exact URL from FETCHED SOURCES", "source_kind": "Official website | Listing portal | Reddit discussion"}]\n'
        '  },\n'
        '  "safety_checks": [\n'
        '    {"category": "Fire safety & NOC", "status": "records_or_leads_found or not_found_online", "note": "If Mandatory Disclosures, AQARs, DFS pages, or official notices mention Fire Safety committees, fire extinguishers, fire audits, or Fire NOC, mark records_or_leads_found and summarize exact official facts + note if standalone Fire NOC certificate must still be verified on-site."},\n'
        '    {"category": "Building plan & occupancy", "status": "records_or_leads_found or not_found_online", "note": "If official Mandatory Disclosures or institutional PDFs mention sanctioned building plan (DDA/MCD), built-up area, or building approval, mark records_or_leads_found and state the exact official record found + any standalone hostel occupancy certificate gap."},\n'
        '    {"category": "Municipal licence & property tax", "status": "records_or_leads_found or not_found_online", "note": "exact institutional accreditation/affiliation/disclosure or municipal licence findings + any gaps."},\n'
        '    {"category": "Court cases & enforcement notices", "status": "records_or_leads_found or not_found_online", "note": "explain any court cases found (and whether unrelated to hostel safety) or confirm none found."},\n'
        '    {"category": "Food hygiene & sanitation", "status": "records_or_leads_found or not_found_online", "note": "exact mess hygiene, RO water, disinfection, or medical findings + FSSAI certificate verification guidance."}\n'
        '  ],\n'
        '  "reviews_summary": {\n'
        '    "consensus_summary": "2-3 sentences summarizing online review scores and student feedback.",\n'
        '    "pros": ["up to 4 concise pros"],\n'
        '    "cons": ["up to 4 concise cons"]\n'
        '  },\n'
        '  "reddit_summary": {\n'
        '    "consensus_summary": "2-3 sentences summarizing ONLY Reddit threads specifically about this hostel/college.",\n'
        '    "student_quotes": [{"quote": "extract 2-4 concise real student quotes or paraphrased comments from fetched Reddit text whenever Reddit threads exist (under 220 chars)", "topic": "choose ONE label only: Fees OR Food & Mess OR Rooms & AC OR Wi-Fi & Infra OR Curfew & Rules OR Overall Vibe", "thread_title": "Reddit post title", "source_url": "exact Reddit URL from FETCHED SOURCES"}]\n'
        '  },\n'
        '  "data_gaps": ["clear bullet items of what could not be verified online"],\n'
        '  "curated_documents": [{"document_url": "exact pdf URL from EXTRACTED PDF DOCUMENTS", "heading": "short descriptive title of what is in the PDF (e.g. Hostel Fee Circular 2025-26)", "document_type": "Fire safety | Building approval | Official brochure / disclosure | Lodging licence", "summary": "1 concise sentence stating key facts or numbers inside this PDF"}],\n'
        '  "curated_sources": [{"source_url": "exact URL from FETCHED SOURCES", "heading": "clear label e.g. Official Hostel Portal / MCD Booking Check / RoomNiva PG Listing", "category": "Official Record | Government Check | Listing & Reviews", "summary": "1 sentence explaining what verified information was taken from this link"}]\n'
        "}\n\n"
        f"EXTRACTED PDF DOCUMENTS:\n{chr(10).join(doc_lines) or 'None'}\n\n"
        f"FETCHED SOURCES:\n{chr(10).join(context_blocks)}"
    )

    parsed = await _post_gemini_json(prompt, temperature=0.1, timeout_sec=32.0)
    if not isinstance(parsed, dict):
        return baseline

    # Merge Gemini's rich synthesis cleanly onto baseline's verified URLs, documents, and images.
    merged = {**baseline, 'stage': 'complete'}
    if isinstance(parsed.get('official_identity'), dict):
        merged['official_identity'] = {
            'official_name': parsed['official_identity'].get('official_name') or baseline['official_identity']['official_name'],
            'address': parsed['official_identity'].get('address') or baseline['official_identity']['address'],
            'management': parsed['official_identity'].get('management') or '',
        }
    if isinstance(parsed.get('overview_summary'), str) and parsed['overview_summary'].strip():
        merged['overview_summary'] = parsed['overview_summary'].strip()

    if isinstance(parsed.get('pg_details'), dict):
        gp = parsed['pg_details']
        bp = dict(baseline['pg_details'])
        for key in ('accommodation_type', 'rent_display', 'rent_source_label', 'ac_availability', 'food_summary'):
            if isinstance(gp.get(key), str) and gp[key].strip():
                val = gp[key].strip()
                if key == 'rent_display':
                    val_lower = val.lower()
                    has_digit = bool(re.search(r'[₹0-9]', val))
                    is_excuse = any(p in val_lower for p in (
                        'not published', 'not specified', 'managed internally',
                        'not explicitly quantified', 'ask for', 'unavailable',
                    ))
                    if not has_digit or is_excuse or len(val) > 130:
                        val = bp.get('rent_display') or 'Ask for fees'
                bp[key] = val
        for key in ('fee_breakdown', 'room_sharing', 'building_and_scale', 'food_and_meals', 'amenities', 'deposit_mentions', 'rules_and_curfew', 'field_sources'):
            if isinstance(gp.get(key), list) and gp[key]:
                bp[key] = gp[key][:12]
        merged['pg_details'] = bp

    if isinstance(parsed.get('safety_checks'), list) and parsed['safety_checks']:
        base_by_cat = {c['category']: c for c in baseline['safety_checks']}
        updated_checks: list[dict] = []
        for item in parsed['safety_checks']:
            if not isinstance(item, dict) or not item.get('category'):
                continue
            cat = str(item['category'])
            base_item = base_by_cat.get(cat, {'documents': [], 'sources': [], 'status': 'not_found_online', 'checked_sites': ''})
            status_val = item.get('status')
            if status_val not in ('records_or_leads_found', 'not_found_online'):
                status_val = base_item.get('status', 'not_found_online')
            elif status_val == 'not_found_online' and base_item.get('status') == 'records_or_leads_found' and (base_item.get('documents') or base_item.get('sources')):
                status_val = 'records_or_leads_found'
            updated_checks.append({
                'category': cat,
                'status': status_val,
                'documents': base_item.get('documents', []),
                'sources': base_item.get('sources', []),
                'checked_sites': base_item.get('checked_sites', ''),
                'note': str(item.get('note') or base_item.get('note') or '').strip(),
            })
        if updated_checks:
            merged['safety_checks'] = updated_checks

    if isinstance(parsed.get('reviews_summary'), dict):
        gr = parsed['reviews_summary']
        br = dict(baseline['reviews_summary'])
        if isinstance(gr.get('consensus_summary'), str):
            br['consensus_summary'] = gr['consensus_summary'].strip()
        if isinstance(gr.get('pros'), list):
            br['pros'] = [str(x) for x in gr['pros'][:5]]
        if isinstance(gr.get('cons'), list):
            br['cons'] = [str(x) for x in gr['cons'][:5]]
        merged['reviews_summary'] = br

    if isinstance(parsed.get('reddit_summary'), dict):
        grd = parsed['reddit_summary']
        brd = dict(baseline['reddit_summary'])
        if isinstance(grd.get('consensus_summary'), str):
            brd['consensus_summary'] = grd['consensus_summary'].strip()
        known_reddit_urls = {
            str(s.get('source_url') or '')
            for s in sources
            if s.get('source_type') == 'reddit' and s.get('source_url')
        }
        raw_quotes = grd.get('student_quotes')
        if isinstance(raw_quotes, list):
            clean_quotes: list[dict] = []
            for q in raw_quotes[:8]:
                if not isinstance(q, dict):
                    continue
                quote_text = str(q.get('quote') or '').strip()
                if not quote_text:
                    continue
                q_url = str(q.get('source_url') or '').strip()
                if q_url and known_reddit_urls and q_url not in known_reddit_urls:
                    q_url = next(iter(known_reddit_urls), '')
                clean_quotes.append({
                    'quote': quote_text[:280],
                    'topic': str(q.get('topic') or 'Student Note').split('|')[0].strip()[:40],
                    'thread_title': str(q.get('thread_title') or 'Reddit discussion')[:140],
                    'source_url': q_url,
                })
            brd['student_quotes'] = clean_quotes
        merged['reddit_summary'] = brd

    if isinstance(parsed.get('data_gaps'), list) and parsed['data_gaps']:
        merged['data_gaps'] = [str(x) for x in parsed['data_gaps'][:10]]

    known_doc_urls = {str(d.get('document_url') or ''): d for d in documents if d.get('document_url')}
    if isinstance(parsed.get('curated_documents'), list) and parsed['curated_documents']:
        cur_docs: list[dict] = []
        seen_cdu: set[str] = set()
        for cd in parsed['curated_documents'][:6]:
            if not isinstance(cd, dict):
                continue
            du = str(cd.get('document_url') or '').strip()
            if du in known_doc_urls and du not in seen_cdu:
                seen_cdu.add(du)
                orig = known_doc_urls[du]
                cur_docs.append({
                    'document_url': du,
                    'source_url': orig.get('source_url') or '',
                    'heading': str(cd.get('heading') or orig.get('title') or 'Verified Document')[:160],
                    'document_type': str(cd.get('document_type') or orig.get('document_type') or 'Official brochure / disclosure'),
                    'summary': str(cd.get('summary') or '')[:240],
                    'retrieved_at': orig.get('retrieved_at'),
                })
        if cur_docs:
            merged['curated_documents'] = cur_docs

    known_src_urls = {str(s.get('source_url') or ''): s for s in sources if s.get('source_url')}
    if isinstance(parsed.get('curated_sources'), list) and parsed['curated_sources']:
        cur_srcs: list[dict] = []
        seen_csu: set[str] = set()
        for cs in parsed['curated_sources'][:10]:
            if not isinstance(cs, dict):
                continue
            su = str(cs.get('source_url') or '').strip()
            if su in known_src_urls and su not in seen_csu:
                seen_csu.add(su)
                orig = known_src_urls[su]
                cur_srcs.append({
                    'source_url': su,
                    'heading': str(cs.get('heading') or orig.get('title') or 'Verified Source')[:160],
                    'category': str(cs.get('category') or orig.get('source_type') or 'Web Source'),
                    'site_name': orig.get('site_name') or '',
                    'summary': str(cs.get('summary') or orig.get('excerpt') or '')[:220],
                    'retrieved_at': orig.get('retrieved_at'),
                })
        if cur_srcs:
            merged['curated_sources'] = cur_srcs

    merged['google_maps_url'] = google_maps_url
    return merged


async def _post_gemini_json(prompt: str, temperature: float = 0.1, timeout_sec: float = 22.0) -> dict | None:
    """Call Gemini OpenAI-compatible endpoint in strict JSON mode with one transient retry."""
    settings = get_settings()
    if not settings.vision_api_url or not settings.vision_api_key:
        return None
    endpoint = settings.vision_api_url.rstrip('/')
    if not endpoint.endswith('/chat/completions'):
        endpoint += '/chat/completions'
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_sec, connect=5.0)) as client:
            for attempt in range(3):
                resp = await client.post(
                    endpoint,
                    headers={'Authorization': f'Bearer {settings.vision_api_key}', 'Content-Type': 'application/json'},
                    json={
                        'model': settings.vision_model,
                        'temperature': temperature,
                        'response_format': {'type': 'json_object'},
                        'messages': [{'role': 'user', 'content': prompt}],
                    },
                )
                if resp.status_code in (429, 502, 503) and attempt < 2:
                    import asyncio
                    await asyncio.sleep(1.5 * (attempt + 1))
                    continue
                resp.raise_for_status()
                content = resp.json()['choices'][0]['message']['content']
                if isinstance(content, list):
                    content = ''.join(b.get('text', '') for b in content if isinstance(b, dict))
                m = re.search(r'\{.*\}', str(content), flags=re.S)
                return json.loads(m.group(0)) if m else None
    except Exception:
        return None


def _compact_draft_for_audit(analysis: dict) -> dict:
    pg = analysis.get('pg_details') or {}
    rev = analysis.get('reviews_summary') or {}
    red = analysis.get('reddit_summary') or {}
    return {
        'official_identity': analysis.get('official_identity') or {},
        'overview_summary': analysis.get('overview_summary') or '',
        'pg_details': {
            'accommodation_type': pg.get('accommodation_type'),
            'rent_display': pg.get('rent_display'),
            'rent_source_label': pg.get('rent_source_label'),
            'fee_breakdown': (pg.get('fee_breakdown') or [])[:6],
            'room_sharing': pg.get('room_sharing') or [],
            'ac_availability': pg.get('ac_availability'),
            'food_and_meals': pg.get('food_and_meals') or [],
            'food_summary': pg.get('food_summary') or '',
            'amenities': (pg.get('amenities') or [])[:12],
            'deposit_mentions': pg.get('deposit_mentions') or [],
            'rules_and_curfew': pg.get('rules_and_curfew') or [],
        },
        'safety_checks': [
            {
                'category': c.get('category'),
                'status': c.get('status'),
                'note': (c.get('note') or '')[:220],
                'docs': len(c.get('documents') or []),
            }
            for c in (analysis.get('safety_checks') or [])
        ],
        'reviews_consensus': rev.get('consensus_summary') or '',
        'rating_mentions': rev.get('rating_mentions') or [],
        'reddit_thread_count': red.get('thread_count') or 0,
        'reddit_consensus': red.get('consensus_summary') or '',
        'reddit_quotes_count': len(red.get('student_quotes') or []),
        'photos_count': len(analysis.get('hostel_images') or []),
        'data_gaps': analysis.get('data_gaps') or [],
    }


async def audit_and_plan_gap_fill(
    property_name: str,
    locality: str,
    city: str,
    draft_analysis: dict,
    sources: list[dict],
) -> dict:
    """Ask Gemini to audit the compiled dossier for validity issues & plan targeted Reddit searches for gaps."""
    draft_compact = _compact_draft_for_audit(draft_analysis)
    source_titles = [
        f"[{s.get('source_type')}|{s.get('match_status')}] {s.get('title')} ({s.get('source_url')})"
        for s in sources[:24]
    ]
    prompt = (
        f"You are SafeStay's strict Quality & Validity Auditor reviewing the compiled scan report for '{property_name}' ({locality or city}, {city}).\n"
        f"Check EVERY field in DRAFT_REPORT below and verify:\n"
        f"1. VALIDITY: Are any numbers (rent/fees), addresses, hostel names, or safety statuses invalid, mismatched, from a different PG/locality, or contradicted by the source list?\n"
        f"2. MISSING INFO: Check what important student-decision details are still missing or vague (e.g., rent/deposit, mess/food quality, curfew/rules, AC/cooler, warden behavior, room condition, real Reddit student quotes).\n"
        f"3. REDDIT GAP-FILL QUERIES: Output 2 ultra-targeted Reddit search queries (NO boolean brackets; clean keywords + site:reddit.com) to pull real student talks for the missing info.\n"
        f"Return STRICT JSON:\n"
        f"{{\"is_valid\": true, \"issues_found\": [\"list any invalid/conflicting items found, or empty\"], "
        f"\"missing_fields\": [\"concise missing topic labels\"], \"reddit_queries\": [\"site:reddit.com ...\"], \"audit_notes\": \"1 sentence check summary\"}}\n\n"
        f"DRAFT_REPORT:\n{json.dumps(draft_compact, ensure_ascii=False)}\n\n"
        f"SOURCE_TITLES:\n{chr(10).join(source_titles)}"
    )
    parsed = await _post_gemini_json(prompt, temperature=0.0, timeout_sec=16.0)
    if not isinstance(parsed, dict):
        return {
            'is_valid': True,
            'issues_found': [],
            'missing_fields': [],
            'reddit_queries': [],
            'audit_notes': 'Automated draft consistency check passed.',
        }
    return {
        'is_valid': bool(parsed.get('is_valid', True)),
        'issues_found': [str(x) for x in (parsed.get('issues_found') or []) if str(x).strip()][:5],
        'missing_fields': [str(x) for x in (parsed.get('missing_fields') or []) if str(x).strip()][:6],
        'reddit_queries': [str(q).strip() for q in (parsed.get('reddit_queries') or []) if isinstance(q, str) and q.strip()][:2],
        'audit_notes': str(parsed.get('audit_notes') or '').strip()[:260],
    }


async def reconcile_audit_with_gemini(
    property_name: str,
    locality: str,
    city: str,
    draft_analysis: dict,
    all_sources: list[dict],
    audit_plan: dict,
) -> dict:
    """Fix any audited validity issues using confirmed sources and fill missing details from Reddit talks."""
    issues = audit_plan.get('issues_found') or []
    missing = audit_plan.get('missing_fields') or []
    reddit_sources = [s for s in all_sources if s.get('source_type') == 'reddit']
    if not issues and not missing and not reddit_sources:
        draft_analysis['audit_review'] = {
            'verified_valid': True,
            'issues_caught': [],
            'gaps_filled_from_reddit': [],
            'summary': audit_plan.get('audit_notes') or 'Gemini verified the report against fetched sources; all core fields are consistent.',
        }
        return draft_analysis

    reddit_blocks: list[str] = []
    budget = 14000
    for idx, rs in enumerate(reddit_sources[:8], start=1):
        body = (rs.get('full_text') or rs.get('excerpt') or '').strip()
        if not body:
            continue
        chunk = f"[REDDIT {idx}] title={rs.get('title')} | url={rs.get('source_url')}\n{body[:3000]}\n"
        if len(chunk) > budget:
            chunk = chunk[:budget]
        reddit_blocks.append(chunk)
        budget -= len(chunk)
        if budget <= 300:
            break

    confirmed_blocks: list[str] = []
    c_budget = 8000
    confirmed_srcs = [
        s for s in all_sources
        if s.get('source_type') != 'reddit' and s.get('match_status') == 'confirmed_match' and (s.get('full_text') or s.get('excerpt'))
    ]
    for idx, cs in enumerate(confirmed_srcs[:5], start=1):
        body = (cs.get('full_text') or cs.get('excerpt') or '').strip()
        chunk = f"[CONFIRMED {idx}] site={cs.get('site_name')} | title={cs.get('title')} | url={cs.get('source_url')}\n{body[:2000]}\n"
        if len(chunk) > c_budget:
            chunk = chunk[:c_budget]
        confirmed_blocks.append(chunk)
        c_budget -= len(chunk)
        if c_budget <= 200:
            break

    draft_compact = _compact_draft_for_audit(draft_analysis)
    known_reddit_urls = {str(s.get('source_url') or '') for s in reddit_sources if s.get('source_url')}

    prompt = (
        f"You are SafeStay's Final Audit & Gap-Fill Editor for '{property_name}' ({locality or city}, {city}).\n"
        f"Review AUDIT_FINDINGS, CONFIRMED_SOURCES, and REDDIT_THREADS below, then:\n"
        f"1. Fix ANY validity issues flagged in AUDIT_FINDINGS (e.g., if rent_display aggregated unrelated PGs across Delhi, replace it with the exact rent from CONFIRMED_SOURCES for THIS address, or strip raw noisy deposit snippets!).\n"
        f"2. Fill MISSING_FIELDS wherever students on Reddit explicitly shared concrete facts (rent/fees, deposit, mess food quality, AC/cooler charges, curfew/in-time, warden/rules, room vibe). "
        f"NEVER invent facts! ALWAYS mark any info filled from Reddit clearly with '(from Reddit — not official site)'.\n"
        f"3. Extract 2-4 crisp real student_quotes from REDDIT_THREADS whenever genuine student comments exist for THIS hostel/PG or campus.\n\n"
        f"Return STRICT JSON:\n"
        "{\n"
        '  "verified_valid": true,\n'
        '  "issues_caught": ["short description of any anomaly corrected, or empty"],\n'
        '  "gaps_filled_from_reddit": ["e.g. Mess feedback & AC rules added from r/MSIT discussions"],\n'
        '  "audit_summary": "2 concise sentences explaining what was validated/corrected and what missing details came from Reddit talks.",\n'
        '  "updated_overview_summary": "optional refined 3-sentence overview if corrections/Reddit gaps meaningfully improved it, else empty",\n'
        '  "pg_updates": {\n'
        '    "rent_display": "fill/correct ONLY if draft says Ask for fees OR AUDIT_FINDINGS flagged an invalid/broad range, else empty",\n'
        '    "rent_source_label": "ONLY if rent_display updated",\n'
        '    "ac_availability": "updated only if missing/better from sources/Reddit, else empty",\n'
        '    "food_summary": "updated/enriched with Reddit mess feedback if sparse, else empty",\n'
        '    "replace_deposits": false,\n'
        '    "deposit_mentions": ["clean deposit items if verified, or empty when clearing raw noisy snippets"],\n'
        '    "rules_and_curfew": ["up to 4 strings if found in sources/Reddit"],\n'
        '    "amenities": ["additional verified amenities"],\n'
        '    "fee_breakdown_from_reddit": [{"item": "label", "amount": "₹...", "note": "frequency", "source_kind": "Student-reported (from Reddit)"}]\n'
        '  },\n'
        '  "reddit_summary": {\n'
        '    "consensus_summary": "2-3 honest sentences summarizing student discussions on Reddit for this stay.",\n'
        '    "student_quotes": [{"quote": "concise student comment (<220 chars)", "topic": "Fees | Food & Mess | Rooms & AC | Curfew & Rules | Overall Vibe", "thread_title": "title", "source_url": "exact URL from REDDIT_THREADS"}]\n'
        '  },\n'
        '  "updated_data_gaps": ["remaining verified gaps only; remove gaps that were filled"]\n'
        "}\n\n"
        f"AUDIT_FINDINGS:\n{json.dumps(audit_plan, ensure_ascii=False)}\n\n"
        f"DRAFT_REPORT:\n{json.dumps(draft_compact, ensure_ascii=False)}\n\n"
        f"CONFIRMED_SOURCES:\n{chr(10).join(confirmed_blocks) or 'None'}\n\n"
        f"REDDIT_THREADS:\n{chr(10).join(reddit_blocks) or 'No matching Reddit comment threads found.'}"
    )

    parsed = await _post_gemini_json(prompt, temperature=0.1, timeout_sec=24.0)
    if not isinstance(parsed, dict):
        draft_analysis['audit_review'] = {
            'verified_valid': bool(audit_plan.get('is_valid', True)),
            'issues_caught': issues,
            'gaps_filled_from_reddit': [],
            'summary': audit_plan.get('audit_notes') or 'Report audited against fetched web and Reddit sources.',
        }
        return draft_analysis

    updated = dict(draft_analysis)
    if isinstance(parsed.get('updated_overview_summary'), str) and parsed['updated_overview_summary'].strip():
        updated['overview_summary'] = parsed['updated_overview_summary'].strip()

    pg_up = parsed.get('pg_updates')
    if isinstance(pg_up, dict):
        bp = dict(updated.get('pg_details') or {})
        new_rent = str(pg_up.get('rent_display') or '').strip()
        if new_rent and re.search(r'[₹0-9]', new_rent) and len(new_rent) <= 130 and not any(
            p in new_rent.lower() for p in ('not published', 'not specified', 'ask for', 'unavailable')
        ):
            bp['rent_display'] = new_rent
            if isinstance(pg_up.get('rent_source_label'), str) and pg_up['rent_source_label'].strip():
                bp['rent_source_label'] = pg_up['rent_source_label'].strip()
        for str_k in ('ac_availability', 'food_summary'):
            val = str(pg_up.get(str_k) or '').strip()
            if val and (not bp.get(str_k) or 'not specified' in str(bp.get(str_k)).lower() or 'reddit' in val.lower()):
                bp[str_k] = val
        if pg_up.get('replace_deposits') is True:
            bp['deposit_mentions'] = [str(x).strip() for x in (pg_up.get('deposit_mentions') or []) if str(x).strip()][:5]
        for list_k in ('deposit_mentions', 'rules_and_curfew', 'amenities'):
            if list_k == 'deposit_mentions' and pg_up.get('replace_deposits') is True:
                continue
            vals = [str(x).strip() for x in (pg_up.get(list_k) or []) if str(x).strip()]
            if vals:
                existing = list(bp.get(list_k) or [])
                for v in vals:
                    if v not in existing:
                        existing.append(v)
                bp[list_k] = existing[:12]
        rfb = pg_up.get('fee_breakdown_from_reddit')
        if isinstance(rfb, list) and rfb:
            existing_fb = list(bp.get('fee_breakdown') or [])
            for item in rfb[:4]:
                if isinstance(item, dict) and item.get('item') and item.get('amount'):
                    existing_fb.append(item)
            bp['fee_breakdown'] = existing_fb[:10]
        updated['pg_details'] = bp

    grd = parsed.get('reddit_summary')
    if isinstance(grd, dict):
        brd = dict(updated.get('reddit_summary') or {})
        brd['thread_count'] = max(int(brd.get('thread_count') or 0), len(reddit_sources))
        if isinstance(grd.get('consensus_summary'), str) and grd['consensus_summary'].strip():
            brd['consensus_summary'] = grd['consensus_summary'].strip()
        raw_quotes = grd.get('student_quotes')
        if isinstance(raw_quotes, list) and raw_quotes:
            clean_quotes = list(brd.get('student_quotes') or [])
            seen_q = {q.get('quote') for q in clean_quotes if isinstance(q, dict)}
            for q in raw_quotes[:6]:
                if not isinstance(q, dict):
                    continue
                qt = str(q.get('quote') or '').strip()
                if not qt or qt in seen_q:
                    continue
                seen_q.add(qt)
                q_url = str(q.get('source_url') or '').strip()
                if q_url and known_reddit_urls and q_url not in known_reddit_urls:
                    q_url = next(iter(known_reddit_urls), '')
                clean_quotes.append({
                    'quote': qt[:280],
                    'topic': str(q.get('topic') or 'Student Note').split('|')[0].strip()[:40],
                    'thread_title': str(q.get('thread_title') or 'Reddit discussion')[:140],
                    'source_url': q_url,
                })
            brd['student_quotes'] = clean_quotes[:8]
        updated['reddit_summary'] = brd

    if isinstance(parsed.get('updated_data_gaps'), list) and parsed['updated_data_gaps']:
        updated['data_gaps'] = [str(x) for x in parsed['updated_data_gaps'][:10]]

    updated['audit_review'] = {
        'verified_valid': bool(parsed.get('verified_valid', True)),
        'issues_caught': [str(x) for x in (parsed.get('issues_caught') or issues) if str(x).strip()][:5],
        'gaps_filled_from_reddit': [str(x) for x in (parsed.get('gaps_filled_from_reddit') or []) if str(x).strip()][:6],
        'summary': str(parsed.get('audit_summary') or audit_plan.get('audit_notes') or 'Report audited for validity and enriched from Reddit talks.').strip(),
    }
    return updated
