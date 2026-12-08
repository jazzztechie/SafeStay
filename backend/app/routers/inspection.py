from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import socket
from datetime import datetime, timezone
from typing import Literal
from urllib.parse import urlparse

import cv2
import httpx
import numpy as np
from curl_cffi.requests import AsyncSession
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from supabase import Client, StorageException

from app.config import get_settings
from app.db import get_user_db
from app.routers.sources import _detect_target_institutes, _is_allowed_official_photo

router = APIRouter(prefix='/inspection', tags=['photo inspection'])

MAX_HOSTEL_ANALYZE_PHOTOS = 5
MAX_IMAGE_BYTES = 8 * 1024 * 1024


class HostelAnalyzeInput(BaseModel):
    property_id: str | None = None
    scan_id: str | None = None
    category: Literal[
        'building_overview',
        'walls',
        'ceilings',
        'cracks',
        'dampness',
        'electrical',
        'staircases',
        'emergency_exits',
        'basements',
        'fire_equipment',
    ] = 'building_overview'
    photo_urls: list[str] = Field(default_factory=list, max_length=8)


def _is_public_url(url: str) -> bool:
    """Block private/loopback IPs and non-HTTP(S) schemes before fetching image URLs."""
    try:
        parsed = urlparse(url)
    except Exception:
        return False
    if parsed.scheme not in ('http', 'https') or not parsed.hostname:
        return False
    host = parsed.hostname.strip().lower()
    if host in ('localhost', '127.0.0.1', '::1', '0.0.0.0'):
        return False
    try:
        for info in socket.getaddrinfo(host, None):
            ip_str = info[4][0].split('%')[0]
            ip = ipaddress.ip_address(ip_str)
            if not ip.is_global:
                return False
    except Exception:
        return False
    return True


def _encode_image_bytes(raw_bytes: bytes, max_dim: int = 1024, quality: int = 84) -> str:
    """Decode raw image bytes via OpenCV, resize to max_dim, and return JPEG data URI."""
    arr = np.frombuffer(raw_bytes[:MAX_IMAGE_BYTES], dtype=np.uint8)
    image = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError('Not a readable image.')
    height, width = image.shape[:2]
    if width < 60 or height < 60:
        raise ValueError('Image resolution is too small for inspection.')
    if width > max_dim or height > max_dim:
        scale = min(max_dim / width, max_dim / height)
        image = cv2.resize(image, (int(width * scale), int(height * scale)), interpolation=cv2.INTER_AREA)
    ok, encoded = cv2.imencode('.jpg', image, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise RuntimeError('Could not encode image to JPEG.')
    return 'data:image/jpeg;base64,' + base64.b64encode(encoded.tobytes()).decode('ascii')


async def _call_gemini_vision(
    prompt: str,
    image_items: list[tuple[str, str]],
    schema: dict,
    schema_name: str,
    settings,
    max_tokens: int = 750,
    timeout_sec: float = 120.0,
) -> dict:
    """Send 1..N JPEG data URIs and prompt to the configured Gemini Vision OpenAI-compatible API."""
    endpoint = settings.vision_api_url.rstrip('/')
    if not endpoint.endswith('/chat/completions'):
        endpoint += '/chat/completions'
    content_blocks: list[dict] = [{'type': 'text', 'text': prompt}]
    for label, data_uri in image_items:
        if label:
            content_blocks.append({'type': 'text', 'text': label})
        content_blocks.append({'type': 'image_url', 'image_url': {'url': data_uri}})

    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_sec, connect=12.0), follow_redirects=False) as client:
        result = await client.post(
            endpoint,
            headers={'Authorization': 'Bearer ' + settings.vision_api_key, 'Content-Type': 'application/json'},
            json={
                'model': settings.vision_model,
                'temperature': 0,
                'reasoning_effort': 'low',
                'max_tokens': max_tokens,
                'response_format': {
                    'type': 'json_schema',
                    'json_schema': {
                        'name': schema_name,
                        'strict': True,
                        'schema': schema,
                    },
                },
                'messages': [{'role': 'user', 'content': content_blocks}],
            },
        )
        result.raise_for_status()
        content = result.json()['choices'][0]['message']['content']

    if isinstance(content, list):
        content = ''.join(block.get('text', '') for block in content if isinstance(block, dict))
    raw_content = str(content).strip()
    if raw_content.startswith('```'):
        raw_content = raw_content.strip('`').strip()
        if raw_content.startswith('json'):
            raw_content = raw_content[4:].strip()
    object_start = raw_content.find('{')
    if object_start < 0:
        raise ValueError('Vision provider response did not contain a JSON object.')
    try:
        parsed = json.loads(raw_content[object_start:])
    except json.JSONDecodeError:
        parsed, _ = json.JSONDecoder().raw_decode(raw_content[object_start:])
    if not isinstance(parsed, dict):
        raise ValueError('Vision provider response was not a JSON object.')
    return parsed


