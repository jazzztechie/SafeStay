from __future__ import annotations

import asyncio
import json
import re
from urllib.parse import quote_plus, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup
from curl_cffi.requests import AsyncSession
from ddgs import DDGS

from app.config import get_settings

BOT_BLOCKED_DIRECT_HOSTS = ('justdial.com', 'reddit.com')

BAD_PHOTO_TOKENS = (
    'logo', 'icon', 'avatar', 'sprite', '.svg', '.gif', 'emblem', 'ashoka',
    'satyamev', 'favicon', 'bg50', '_next/static', 'google-play', 'app-store',
    'play-store', 'appstore', 'playstore', 'whatsapp', 'widget', 'header-image',
    'home-banners', 'og-banner', 'default-user', 'placeholder', 'pixel', '1x1',
    '/faculty/', '/staff/', '/place/small/', '-150x150.', '-100x100.', '/_next/image', '/blog/', '/static/img/team/', 'share-default',
    'shiksha.', 'collegedunia.', 'i.ytimg.com', 'img.youtube.com', '_205x160', '/articles/', '_m.jpeg', 'mediadata/images/articles',
)

GALLERY_HINTS = (
    'lh3.googleusercontent.com/gps-cs-s',
    'lh3.googleusercontent.com/p/',
    'websiteupload.s3',
    'img.magicpin.com',
    'propjd.com/properties',
    'yzptpwqrvnpizooqcved.supabase.co',
    'hostel', 'pg-photos', 'room', 'building', 'campus', 'dorm', 'gallery',
)


def _is_clean_http_url(url: str) -> bool:
    if not isinstance(url, str) or not url.startswith(('http://', 'https://')):
        return False
    low = url.lower()
    if any(bad in low for bad in ('bing.com/aclick', 'google.com/url', 'duckduckgo.com/y.js')):
        return False
    return bool(urlparse(url).hostname)


def ddg_search(query: str, max_results: int = 8) -> list[dict]:
    """Free DuckDuckGo search wrapper filtering ad redirects and relative links."""
    try:
        with DDGS(timeout=8) as d:
            rows = list(d.text(query, region='in-en', max_results=max_results))
        out: list[dict] = []
        for r in rows:
            u = str(r.get('href') or '').strip()
            if not _is_clean_http_url(u):
                continue
            out.append({
                'title': str(r.get('title') or '')[:300],
                'url': u,
                'snippet': str(r.get('body') or '')[:1000],
                'site_name': urlparse(u).hostname or '',
            })
        return out
    except Exception:
        return []


async def ddg_search_async(query: str, max_results: int = 8, timeout_sec: float = 10.0) -> list[dict]:
    """Run ddg_search in a thread with a strict asyncio wall-clock timeout."""
    try:
        return await asyncio.wait_for(asyncio.to_thread(ddg_search, query, max_results), timeout=timeout_sec)
    except Exception:
        return []


async def reddit_json_search(client: httpx.AsyncClient, query: str, limit: int = 6) -> list[dict]:
    """Direct public Reddit search JSON endpoint (no auth required)."""
    try:
        r = await client.get(
            f'https://www.reddit.com/search.json?q={quote_plus(query)}&limit={limit}&sort=relevance',
            headers={'User-Agent': 'SafeStayResearchBot/0.3'},
            timeout=10.0,
        )
        if r.status_code != 200:
            return []
        children = ((r.json() or {}).get('data') or {}).get('children') or []
        out: list[dict] = []
        for ch in children:
            d = ch.get('data') or {}
            permalink = d.get('permalink') or ''
            if not permalink:
                continue
            selftext = (d.get('selftext') or '').strip()
            sub = d.get('subreddit_name_prefixed') or 'r/reddit'
            out.append({
                'title': str(d.get('title') or '')[:300],
                'url': f'https://www.reddit.com{permalink}',
                'snippet': f"[{sub}, {d.get('num_comments', 0)} comments] {selftext[:700]}".strip(),
                'site_name': 'reddit.com',
            })
        return out
    except Exception:
        return []


def _is_gallery_photo_url(u: str) -> bool:
    if not isinstance(u, str) or not u.startswith('https://') or len(u) > 1024:
        return False
    low = u.lower()
    if any(b in low for b in BAD_PHOTO_TOKENS):
        return False
    if any(h in low for h in GALLERY_HINTS):
        return True
    return any(ext in low for ext in ('.jpg', '.jpeg', '.webp', '.png'))


