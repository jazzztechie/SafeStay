from __future__ import annotations

import asyncio
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import quote, quote_plus, urlparse

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, status
from pydantic import BaseModel, Field
from supabase import Client

from app.config import get_settings
from app.db import get_user_db

router = APIRouter(prefix='/sources', tags=['web sources'])
TINYFISH_SEARCH = 'https://api.search.tinyfish.ai'
TINYFISH_FETCH = 'https://api.fetch.tinyfish.ai'
SCAN_FRESH_DAYS = 180
MAX_FETCH_URLS = 10
GOOGLE_PLACES_SEARCH = 'https://places.googleapis.com/v1/places:searchText'
GOOGLE_PLACES_BASE = 'https://places.googleapis.com/v1/places/'


class DiscoveryInput(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    locality: str = Field(min_length=2, max_length=100)
    city: str = Field(default='Delhi', min_length=2, max_length=100)
    address: str | None = Field(default=None, max_length=500)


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


def _source_type(url: str) -> str:
    host = (urlparse(url).hostname or '').lower()
    if host == 'reddit.com' or host.endswith('.reddit.com'):
        return 'reddit'
    if host == 'google.com' or host.endswith('.google.com') or host == 'maps.google.com':
        return 'google'
    if host.endswith('.gov.in') or host.endswith('.nic.in') or host.endswith('.delhi.gov.in'):
        return 'official'
    if any(token in host for token in (
        'tripadvisor.', 'justdial.', 'mouthshut.', 'magicbricks.', '99acres.',
        'booking.com', 'hostelworld.', 'agoda.', 'goibibo.', 'makemytrip.',
        'trustpilot.', 'housing.com', 'facebook.com', 'yelp.',
    )):
        return 'review_platform'
    return 'other'


def _result_url(item: dict) -> str | None:
    return _safe_http_url(item.get('url') or item.get('link'))


def _looks_like_pdf(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.path.lower().endswith('.pdf') or '.pdf?' in url.lower() or 'format=pdf' in parsed.query.lower()


def _document_category(title: str, excerpt: str) -> str:
    text = f'{title} {excerpt}'.lower()
    for needles, label in (
        (('fire safety', 'fire noc', 'fire certificate', 'fire no objection'), 'Fire safety'),
        (('building plan', 'building approval', 'sanctioned plan', 'occupancy certificate'), 'Building approval'),
        (('lodging', 'boarding establishment', 'trade license', 'trade licence'), 'Lodging or trade licence'),
        (('registration certificate', 'registration number', 'gstin'), 'Registration'),
    ):
        if any(needle in text for needle in needles):
            return label
    return 'Public document'


async def _search(client: httpx.AsyncClient, api_key: str, query: str) -> list[dict]:
    response = await client.get(TINYFISH_SEARCH, params={'query': query, 'location': 'IN', 'language': 'en', 'purpose': 'Find source-linked public information and official accommodation documents for a SafeStay Delhi hostel or PG listing.'}, headers={'X-API-Key': api_key})
    response.raise_for_status()
    data = response.json()
    return data.get('results') or []


async def _run_scan(db: Client, property_id: str | None, scan_id: str, property_row: dict) -> None:
    settings = get_settings()
    if not settings.tinyfish_api_key:
        db.table('property_scans').update({'status': 'failed', 'error_summary': 'TinyFish API key is not configured on the backend.', 'completed_at': datetime.now(timezone.utc).isoformat()}).eq('id', scan_id).execute()
        return

    name = property_row.get('name') or property_row.get('search_name') or ''
    address = property_row.get('address') or property_row.get('search_address') or ''
    locality = property_row.get('locality') or property_row.get('search_locality') or ''
    city = property_row.get('city') or property_row.get('search_city') or 'Delhi'
    identity = f'"{name}" "{address}" {locality} {city}'.strip()
    queries = [
        (f'{identity} fire safety NOC fire certificate Delhi official', 'official'),
        (f'site:dfs.delhi.gov.in OR site:delhi.gov.in "{name}" fire NOC certificate {locality} Delhi', 'official'),
        (f'{identity} building plan approval lodging boarding license Delhi official', 'official'),
        (f'site:mcdonline.nic.in OR site:mcd.gov.in OR site:dda.gov.in "{name}" building plan occupancy certificate {locality}', 'official'),
        (f'{identity} court case enforcement notice municipal authority Delhi', 'official'),
        (f'{identity} official website PG hostel photos rent amenities', 'property_site'),
        (f'{identity} hostel PG reviews discussion Delhi independent', 'other'),
    ]
    try:
        timeout = httpx.Timeout(155.0, connect=10.0)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            search_results = await asyncio.gather(*(_search(client, settings.tinyfish_api_key, query) for query, _ in queries), return_exceptions=True)
            entries: dict[str, dict] = {}
            failures = 0
            for (query, preferred_type), result in zip(queries, search_results):
                if isinstance(result, Exception):
                    failures += 1
                    continue
                for item in result:
                    url = _result_url(item)
                    if not url:
                        continue
                    kind = _source_type(url)
                    if kind in ('google', 'reddit'):
                        # Google review content is provided through Places on demand. Reddit content
                        # requires explicit platform permission for collection; the UI links to Reddit.
                        continue
                    old = entries.get(url)
                    entries[url] = {
                        'url': url,
                        'title': str(item.get('title') or 'Untitled result')[:300],
                        'excerpt': str(item.get('snippet') or item.get('description') or '')[:1000],
                        'site_name': str(item.get('site_name') or '')[:200],
                        'source_type': preferred_type if kind == 'other' and preferred_type == 'property_site' else kind,
                        'search_query': query[:500],
                        'pdf_url': _safe_http_url(item.get('pdf_url')),
                        'retrieved_at': datetime.now(timezone.utc).isoformat(),
                    } if old is None else old

            # Fetch across source categories so government-heavy results do not crowd out
            # the property site, resident discussions, and independent review platforms.
            source_buckets: dict[str, list[str]] = {}
            for url, entry in entries.items():
                source_buckets.setdefault(entry['source_type'], []).append(url)
            fetch_urls: list[str] = []
            while len(fetch_urls) < MAX_FETCH_URLS and any(source_buckets.values()):
                for bucket in source_buckets.values():
                    if bucket and len(fetch_urls) < MAX_FETCH_URLS:
                        fetch_urls.append(bucket.pop(0))
            fetch_results: list[dict] = []
            if fetch_urls:
                try:
                    response = await client.post(TINYFISH_FETCH, headers={'X-API-Key': settings.tinyfish_api_key}, json={
                        'urls': fetch_urls,
                        'format': 'markdown',
                        'links': True,
                        'image_links': True,
                        'purpose': 'Find source-linked public information and official accommodation documents for a SafeStay Delhi hostel or PG listing.',
                        'per_url_timeout_ms': 45000,
                        'ttl': 0,
                    })
                    response.raise_for_status()
                    fetch_body = response.json()
                    fetch_results = fetch_body.get('results') or []
                    failures += len(fetch_body.get('errors') or [])
                except httpx.HTTPError:
                    # Search leads are still useful when a source blocks or times out during page fetch.
                    failures += len(fetch_urls)

            for fetched in fetch_results:
                url = _safe_http_url(fetched.get('url'))
                if not url or url not in entries or _source_type(url) == 'google':
                    continue
                text = str(fetched.get('text') or '')
                if text:
                    entries[url]['excerpt'] = text[:1200]
                    entries[url]['title'] = str(fetched.get('title') or entries[url]['title'])[:300]
                entries[url]['fetched'] = True
                entries[url]['image_urls'] = [x for x in (fetched.get('image_links') or []) if isinstance(x, str) and x.startswith('https://')][:20]

            source_for_url: dict[str, str] = {}
            for item in entries.values():
                row = {
                    'property_id': property_id,
                    'scan_id': scan_id,
                    'source_type': item['source_type'],
                    'site_name': item['site_name'] or (urlparse(item['url']).hostname or ''),
                    'title': item['title'],
                    'source_url': item['url'],
                    'excerpt': item['excerpt'],
                    'search_query': item['search_query'],
                    'match_status': 'unreviewed',
                    'retrieved_at': item['retrieved_at'],
                    'metadata': {'fetched': item.get('fetched', False), 'image_urls': item.get('image_urls', [])},
                }
                saved = db.table('property_sources').insert(row).execute().data
                if saved:
                    source_for_url[item['url']] = saved[0]['id']

            document_rows = []
            for item in entries.values():
                candidates: list[str] = []
                if _looks_like_pdf(item['url']):
                    candidates.append(item['url'])
                if item.get('pdf_url') and _looks_like_pdf(item['pdf_url']):
                    candidates.append(item['pdf_url'])
                fetched = next((r for r in fetch_results if r.get('url') == item['url']), {})
                for link in fetched.get('links') or []:
                    link_url = _safe_http_url(link if isinstance(link, str) else link.get('url') or link.get('href') if isinstance(link, dict) else None)
                    if link_url and _looks_like_pdf(link_url):
                        candidates.append(link_url)
                for pdf_url in dict.fromkeys(candidates):
                    document_rows.append({
                        'property_id': property_id,
                        'scan_id': scan_id,
                        'source_id': source_for_url.get(item['url']),
                        'title': item['title'],
                        'document_type': _document_category(item['title'], item['excerpt']),
                        'document_url': pdf_url,
                        'source_url': item['url'],
                        'retrieved_at': datetime.now(timezone.utc).isoformat(),
                        'match_status': 'unreviewed',
                    })
            if document_rows:
                db.table('property_documents').insert(document_rows).execute()

        db.table('property_scans').update({
            'status': 'completed' if failures == 0 else 'partial',
            'completed_at': datetime.now(timezone.utc).isoformat(),
            'sources_found': len(entries),
            'documents_found': len(document_rows),
            'search_failures': failures,
        }).eq('id', scan_id).execute()
    except Exception as exc:
        # Keep provider response bodies and request headers out of logs and client-visible errors.
        db.table('property_scans').update({'status': 'failed', 'error_summary': f'Web source scan failed ({type(exc).__name__}).', 'completed_at': datetime.now(timezone.utc).isoformat()}).eq('id', scan_id).execute()


@router.get('/property/{property_id}')
def property_sources_public(property_id: str, request: Request):
    db = get_user_db(request)
    prop = db.table('properties').select('id').eq('id', property_id).eq('published', True).maybe_single().execute().data
    if not prop:
        raise HTTPException(404, 'Published property not found.')
    scans = db.table('property_scans').select('id,status,started_at,completed_at,sources_found,documents_found').eq('property_id', property_id).in_('status', ['completed','partial']).order('started_at', desc=True).limit(20).execute().data or []
    sources = db.table('property_sources').select('id,scan_id,source_type,site_name,title,source_url,excerpt,retrieved_at,match_status,metadata').eq('property_id', property_id).order('retrieved_at', desc=True).limit(100).execute().data or []
    documents = db.table('property_documents').select('id,scan_id,source_id,title,document_type,document_url,source_url,retrieved_at,match_status').eq('property_id', property_id).order('retrieved_at', desc=True).limit(50).execute().data or []
    listing = db.table('properties').select('name,address,locality,city').eq('id', property_id).single().execute().data
    google_query = ' '.join(filter(None, [listing.get('name'), listing.get('address'), listing.get('locality'), listing.get('city')]))
    return {'scans': scans, 'sources': sources, 'documents': documents, 'google_maps_url': f'https://www.google.com/maps/search/?api=1&query={quote_plus(google_query)}'}


@router.get('/property/{property_id}/google-reviews')
async def google_reviews_public(property_id: str, request: Request):
    """Fetch current Places data on demand; Google review content is never persisted."""
    settings = get_settings()
    db = get_user_db(request)
    listing = db.table('properties').select('id,name,address,locality,city').eq('id', property_id).eq('published', True).maybe_single().execute().data
    if not listing:
        raise HTTPException(404, 'Published property not found.')
    query = ' '.join(filter(None, [listing.get('name'), listing.get('address'), listing.get('locality'), listing.get('city')]))
    maps_search_url = f'https://www.google.com/maps/search/?api=1&query={quote_plus(query)}'
    if not settings.google_maps_api_key:
        return {'configured': False, 'maps_url': maps_search_url, 'message': 'Google Places API is not configured. Open Google Maps to check this listing.'}

    headers = {'X-Goog-Api-Key': settings.google_maps_api_key, 'Content-Type': 'application/json'}
    timeout = httpx.Timeout(15.0, connect=5.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            search = await client.post(
                GOOGLE_PLACES_SEARCH,
                headers={**headers, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.googleMapsUri'},
                json={'textQuery': query, 'pageSize': 1, 'languageCode': 'en', 'regionCode': 'IN'},
            )
            search.raise_for_status()
            places = search.json().get('places') or []
            if not places:
                return {'configured': True, 'matched': False, 'maps_url': maps_search_url, 'reviews': []}
            place = places[0]
            place_id = place.get('id')
            if not place_id:
                raise HTTPException(502, 'Google Places did not return a place identifier.')
            place_address = str(place.get('formattedAddress') or '')
            locality = ' '.join((listing.get('locality') or '').lower().split())
            normalized_place_address = ' '.join(place_address.lower().split())
            stop_words = {'the', 'pg', 'hostel', 'stay', 'living', 'rooms', 'house', 'nest', 'home', 'guest', 'delhi'}
            name_tokens = {word for word in re.findall(r'[a-z0-9]+', (listing.get('name') or '').lower()) if len(word) > 2 and word not in stop_words}
            place_name = str((place.get('displayName') or {}).get('text') or '')
            place_tokens = set(re.findall(r'[a-z0-9]+', place_name.lower()))
            locality_matches = not locality or locality in normalized_place_address
            name_matches = not name_tokens or bool(name_tokens & place_tokens)
            if not locality_matches or not name_matches:
                return {
                    'configured': True,
                    'matched': False,
                    'candidate_name': place_name,
                    'candidate_address': place_address,
                    'maps_url': place.get('googleMapsUri') or maps_search_url,
                    'message': 'Google returned a possible listing, but its address did not match the SafeStay locality. Check the candidate in Google Maps before trusting its reviews.',
                    'reviews': [],
                }
            details = await client.get(
                GOOGLE_PLACES_BASE + quote(place_id, safe=''),
                headers={**headers, 'X-Goog-FieldMask': 'id,displayName,formattedAddress,rating,userRatingCount,reviews,googleMapsUri'},
            )
            details.raise_for_status()
            data = details.json()
    except httpx.HTTPStatusError as exc:
        # Do not expose provider payloads or API-key diagnostics to public clients.
        code = exc.response.status_code
        if code in (400, 401, 403):
            raise HTTPException(503, 'Google Places is unavailable. Check that Places API (New), billing and the server key are configured.') from exc
        raise HTTPException(502, f'Google Places returned HTTP {code}.') from exc
    except httpx.RequestError as exc:
        raise HTTPException(503, 'Google Places could not be reached.') from exc

    reviews = []
    for review in data.get('reviews') or []:
        author = review.get('authorAttribution') or {}
        text_obj = review.get('text') or {}
        reviews.append({
            'rating': review.get('rating'),
            'text': text_obj.get('text') or '',
            'language_code': text_obj.get('languageCode'),
            'published': review.get('relativePublishTimeDescription') or '',
            'author_name': author.get('displayName') or 'Google Maps contributor',
            'author_url': author.get('uri'),
            'author_photo_url': author.get('photoUri'),
            'review_url': review.get('googleMapsUri') or data.get('googleMapsUri'),
        })
    return {
        'configured': True,
        'matched': True,
        'place_name': (data.get('displayName') or {}).get('text') or '',
        'formatted_address': data.get('formattedAddress') or '',
        'rating': data.get('rating'),
        'review_count': data.get('userRatingCount'),
        'maps_url': data.get('googleMapsUri') or maps_search_url,
        'reviews': reviews[:5],
    }


@router.post('/property/{property_id}/scan', status_code=status.HTTP_202_ACCEPTED)
def start_property_scan(property_id: str, request: Request, background_tasks: BackgroundTasks):
    db, actor, role = _staff_db(request)
    if not get_settings().tinyfish_api_key:
        raise HTTPException(503, 'TinyFish is not configured. Put a rotated TinyFish key in backend/.env and restart the API.')
    property_row = db.table('properties').select('id,name,address,city,locality').eq('id', property_id).maybe_single().execute().data
    if not property_row:
        raise HTTPException(404, 'Property not found.')
    recent = db.table('property_scans').select('id,status,started_at,sources_found,documents_found').eq('property_id', property_id).in_('status', ['completed','partial']).order('started_at', desc=True).limit(1).execute().data or []
    if recent:
        started = datetime.fromisoformat(recent[0]['started_at'].replace('Z', '+00:00'))
        if datetime.now(timezone.utc) - started < timedelta(days=SCAN_FRESH_DAYS):
            return {'cached': True, 'scan': recent[0], 'message': 'A completed scan is still fresh. Request the next scan after the semester refresh window.'}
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
        'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary,search_name,search_address,search_locality,search_city'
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
    if recent:
        started = datetime.fromisoformat(recent[0]['started_at'].replace('Z', '+00:00'))
        if datetime.now(timezone.utc) - started < timedelta(days=SCAN_FRESH_DAYS):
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
        'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary,search_name,search_address,search_locality,search_city'
    ).eq('id', scan_id).maybe_single().execute().data
    if not row or not row.get('search_name'):
        raise HTTPException(404, 'Discovery scan not found.')
    sources = db.table('property_sources').select(
        'id,source_type,site_name,title,source_url,excerpt,retrieved_at,match_status'
    ).eq('scan_id', scan_id).order('retrieved_at', desc=True).limit(40).execute().data or []
    documents = db.table('property_documents').select(
        'id,title,document_type,document_url,source_url,retrieved_at,match_status'
    ).eq('scan_id', scan_id).order('retrieved_at', desc=True).limit(30).execute().data or []
    return {**row, 'sources': sources, 'documents': documents}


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
    row = db.table('property_scans').select('id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,error_summary').eq('id', scan_id).maybe_single().execute().data
    if not row:
        raise HTTPException(404, 'Scan not found.')
    return row