def _handle_vision_exception(exc: Exception, stage: str, api_key: str, suffix_note: str = '') -> HTTPException:
    if isinstance(exc, httpx.HTTPStatusError):
        provider_message = ''
        try:
            error_body = exc.response.json()
            error_object = error_body.get('error', {}) if isinstance(error_body, dict) else {}
            if isinstance(error_object, dict):
                provider_message = str(error_object.get('message') or '')
        except (ValueError, json.JSONDecodeError):
            pass
        if api_key:
            provider_message = provider_message.replace(api_key, '[redacted]')
        suffix = f': {provider_message[:220]}' if provider_message else ''
        return HTTPException(502, f'Vision provider returned HTTP {exc.response.status_code}{suffix}.{suffix_note}')
    if isinstance(exc, httpx.TimeoutException):
        return HTTPException(504, f'{stage} timed out. You can retry.{suffix_note}')
    if isinstance(exc, httpx.RequestError):
        return HTTPException(502, f'Could not connect to the vision provider ({type(exc).__name__}).{suffix_note}')
    if isinstance(exc, KeyError):
        return HTTPException(502, f'Vision provider response was missing field {exc.args[0]!r}.{suffix_note}')
    return HTTPException(502, f'{str(exc)[:220]}{suffix_note}')


def _photo_source_label(photo_source: str | None) -> str:
    src = (photo_source or '').strip().lower()
    if src == 'owner':
        return 'Owner supplied photo'
    if src == 'resident':
        return 'Resident submitted photo'
    if src == 'staff':
        return 'SafeStay staff photo'
    return 'Listing upload on SafeStay'


