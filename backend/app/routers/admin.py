from datetime import datetime, timezone
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from uuid import uuid4
from pydantic import BaseModel, Field
from app.db import get_user_db
from app.models import VerificationCheckInput
from supabase import Client, StorageException
from postgrest.exceptions import APIError

router = APIRouter(prefix='/admin', tags=['administration'])

def staff(request: Request, *, admin_only: bool = False) -> tuple[Client, str, str]:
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
    if role not in (['admin'] if admin_only else ['admin','moderator']):
        raise HTTPException(403, 'Staff authorization required')
    return db, auth_user.id, role

def audit(db: Client, actor: str, role: str, action: str, target_type: str, target_id: str | None, details: dict | None = None):
    if role == 'admin':
        db.table('admin_audit_logs').insert({'actor_id': actor, 'action': action, 'target_type': target_type, 'target_id': target_id, 'details': details or {}}).execute()

class PropertyInput(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    address: str = Field(min_length=5, max_length=500)
    city: str = Field(min_length=2, max_length=100)
    locality: str = Field(min_length=2, max_length=100)
    nearby_college: str | None = None
    monthly_rent: int | None = Field(default=None, ge=0)
    property_type: str | None = None
    sharing_type: str | None = None
    amenities: list[str] = Field(default_factory=list)
    published: bool = False

class ReviewDecision(BaseModel):
    status: str
    reviewer_note: str | None = Field(default=None, max_length=2000)

class ModerationDecision(BaseModel):
    status: str

@router.get('/properties')
def list_properties(request: Request):
    db, _, _ = staff(request)
    return db.table('properties').select('*').order('created_at', desc=True).execute().data

@router.get('/properties/{property_id}/photos')
def list_property_photos(property_id: str, request: Request):
    db, _, _ = staff(request, admin_only=True)
    property_row = db.table('properties').select('id,published').eq('id', property_id).maybe_single().execute().data
    if not property_row:
        raise HTTPException(404, 'Property not found.')
    rows = db.table('property_photos').select('id,caption,storage_path,created_at').eq('property_id', property_id).order('created_at', desc=True).execute().data or []
    photos = []
    missing_objects = 0
    for row in rows:
        try:
            signed = db.storage.from_('property-photos').create_signed_url(row['storage_path'], 3600)
        except StorageException as exc:
            status = getattr(exc, 'status', 'Storage')
            code = getattr(exc, 'code', 'sign_error')
            detail = getattr(exc, 'message', str(exc))
            if str(status) == '404' or str(code).lower() in ('not_found', 'object_not_found'):
                missing_objects += 1
                continue
            raise HTTPException(502, f'Could not create a display link for listing photo ({status} {code}): {str(detail)[:220]}') from exc
        url = signed.get('signedURL') or signed.get('signedUrl')
        if url:
            photos.append({'id': row['id'], 'caption': row.get('caption') or '', 'image': url})
        else:
            missing_objects += 1
    warning = f'{missing_objects} saved photo record(s) point to files missing from Supabase Storage. Re-add those photos in Admin -> Properties -> Add photo.' if missing_objects else None
    return {'property_id': property_id, 'published': property_row['published'], 'photos': photos, 'warning': warning}

@router.patch('/properties/{property_id}')
def update_property(property_id: str, payload: PropertyInput, request: Request):
    db, actor, role = staff(request, admin_only=True)
    row = db.table('properties').update(payload.model_dump()).eq('id', property_id).execute().data
    if not row:
        raise HTTPException(404, 'Property not found')
    audit(db, actor, role, 'property.updated', 'property', property_id)
    return row[0]

@router.post('/properties/{property_id}/photos', status_code=201)
async def upload_property_photo(property_id: str, request: Request, file: UploadFile = File(...), caption: str = Form(default='')):
    db, actor, role = staff(request, admin_only=True)
    allowed = {'image/jpeg','image/png','image/webp'}
    if file.content_type not in allowed:
        raise HTTPException(415, 'Use a JPG, PNG or WebP property photo.')
    content = await file.read(15 * 1024 * 1024 + 1)
    if len(content) > 15 * 1024 * 1024:
        raise HTTPException(413, 'Photo is larger than 15 MB.')
    property_row = db.table('properties').select('id,published').eq('id',property_id).maybe_single().execute().data
    if not property_row:
        raise HTTPException(404, 'Property not found')
    extension={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[file.content_type]
    path=f'{property_id}/{uuid4()}.{extension}'
    try:
        uploaded=db.storage.from_('property-photos').upload(path,content,file_options={'content-type':file.content_type,'upsert':'false'})
        storage_path=uploaded.path
    except StorageException as exc:
        status=getattr(exc,'status','Storage')
        code=getattr(exc,'code','upload_error')
        detail=getattr(exc,'message',str(exc))
        raise HTTPException(502, f'Supabase Storage could not upload the photo ({status} {code}): {str(detail)[:240]}') from exc
    except APIError as exc:
        detail=f"{exc.code or 'storage_error'}: {exc.message}"
        raise HTTPException(502, f'Supabase rejected the property photo upload: {detail[:240]}') from exc
    except Exception as exc:
        raise HTTPException(502, f'Property photo upload failed before it could be recorded ({type(exc).__name__}).') from exc
    try:
        result=db.table('property_photos').insert({'property_id':property_id,'storage_path':storage_path,'caption':caption[:200] or None,'uploaded_by':actor}).select('id,property_id,storage_path,caption,uploaded_by,created_at').single().execute()
        row=result.data
        if not row:
            raise RuntimeError('Supabase returned no saved photo record.')
    except Exception as exc:
        try:
            db.storage.from_('property-photos').remove([storage_path])
        except Exception:
            pass
        if isinstance(exc, APIError):
            detail=f"{exc.code or 'database_error'}: {exc.message}"
            raise HTTPException(502, f'The photo uploaded, but Supabase could not save its listing record: {detail[:260]}') from exc
        raise HTTPException(502, f'The photo uploaded, but its listing record could not be saved ({type(exc).__name__}); the uploaded file was cleaned up.') from exc
    if property_row.get('published'):
        try:
            signed = db.storage.from_('property-photos').create_signed_url(storage_path, 60)
            if not (signed.get('signedURL') or signed.get('signedUrl')):
                raise HTTPException(502, 'Supabase accepted the upload but did not return a readable photo link. The photo was not confirmed as ready.')
        except StorageException as exc:
            status = getattr(exc, 'status', 'Storage')
            code = getattr(exc, 'code', 'sign_error')
            detail = getattr(exc, 'message', str(exc))
            raise HTTPException(502, f'Supabase accepted the upload but could not verify the stored photo ({status} {code}): {str(detail)[:220]}. Please retry the upload.') from exc
    audit(db,actor,role,'property.photo_added','property',property_id,{'photo_id':row['id']})
    return row

@router.get('/property-claims')
def list_property_claims(request: Request):
    db, _, _ = staff(request)
    rows = db.table('property_claims').select('id,property_id,claimant_id,official_website_url,claim_note,evidence_path,status,created_at').eq('status','pending').order('created_at').execute().data or []
    output=[]
    for row in rows:
        signed=db.storage.from_('owner-claim-evidence').create_signed_url(row['evidence_path'],300)
        evidence_url=signed.get('signedURL') or signed.get('signedUrl')
        property_row=db.table('properties').select('name,address,city,locality').eq('id',row['property_id']).maybe_single().execute().data or {}
        output.append({**row,'property':property_row,'evidence_url':evidence_url})
    return output

@router.patch('/property-claims/{claim_id}')
def review_property_claim(claim_id: str, payload: ReviewDecision, request: Request):
    if payload.status not in ('verified','rejected'):
        raise HTTPException(422,'Owner claim status must be verified or rejected.')
    db, actor, role = staff(request)
    row=db.table('property_claims').update({'status':payload.status,'reviewed_by':actor,'reviewed_at':datetime.now(timezone.utc).isoformat(),'updated_at':datetime.now(timezone.utc).isoformat()}).eq('id',claim_id).eq('status','pending').execute().data
    if not row:
        raise HTTPException(404,'Pending owner claim not found.')
    audit(db,actor,role,'property_claim.'+payload.status,'property_claim',claim_id,{'reviewer_note':payload.reviewer_note})
    return {'id':claim_id,'status':payload.status}

@router.get('/property-photos')
def list_pending_property_photos(request: Request):
    db, _, _ = staff(request)
    rows=db.table('property_photos').select('id,property_id,storage_path,caption,photo_source,review_status,created_at').eq('review_status','pending').order('created_at').execute().data or []
    output=[]
    for row in rows:
        signed=db.storage.from_('property-photos').create_signed_url(row['storage_path'],300)
        photo_url=signed.get('signedURL') or signed.get('signedUrl')
        property_row=db.table('properties').select('name,city,locality').eq('id',row['property_id']).maybe_single().execute().data or {}
        output.append({**row,'property':property_row,'photo_url':photo_url})
    return output

@router.patch('/property-photos/{photo_id}')
def review_property_photo(photo_id: str, payload: ReviewDecision, request: Request):
    if payload.status not in ('approved','rejected'):
        raise HTTPException(422,'Photo review status must be approved or rejected.')
    db, actor, role = staff(request)
    row=db.table('property_photos').update({'review_status':payload.status}).eq('id',photo_id).eq('review_status','pending').execute().data
    if not row:
        raise HTTPException(404,'Pending property photo not found.')
    audit(db,actor,role,'property_photo.'+payload.status,'property_photo',photo_id,{'photo_source':row[0].get('photo_source')})
    return {'id':photo_id,'review_status':payload.status}

@router.get('/verifications')
def list_verifications(request: Request):
    db, _, _ = staff(request)
    return db.table('verification_reports').select('id,property_id,property_name,address,city,locality,summary_status,source_type,created_at,verification_checks(*)').order('created_at', desc=True).execute().data

@router.post('/verifications/{report_id}/checks', status_code=201)
def add_verification_check(report_id: str, payload: VerificationCheckInput, request: Request):
    db, actor, role = staff(request, admin_only=True)
    report = db.table('verification_reports').select('id,property_id').eq('id', report_id).maybe_single().execute().data
    if not report:
        raise HTTPException(404, 'Verification request not found')
    check = db.table('verification_checks').insert({**payload.model_dump(mode='json'), 'property_id': report.get('property_id'), 'verification_report_id': report_id, 'source_type': 'admin_verified', 'reviewer_id': actor, 'retrieved_at': datetime.now(timezone.utc).isoformat()}).execute().data[0]
    source = str(payload.source_url) if payload.source_url else None
    if source or payload.document_id:
        db.table('evidence_sources').insert({'verification_check_id': check['id'], 'source_url': source, 'document_id': payload.document_id, 'title': payload.category}).execute()
    audit(db, actor, role, 'verification.check_added', 'verification_report', report_id, {'category': payload.category, 'status': payload.status.value})
    return check

@router.get('/residents')
def resident_queue(request: Request):
    db, _, _ = staff(request, admin_only=True)
    # The view omits user IDs and all document paths until a reviewer claims a specific case.
    return db.table('resident_review_queue').select('id,property_id,status,created_at,assigned_to').order('created_at').execute().data

@router.post('/residents/{verification_id}/claim')
def claim_resident(verification_id: str, request: Request):
    db, actor, role = staff(request, admin_only=True)
    result = db.rpc('claim_resident_verification', {'request_id': verification_id}).execute().data
    if not result:
        raise HTTPException(409, 'This verification is assigned to another reviewer or is unavailable.')
    row = db.table('resident_verifications').select('id,property_id,status,private_storage_path,created_at').eq('id', verification_id).single().execute().data
    signed_url = None
    if row.get('private_storage_path'):
        signed = db.storage.from_('resident-verification').create_signed_url(row['private_storage_path'], 180)
        signed_url = signed.get('signedURL') or signed.get('signedUrl')
    audit(db, actor, role, 'resident_verification.claimed', 'resident_verification', verification_id)
    return {'id': row['id'], 'property_id': row['property_id'], 'status': row['status'], 'created_at': row['created_at'], 'document_url': signed_url}

@router.patch('/residents/{verification_id}')
def decide_resident(verification_id: str, payload: ReviewDecision, request: Request):
    if payload.status not in ('verified','rejected'):
        raise HTTPException(422, 'Status must be verified or rejected')
    db, actor, role = staff(request, admin_only=True)
    row = db.table('resident_verifications').update({'status': payload.status, 'reviewed_by': actor, 'reviewed_at': datetime.now(timezone.utc).isoformat(), 'private_notes': payload.reviewer_note}).eq('id', verification_id).eq('assigned_to', actor).execute().data
    if not row:
        raise HTTPException(404, 'Verification not assigned to this reviewer')
    audit(db, actor, role, 'resident_verification.'+payload.status, 'resident_verification', verification_id)
    return {'id': verification_id, 'status': payload.status, 'reviewed_at': row[0]['reviewed_at']}

@router.get('/moderation')
def moderation_queue(request: Request):
    db, _, _ = staff(request)
    return db.table('moderation_reports').select('id,target_type,target_id,reason,status,created_at').in_('status',['open','reviewing']).order('created_at').execute().data

@router.patch('/moderation/{report_id}')
def moderate_report(report_id: str, payload: ModerationDecision, request: Request):
    if payload.status not in ('reviewing','resolved','dismissed'):
        raise HTTPException(422, 'Unsupported moderation status')
    db, actor, role = staff(request)
    row = db.table('moderation_reports').update({'status':payload.status,'reviewed_by':actor}).eq('id',report_id).execute().data
    if not row:
        raise HTTPException(404, 'Moderation report not found')
    audit(db, actor, role, 'moderation.report_'+payload.status, 'moderation_report', report_id)
    return row[0]