def extract_structured_html(url: str, html: str) -> dict:
    """Parse JSON-LD, Next.js metadata, verified gallery URLs, PDF links, and visible text from HTML."""
    soup = BeautifulSoup(html, 'html.parser')
    title = soup.title.string.strip() if soup.title and soup.title.string else ''

    # 1) JSON-LD structured data (RealEstateListing, LocalBusiness, Hostel, AggregateRating)
    json_ld_items: list = []
    for tag in soup.find_all('script', attrs={'type': 'application/ld+json'}):
        raw = tag.string or tag.get_text() or ''
        if raw.strip():
            try:
                parsed = json.loads(raw)
                json_ld_items.append(parsed)
            except Exception:
                pass

    # 2) __NEXT_DATA__ compact properties snippet (if useful)
    next_data_text = ''
    nd = soup.find('script', id='__NEXT_DATA__')
    if nd and (nd.string or nd.get_text()):
        try:
            parsed_nd = json.loads(nd.string or nd.get_text())
            page_props = (parsed_nd.get('props') or {}).get('pageProps')
            if isinstance(page_props, dict) and page_props:
                next_data_text = json.dumps(page_props, ensure_ascii=False)[:2400]
        except Exception:
            pass

    # 3) PDF links inside the page (anchor text + absolute URL)
    pdf_links: list[dict] = []
    seen_pdfs: set[str] = set()
    for a in soup.find_all('a', href=True):
        href = (a.get('href') or '').strip()
        if '.pdf' in href.lower():
            abs_u = urljoin(url, href)
            if abs_u.startswith(('http://', 'https://')) and abs_u not in seen_pdfs:
                seen_pdfs.add(abs_u)
                pdf_links.append({
                    'url': abs_u,
                    'text': a.get_text(' ', strip=True)[:200],
                })

    # 4) Verified gallery photo URLs (og:image, img src/data-src, embedded Google Photos/CDN URLs in scripts)
    imgs: list[str] = []
    def _add_img(candidate: str) -> None:
        clean = candidate.replace('\\u0026', '&').rstrip('\\,').strip()
        if clean.startswith('//'):
            clean = f'https:{clean}'
        elif clean.startswith('/'):
            clean = urljoin(url, clean)
        if _is_gallery_photo_url(clean) and clean not in imgs:
            imgs.append(clean)

    for meta in soup.find_all('meta', attrs={'property': re.compile(r'og:image|twitter:image', re.I)}):
        _add_img(meta.get('content') or '')
    for im in soup.find_all('img'):
        for attr in ('src', 'data-src', 'data-lazy-src', 'data-original'):
            val = im.get(attr) or ''
            if val:
                _add_img(val)
    for raw_url in re.findall(r'https://[^\s"\'\\<>]+?(?:\.jpg|\.jpeg|\.webp|\.png|lh3\.googleusercontent\.com/[^\s"\'\\<>]+)', html):
        if any(h in raw_url.lower() for h in ('lh3.googleusercontent.com/gps-cs-s', 'lh3.googleusercontent.com/p/', 'pg-photos', 'propjd.com/properties', 'img.magicpin.com', 'websiteupload.s3')):
            _add_img(raw_url)

    # 5) Clean visible body text + compact JSON-LD prefix so downstream extractors catch structured prices/ratings
    for bad in soup(['script', 'style', 'noscript', 'svg']):
        bad.decompose()
    visible_text = re.sub(r'\s+', ' ', soup.get_text(' ', strip=True))
    structured_prefix = ''
    if json_ld_items:
        structured_prefix += f"[STRUCTURED JSON-LD] {json.dumps(json_ld_items, ensure_ascii=False)[:1800]}\n"
    if next_data_text:
        structured_prefix += f"[PAGE PROPS] {next_data_text[:1400]}\n"
    combined_text = f"{structured_prefix}{visible_text}".strip()

    return {
        'url': url,
        'title': title[:300],
        'text': combined_text[:8000],
        'excerpt': visible_text[:1000],
        'image_urls': imgs[:14],
        'pdf_links': pdf_links[:16],
    }