def _collect_hostel_photos(
    db: Client,
    property_id: str | None = None,
    scan_id: str | None = None,
) -> dict:
    """Gather all verified photos for a hostel/PG from SafeStay uploads and scanned web sources."""
    if not property_id and not scan_id:
        raise HTTPException(422, 'Provide property_id or scan_id to look up hostel photos.')

    resolved_property_id = property_id
    resolved_scan_id = scan_id
    property_name = ''
    scan_row = None

    if scan_id:
        scan_row = (
            db.table('property_scans')
            .select('id,property_id,search_name,search_locality,search_city,analysis,status')
            .eq('id', scan_id)
            .maybe_single()
            .execute()
            .data
        )
        if not scan_row:
            raise HTTPException(404, 'Hostel scan record not found.')
        resolved_property_id = resolved_property_id or scan_row.get('property_id')
        property_name = (scan_row.get('search_name') or '').strip()

    if resolved_property_id:
        prop_row = (
            db.table('properties')
            .select('id,name,published,locality,city')
            .eq('id', resolved_property_id)
            .maybe_single()
            .execute()
            .data
        )
        if prop_row:
            property_name = prop_row.get('name') or property_name
        if not scan_row:
            scans = (
                db.table('property_scans')
                .select('id,property_id,search_name,analysis,status,started_at')
                .eq('property_id', resolved_property_id)
                .in_('status', ['completed', 'partial'])
                .order('started_at', desc=True)
                .limit(5)
                .execute()
                .data
                or []
            )
            for s in scans:
                imgs = ((s.get('analysis') or {}).get('hostel_images')) or []
                if imgs:
                    scan_row = s
                    resolved_scan_id = s['id']
                    break
            if not scan_row and scans:
                scan_row = scans[0]
                resolved_scan_id = scans[0]['id']

    photos: list[dict] = []
    seen_urls: set[str] = set()
    uploaded_count = 0
    fetched_count = 0

    # 1. Photos uploaded directly to SafeStay (admin, owner, resident approved)
    if resolved_property_id:
        uploaded_rows = (
            db.table('property_photos')
            .select('id,storage_path,caption,photo_source,review_status,created_at')
            .eq('property_id', resolved_property_id)
            .order('created_at', desc=True)
            .execute()
            .data
            or []
        )
        for row in uploaded_rows:
            review_status = (row.get('review_status') or '').lower()
            if review_status and review_status != 'approved':
                continue
            try:
                signed = db.storage.from_('property-photos').create_signed_url(row['storage_path'], 3600)
                url = signed.get('signedURL') or signed.get('signedUrl') or ''
            except Exception:
                url = ''
            if not url or url in seen_urls:
                continue
            seen_urls.add(url)
            uploaded_count += 1
            photos.append(
                {
                    'id': str(row['id']),
                    'url': url,
                    'caption': (row.get('caption') or '').strip() or _photo_source_label(row.get('photo_source')),
                    'source_group': 'uploaded',
                    'source_label': _photo_source_label(row.get('photo_source')),
                    'site_name': 'SafeStay',
                    'source_url': '',
                }
            )

    # 2. Verified photos discovered online from official/matched pages
    analysis = (scan_row or {}).get('analysis') or {}
    official_name = (analysis.get('official_identity') or {}).get('official_name') or property_name
    target_insts = _detect_target_institutes(official_name)
    raw_images = analysis.get('hostel_images') or []
    for idx, img in enumerate(raw_images):
        if not isinstance(img, dict):
            continue
        url = (img.get('url') or '').strip()
        if not url or url in seen_urls:
            continue
        src_url = (img.get('source_url') or '').strip()
        src_type = (img.get('source_type') or 'official').strip()
        site_name = (img.get('site_name') or 'Official site').strip()
        match_status = (img.get('match_status') or 'unreviewed').strip()
        if not _is_allowed_official_photo(url, src_url or url, src_type, target_insts, official_name, match_status):
            continue
        seen_urls.add(url)
        fetched_count += 1
        photos.append(
            {
                'id': f'online-{idx}',
                'url': url,
                'caption': (img.get('caption') or '').strip() or f'Photo from {site_name}',
                'source_group': 'fetched',
                'source_label': f'Found online · {site_name}',
                'site_name': site_name,
                'source_url': src_url or url,
            }
        )

    return {
        'property_id': resolved_property_id,
        'scan_id': resolved_scan_id,
        'property_name': official_name or property_name or 'Selected hostel / PG',
        'counts': {'uploaded': uploaded_count, 'fetched': fetched_count, 'total': len(photos)},
        'photos': photos,
    }


async def _download_and_encode_photo(photo: dict) -> tuple[dict, str | None]:
    """Safely download one allowlisted SafeStay or public web photo and encode it for Gemini Vision."""
    url = photo.get('url') or ''
    if not _is_public_url(url):
        return photo, None
    parsed = urlparse(url)
    referer = (photo.get('source_url') or '').strip() or f'{parsed.scheme}://{parsed.netloc}/'
    headers = {
        'Referer': referer,
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    }
    try:
        async with AsyncSession(impersonate='chrome120', timeout=14, verify=True, allow_redirects=True, headers=headers) as session:
            resp = await session.get(url)
            if resp.status_code < 400 and resp.content:
                encoded = _encode_image_bytes(resp.content[:MAX_IMAGE_BYTES], max_dim=896, quality=82)
                return photo, encoded
    except Exception:
        pass
    # Fallback for Supabase Storage signed URLs or strict TLS/headers
    try:
        async with httpx.AsyncClient(
            timeout=14.0,
            follow_redirects=False,
            headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', **headers},
        ) as client:
            resp = await client.get(url)
            if resp.status_code < 400 and resp.content:
                encoded = _encode_image_bytes(resp.content[:MAX_IMAGE_BYTES], max_dim=896, quality=82)
                return photo, encoded
    except Exception:
        return photo, None
    return photo, None


@router.get('/hostel-photos')
def get_hostel_photos(
    request: Request,
    property_id: str | None = None,
    scan_id: str | None = None,
    db: Client = Depends(get_user_db),
):
    """Return uploaded (owner/resident/staff) and web-discovered photos for a hostel or PG."""
    return _collect_hostel_photos(db, property_id=property_id, scan_id=scan_id)


