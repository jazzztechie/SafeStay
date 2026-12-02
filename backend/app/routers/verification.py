from fastapi import APIRouter, Depends, HTTPException
from app.db import get_user_db
from app.models import VerificationStart
from supabase import Client

router = APIRouter(prefix='/verification', tags=['verification'])

@router.post('/start', status_code=201)
def start_verification(payload: VerificationStart, db: Client = Depends(get_user_db)):
    # A request is persisted with unresolved checks. No external portal is queried here.
    result = db.table('verification_reports').insert({'property_name': payload.property_name, 'address': payload.address, 'city': payload.city, 'locality': payload.locality, 'owner_name': payload.owner_name, 'source_type': 'user_request', 'summary_status': 'needs_verification'}).execute()
    return result.data[0]

@router.get('/{verification_id}/status')
def verification_status(verification_id: str, db: Client = Depends(get_user_db)):
    result = db.table('verification_checks').select('*').eq('verification_report_id', verification_id).execute()
    return {'checks': result.data}

@router.get('/{verification_id}/report')
def verification_report(verification_id: str, db: Client = Depends(get_user_db)):
    result = db.table('verification_reports').select('*,verification_checks(*),evidence_sources(*)').eq('id', verification_id).single().execute()
    if not result.data:
        raise HTTPException(404, 'Verification request not found')
    return result.data

@router.post('/documents/upload', status_code=501)
def upload_document():
    raise HTTPException(503, 'Private Supabase Storage is not configured. No file was uploaded.')