async def direct_fetch_pages(urls: list[str], timeout_sec: float = 12.0) -> dict[str, dict]:
    """Fetch unblocked directory, official, and hostel HTML pages concurrently via Chrome TLS."""
    out: dict[str, dict] = {}
    targets = [
        u for u in urls
        if _is_clean_http_url(u)
        and not any(b in (urlparse(u).hostname or '').lower() for b in BOT_BLOCKED_DIRECT_HOSTS)
        and not u.lower().endswith('.pdf')
    ]
    if not targets:
        return out

    async with AsyncSession(impersonate='chrome', timeout=timeout_sec, verify=False) as session:
        async def _one(u: str) -> None:
            try:
                r = await session.get(u, allow_redirects=True)
                ct = (r.headers.get('content-type') or '').lower()
                if r.status_code != 200 or 'html' not in ct or len(r.text) < 500:
                    return
                head_low = r.text[:1800].lower()
                if any(m in head_low for m in ('prove your humanity', 'attention required', 'just a moment', 'access denied', 'cf-chl-')):
                    return
                parsed = extract_structured_html(str(r.url), r.text)
                if len(parsed['text']) >= 180 or parsed['image_urls']:
                    out[u] = parsed
            except Exception:
                return

        try:
            await asyncio.wait_for(asyncio.gather(*(_one(u) for u in targets)), timeout=timeout_sec + 3.0)
        except Exception:
            pass
    return out


async def hop1_entity_planner(
    name: str,
    address: str,
    locality: str,
    city: str,
    candidates: list[dict],
) -> dict:
    """Use fast Gemini Flash Lite call to disambiguate exact PG/hostel address & select best Hop-2 URLs/queries."""
    fallback = {
        'canonical_name': name,
        'exact_address': address or f'{locality}, {city}'.strip(', '),
        'official_website': '',
        'urls_to_fetch': [c['url'] for c in candidates[:8] if c.get('url')],
        'hop2_queries': [],
    }
    settings = get_settings()
    if not settings.vision_api_url or not settings.vision_api_key or not candidates:
        return fallback

    compact_hits = [
        {
            'url': c.get('url', ''),
            'title': (c.get('title') or '')[:140],
            'snippet': (c.get('snippet') or c.get('excerpt') or '')[:220],
        }
        for c in candidates[:18]
        if c.get('url')
    ]
    prompt = (
        f"You are researching '{name}' (hint locality: '{locality or city}', user address hint: '{address or 'none'}', city: '{city}').\n"
        f"From these Hop-1 search hits:\n"
        f"1. Resolve canonical_name, exact_address (with street/block/pin if seen), and official_website (if one exists).\n"
        f"2. Pick up to 9 urls_to_fetch that clearly match THIS SAME property & locality (ignore branches at other localities or different colleges!). Prioritize official portal, hostel360, roomniva, propjd, magicpin, cofynd, yappe, collegedunia, shiksha.\n"
        f"3. Generate 2 targeted hop2_queries using the exact canonical name + street address for Reddit or reviews/safety.\n"
        f"Return STRICT JSON ONLY: "
        f"{{\"canonical_name\":\"\",\"exact_address\":\"\",\"official_website\":\"\",\"urls_to_fetch\":[],\"hop2_queries\":[]}}\n\n"
        f"HITS:\n{json.dumps(compact_hits, ensure_ascii=False)}"
    )
    endpoint = settings.vision_api_url.rstrip('/')
    if not endpoint.endswith('/chat/completions'):
        endpoint += '/chat/completions'
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=4.0)) as client:
            r = await client.post(
                endpoint,
                headers={'Authorization': f'Bearer {settings.vision_api_key}', 'Content-Type': 'application/json'},
                json={'model': settings.vision_model, 'temperature': 0.0, 'response_format': {'type': 'json_object'}, 'messages': [{'role': 'user', 'content': prompt}]},
            )
            r.raise_for_status()
            content = r.json()['choices'][0]['message']['content']
        m = re.search(r'\{.*\}', str(content), flags=re.S)
        if not m:
            return fallback
        parsed = json.loads(m.group(0))
        return {
            'canonical_name': str(parsed.get('canonical_name') or name).strip(),
            'exact_address': str(parsed.get('exact_address') or fallback['exact_address']).strip(),
            'official_website': str(parsed.get('official_website') or '').strip(),
            'urls_to_fetch': [u for u in (parsed.get('urls_to_fetch') or []) if isinstance(u, str) and u.startswith('http')][:10],
            'hop2_queries': [q for q in (parsed.get('hop2_queries') or []) if isinstance(q, str) and q.strip()][:3],
        }
    except Exception:
        return fallback


