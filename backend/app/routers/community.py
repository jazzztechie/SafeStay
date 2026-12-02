from fastapi import APIRouter, Depends
from app.db import get_user_db
from app.models import QuestionInput
from supabase import Client

router = APIRouter(prefix='/community', tags=['community'])

@router.get('/questions')
def list_questions(property_id: str, db: Client = Depends(get_user_db)):
    return db.table('community_questions').select('id,property_id,body,created_at,community_answers(id,body,created_at,anonymous_profiles(anonymous_id,verification_status))').eq('property_id', property_id).eq('status', 'published').order('created_at', desc=True).execute().data

@router.post('/questions', status_code=201)
def ask_question(payload: QuestionInput, db: Client = Depends(get_user_db)):
    return db.table('community_questions').insert({'property_id': payload.property_id, 'body': payload.body}).execute().data[0]