@router.post('/hostel-analyze')
async def analyze_hostel_photos(payload: HostelAnalyzeInput, db: Client = Depends(get_user_db)):
    """Analyze selected or all uploaded + online photos of a hostel using Gemini Vision."""
    settings = get_settings()
    if not settings.vision_api_url or not settings.vision_api_key:
        raise HTTPException(503, 'Vision analysis is not configured on the backend.')

    bundle = _collect_hostel_photos(db, property_id=payload.property_id, scan_id=payload.scan_id)
    available = bundle['photos']
    if not available:
        raise HTTPException(404, 'No verified uploaded or online photos are available for this hostel yet.')

    if payload.photo_urls:
        wanted = set(payload.photo_urls)
        targets = [p for p in available if p['url'] in wanted][:MAX_HOSTEL_ANALYZE_PHOTOS]
        if not targets:
            raise HTTPException(400, 'Selected photo URLs do not belong to this hostel dossier.')
    else:
        # Balance uploaded photos and fetched official photos when analyzing everything together
        uploaded = [p for p in available if p['source_group'] == 'uploaded']
        fetched = [p for p in available if p['source_group'] == 'fetched']
        targets = (uploaded[:3] + fetched[:3])[:MAX_HOSTEL_ANALYZE_PHOTOS]
        if len(targets) < MAX_HOSTEL_ANALYZE_PHOTOS:
            remaining = [p for p in available if p not in targets]
            targets.extend(remaining[: MAX_HOSTEL_ANALYZE_PHOTOS - len(targets)])

    encoded_results = await asyncio.gather(*[_download_and_encode_photo(p) for p in targets])
    ready: list[tuple[dict, str]] = [(p, uri) for p, uri in encoded_results if uri]
    skipped = len(targets) - len(ready)
    if not ready:
        raise HTTPException(
            502,
            'Could not download or decode the selected hostel images right now (the remote host may block direct image fetches).',
        )

    focus_label = payload.category.replace('_', ' ')
    prompt = (
        f'You are SafeStay’s visual inspection assistant reviewing {len(ready)} photograph(s) of '
        f'"{bundle["property_name"]}". Inspection focus: {focus_label}.\n\n'
        'RULES:\n'
        '- Describe ONLY directly visible physical features (building facade, storeys/flooring visible, plaster/paint/cracks, '
        'dampness or seepage marks, room layout/ventilation/windows, corridor lighting, visible wiring/panels, fire extinguishers/exits).\n'
        '- NEVER certify structural safety, legal compliance, or declare the building safe or unsafe.\n'
        '- Do NOT invent hidden structural conditions or metrics not visible in the photos. Be clear about what the photos leave unseen.\n'
        '- Return strict JSON matching the schema.'
    )

    image_items = [
        (f'Photo {idx} ({photo["source_label"]}): {photo["caption"]}', data_uri)
        for idx, (photo, data_uri) in enumerate(ready, start=1)
    ]
    schema = {
        'type': 'object',
        'properties': {
            'observation': {'type': 'string'},
            'building_and_infra': {'type': 'string'},
            'explanation': {'type': 'string'},
            'inspection_checklist': {'type': 'array', 'items': {'type': 'string'}},
            'next_step': {'type': 'string'},
        },
        'required': ['observation', 'building_and_infra', 'explanation', 'inspection_checklist', 'next_step'],
        'additionalProperties': False,
    }

    try:
        parsed = await _call_gemini_vision(
            prompt=prompt,
            image_items=image_items,
            schema=schema,
            schema_name='hostel_photo_inspection',
            settings=settings,
            max_tokens=900,
        )
        checklist = [
            str(item).strip()[:240]
            for item in (parsed.get('inspection_checklist') or [])
            if str(item).strip()
        ][:6]
        return {
            'property_name': bundle['property_name'],
            'category': payload.category,
            'observation': str(parsed.get('observation') or '').strip()[:1500],
            'building_and_infra': str(parsed.get('building_and_infra') or '').strip()[:2500],
            'explanation': str(parsed.get('explanation') or '').strip()[:2000],
            'inspection_checklist': checklist,
            'next_step': str(parsed.get('next_step') or '').strip()[:1500],
            'photos_analyzed': [
                {
                    'id': p['id'],
                    'url': p['url'],
                    'preview_data_uri': uri,
                    'caption': p['caption'],
                    'source_label': p['source_label'],
                    'source_group': p['source_group'],
                }
                for p, uri in ready
            ],
            'skipped_photos': skipped,
            'confidence': None,
            'model_id': settings.vision_model,
            'model_status': 'complete',
            'analyzed_at': datetime.now(timezone.utc).isoformat(),
            'limitations': 'Preliminary AI visual summary from available photographs. It cannot detect hidden structural defects or replace an in-person inspection.',
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise _handle_vision_exception(exc, 'Hostel photo inspection', settings.vision_api_key) from exc


@router.get('/{inspection_id}/results')
def inspection_results(inspection_id: str, db: Client = Depends(get_user_db)):
    result = (
        db.table('photo_inspections')
        .select('id,property_id,category,observation,explanation,confidence,next_step,model_id,model_status,created_at')
        .eq('id', inspection_id)
        .maybe_single()
        .execute()
    )
    if not result.data:
        raise HTTPException(404, 'Inspection not found or not accessible.')
    return result.data


@router.post('/{inspection_id}/analyze')
async def analyze_inspection(inspection_id: str, db: Client = Depends(get_user_db)):
    settings = get_settings()
    if not settings.vision_api_url or not settings.vision_api_key:
        raise HTTPException(503, 'Vision analysis is not configured. The private image remains stored without an AI result.')
    item = db.table('photo_inspections').select('id,storage_path,category').eq('id', inspection_id).maybe_single().execute().data
    if not item:
        raise HTTPException(404, 'Inspection not found or not accessible.')
    stage = 'Supabase Storage photo download'
    try:
        try:
            signed = db.storage.from_('inspection-photos').create_signed_url(item['storage_path'], 120)
        except (StorageException, httpx.RequestError) as exc:
            detail = (
                f"{getattr(exc, 'status', 'Storage')} {getattr(exc, 'code', 'error')}: {getattr(exc, 'message', str(exc))}"
                if isinstance(exc, StorageException)
                else f'Storage network error ({type(exc).__name__})'
            )
            raise HTTPException(502, f'Supabase Storage signing failed: {detail[:300]}') from exc
        signed_url = signed.get('signedURL') or signed.get('signedUrl')
        if not signed_url:
            raise HTTPException(503, 'Could not securely read the uploaded photo.')
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0), follow_redirects=False) as client:
            photo_response = await client.get(signed_url)
            photo_response.raise_for_status()
            try:
                image_data = _encode_image_bytes(photo_response.content, max_dim=1280, quality=88)
            except ValueError as exc:
                raise HTTPException(415, 'The uploaded file is not a readable image.') from exc
            except RuntimeError as exc:
                raise HTTPException(500, 'Could not prepare the image for analysis.') from exc

        stage = 'Gemini vision request'
        prompt = (
            'Describe only directly visible features in this accommodation photograph. Do not determine or certify structural safety, '
            'legality, or whether a building is safe/unsafe. Do not infer hidden damage. If a feature is unclear, say so. Return strict JSON '
            'with exactly these fields: observation (short neutral sentence), explanation (what is visibly present and image limitations), '
            f'next_step (a cautious practical follow-up). Do not include a confidence score. Inspection category: {item["category"]}.'
        )
        schema = {
            'type': 'object',
            'properties': {
                'observation': {'type': 'string'},
                'explanation': {'type': 'string'},
                'next_step': {'type': 'string'},
            },
            'required': ['observation', 'explanation', 'next_step'],
            'additionalProperties': False,
        }
        observation = await _call_gemini_vision(
            prompt=prompt,
            image_items=[('', image_data)],
            schema=schema,
            schema_name='inspection_observation',
            settings=settings,
            max_tokens=500,
            timeout_sec=180.0,
        )
        fields = {key: str(observation.get(key, '')).strip()[:2000] for key in ('observation', 'explanation', 'next_step')}
        if not all(fields.values()):
            raise ValueError('Vision provider returned incomplete observations.')
        saved = db.table('photo_inspections').update(
            {**fields, 'confidence': None, 'model_id': settings.vision_model, 'model_status': 'complete'}
        ).eq('id', inspection_id).execute()
        if not saved.data:
            raise HTTPException(403, 'Inspection result could not be saved to this account.')
        return {
            'id': inspection_id,
            **fields,
            'confidence': None,
            'model_id': settings.vision_model,
            'model_status': 'complete',
            'analyzed_at': datetime.now(timezone.utc).isoformat(),
            'limitations': 'This is a preliminary visual observation. It is not a structural safety assessment.',
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise _handle_vision_exception(
            exc, stage, settings.vision_api_key, ' The photo remains stored privately.'
        ) from exc