async def verify_hostel_photos_with_vision(
    candidate_photos: list[dict],
    property_name: str,
    max_verify: int = 8,
) -> list[dict]:
    """Download candidate images, check real pixel dimensions via OpenCV, and filter via Gemini Vision so only authentic hostel/PG photos survive."""
    if not candidate_photos:
        return []
    settings = get_settings()

    import base64
    import cv2
    import numpy as np

    valid_items: list[tuple[dict, str]] = []
    async with AsyncSession(impersonate='chrome', timeout=8, verify=False) as session:
        async def _probe_img(item: dict):
            url = str(item.get('url') or '').strip()
            if not url.startswith('https://'):
                return None
            try:
                r = await session.get(url, allow_redirects=True)
                ct = (r.headers.get('content-type') or '').lower()
                raw = r.content
                if r.status_code != 200 or ('image/' not in ct and not raw.startswith((b'\xff\xd8', b'\x89PNG', b'RIFF'))):
                    return None
                if len(raw) < 10_000:
                    return None
                arr = np.frombuffer(raw, np.uint8)
                img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                if img is None:
                    return None
                h, w = img.shape[:2]
                if w < 300 or h < 200:
                    return None
                # Resize to <= 512px max edge for fast low-token Gemini Vision inspection
                scale = min(1.0, 512.0 / max(w, h))
                if scale < 1.0:
                    img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
                ok, buf = cv2.imencode('.jpg', img, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
                if not ok:
                    return None
                return item, base64.b64encode(buf.tobytes()).decode('ascii')
            except Exception:
                return None

        probed = await asyncio.gather(*(_probe_img(c) for c in candidate_photos[:max_verify]))
        for res in probed:
            if res:
                valid_items.append(res)

    if not valid_items:
        return []

    if not settings.vision_api_url or not settings.vision_api_key:
        return [item for item, _ in valid_items]

    endpoint = settings.vision_api_url.rstrip('/')
    if not endpoint.endswith('/chat/completions'):
        endpoint += '/chat/completions'

    # Batch verify all valid candidate photos in ONE single low-latency Gemini Vision call
    content_parts: list[dict] = [{
        'type': 'text',
        'text': (
            f"You are SafeStay's photo authenticator for '{property_name}'. "
            "Inspect each numbered image below and decide whether it is a genuine accommodation photo suitable for showing students.\n"
            "KEEP (`keep: true`): real hostel/PG building exteriors, dorm/room interiors, study desks, dining/mess halls, courtyards, corridors, washrooms, or entrance gates OF THE HOSTEL BUILDING.\n"
            "REJECT (`keep: false`): website logos, banners, illustrations, generic stock photos of people at laptops/computers, individual portraits/headshots, QR codes, text flyers, or unrelated campus banners.\n"
            "Return STRICT JSON: {\"results\": [{\"index\": 0, \"keep\": true, \"caption\": \"4-7 word description of what the photo shows\"}]}"
        ),
    }]
    for idx, (item, b64) in enumerate(valid_items):
        content_parts.append({'type': 'text', 'text': f"Image {idx} (source: {item.get('site_name', '')}):"})
        content_parts.append({'type': 'image_url', 'image_url': {'url': f'data:image/jpeg;base64,{b64}'}})

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(18.0, connect=5.0)) as client:
            resp = await client.post(
                endpoint,
                headers={'Authorization': f'Bearer {settings.vision_api_key}', 'Content-Type': 'application/json'},
                json={
                    'model': settings.vision_model,
                    'temperature': 0.0,
                    'response_format': {'type': 'json_object'},
                    'messages': [{'role': 'user', 'content': content_parts}],
                },
            )
            if resp.status_code != 200:
                return [item for item, _ in valid_items]
            raw_content = resp.json()['choices'][0]['message']['content']
        m = re.search(r'\{.*\}', str(raw_content), flags=re.S)
        if not m:
            return [item for item, _ in valid_items]
        parsed = json.loads(m.group(0))
        kept: list[dict] = []
        by_idx = {int(r['index']): r for r in (parsed.get('results') or []) if isinstance(r, dict) and 'index' in r}
        for idx, (item, _) in enumerate(valid_items):
            verdict = by_idx.get(idx)
            if verdict is None:
                kept.append(item)
            elif verdict.get('keep') is True:
                cap = str(verdict.get('caption') or item.get('caption') or 'Verified property photo').strip()[:140]
                kept.append({**item, 'caption': cap})
        return kept
    except Exception:
        return [item for item, _ in valid_items]
