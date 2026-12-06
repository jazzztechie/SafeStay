from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from urllib.parse import urlparse
from uuid import uuid4
import cv2
import numpy as np
from app.db import get_user_db
from supabase import Client

router = APIRouter(prefix='/properties', tags=['properties'])

@router.get('')
@router.get('/search')
def search_properties(q: str = Query(default='', max_length=200), city: str | None = None, limit: int = Query(30, ge=1, le=100), db: Client = Depends(get_user_db)):
    fields = 'id,name,address,city,locality,nearby_college,monthly_rent,property_type,sharing_type,amenities,created_at'
    base = db.table('properties').select(fields).eq('published', True)
    if city:
        base = base.ilike('city', city)
    if not q.strip():
        return base.limit(limit).execute().data
    # Query fields separately to keep user input out of PostgREST's raw OR syntax.
    escaped = q.strip().replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
    pattern = '%' + escaped + '%'
    rows = []
    seen = set()
    for field in ('name', 'city', 'locality', 'nearby_college'):
        query = db.table('properties').select(fields).eq('published', True).ilike(field, pattern)
        if city:
            query = query.ilike('city', city)
        for row in query.limit(limit).execute().data or []:
            if row['id'] not in seen:
                rows.append(row)
                seen.add(row['id'])
                if len(rows) >= limit:
                    return rows
    return rows

@router.get('/{property_id}')
def property_detail(property_id: str, db: Client = Depends(get_user_db)):
    result = db.table('properties').select('*').eq('id', property_id).eq('published', True).maybe_single().execute()
    if not result.data:
        raise HTTPException(404, 'Property not found')
    return result.data


def _current_user(request: Request, db: Client) -> str:
    token = request.headers.get('authorization', '').removeprefix('Bearer ').strip()
    try:
        user = db.auth.get_user(token).user
    except Exception as exc:
        raise HTTPException(401, 'Sign in to submit a claim or property photo.') from exc
    if not user:
        raise HTTPException(401, 'Sign in to submit a claim or property photo.')
    return user.id


@router.get('/{property_id}/photo-upload-status')
def photo_upload_status(property_id: str, request: Request):
    db = get_user_db(request)
    user_id = _current_user(request, db)
    property_row = db.table('properties').select('id').eq('id', property_id).eq('published', True).maybe_single().execute().data
    if not property_row:
        raise HTTPException(404, 'Published property not found.')
    claims = db.table('property_claims').select('id,status,official_website_url').eq('property_id', property_id).eq('claimant_id', user_id).order('created_at', desc=True).limit(1).execute().data or []
    resident = db.table('resident_verifications').select('status').eq('property_id', property_id).eq('user_id', user_id).maybe_single().execute().data
    claim = claims[0] if claims else None
    return {
        'can_upload_owner': bool(claim and claim['status'] == 'verified'),
        'can_upload_resident': bool(resident and resident.get('status') == 'verified'),
        'claim_status': claim.get('status') if claim else None,
        'official_website_url': claim.get('official_website_url') if claim else None,
    }


@router.post('/{property_id}/claim', status_code=201)
async def submit_property_claim(
    property_id: str,
    request: Request,
    official_website_url: str = Form(..., min_length=8, max_length=500),
    claim_note: str = Form(default='', max_length=2000),
    evidence: UploadFile = File(...),
):
    db = get_user_db(request)
    user_id = _current_user(request, db)
    property_row = db.table('properties').select('id').eq('id', property_id).eq('published', True).maybe_single().execute().data
    if not property_row:
        raise HTTPException(404, 'Published property not found.')
    parsed = urlparse(official_website_url)
    if parsed.scheme != 'https' or not parsed.hostname:
        raise HTTPException(422, 'Enter the official website as an HTTPS URL.')
    allowed = {'application/pdf','image/jpeg','image/png','image/webp'}
    if evidence.content_type not in allowed:
        raise HTTPException(415, 'Upload a PDF, JPG, PNG or WebP ownership or authorization document.')
    content = await evidence.read(10 * 1024 * 1024 + 1)
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(413, 'Claim evidence must be 10 MB or smaller.')
    ext = {'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[evidence.content_type]
    path = f'{user_id}/{property_id}/{uuid4()}.{ext}'
    try:
        db.storage.from_('owner-claim-evidence').upload(path, content, file_options={'content-type': evidence.content_type, 'upsert': 'false'})
        row = db.table('property_claims').insert({
            'property_id': property_id,
            'claimant_id': user_id,
            'official_website_url': official_website_url,
            'claim_note': claim_note.strip(),
            'evidence_path': path,
            'status': 'pending',
        }).execute().data[0]
    except Exception as exc:
        try:
            db.storage.from_('owner-claim-evidence').remove([path])
        except Exception:
            pass
        if 'property_claim_one_open_per_listing' in str(exc):
            raise HTTPException(409, 'A pending or verified owner claim already exists for this listing.') from exc
        raise HTTPException(502, 'Could not securely save the owner claim for review.') from exc
    return {'id': row['id'], 'status': row['status'], 'message': 'Claim submitted for staff review.'}


@router.post('/{property_id}/photos', status_code=201)
async def upload_public_property_photo(
    property_id: str,
    request: Request,
    file: UploadFile = File(...),
    photo_source: str = Form(...),
    caption: str = Form(default='', max_length=200),
):
    db = get_user_db(request)
    user_id = _current_user(request, db)
    if photo_source not in ('owner','resident'):
        raise HTTPException(422, 'Photo source must be owner or resident.')
    property_row = db.table('properties').select('id').eq('id', property_id).eq('published', True).maybe_single().execute().data
    if not property_row:
        raise HTTPException(404, 'Published property not found.')
    if photo_source == 'owner':
        permission = db.table('property_claims').select('id').eq('property_id', property_id).eq('claimant_id', user_id).eq('status','verified').maybe_single().execute().data
    else:
        permission = db.table('resident_verifications').select('id').eq('property_id', property_id).eq('user_id', user_id).eq('status','verified').maybe_single().execute().data
    if not permission:
        raise HTTPException(403, 'A verified owner claim or verified resident status for this property is required.')
    formats = {'image/jpeg':('.jpg','.jpg'), 'image/png':('.png','.png'), 'image/webp':('.webp','.webp')}
    if file.content_type not in formats:
        raise HTTPException(415, 'Upload a JPG, PNG or WebP photo.')
    content = await file.read(15 * 1024 * 1024 + 1)
    if len(content) > 15 * 1024 * 1024:
        raise HTTPException(413, 'Photo must be 15 MB or smaller.')
    image = cv2.imdecode(np.frombuffer(content, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise HTTPException(415, 'The uploaded file is not a readable image.')
    ext, encoder_ext = formats[file.content_type]
    ok, encoded = cv2.imencode(encoder_ext, image)
    if not ok:
        raise HTTPException(415, 'The uploaded image could not be prepared.')
    safe_content = encoded.tobytes()
    path = f'{property_id}/{permission["id"]}/{uuid4()}{ext}'
    try:
        db.storage.from_('property-photos').upload(path, safe_content, file_options={'content-type': file.content_type, 'upsert': 'false'})
        row = db.table('property_photos').insert({
            'property_id': property_id,
            'storage_path': path,
            'caption': caption.strip() or None,
            'uploaded_by': user_id,
            'photo_source': photo_source,
            'review_status': 'pending',
        }).execute().data[0]
    except Exception as exc:
        try:
            db.storage.from_('property-photos').remove([path])
        except Exception:
            pass
        raise HTTPException(502, 'Could not submit the photo for moderation.') from exc
    return {'id': row['id'], 'review_status': row['review_status'], 'message': 'Photo submitted. It will appear in its labeled gallery after review.'}
