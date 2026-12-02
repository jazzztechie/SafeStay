from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from app.db import get_user_db
from supabase import Client

router = APIRouter(prefix='/chat', tags=['private messaging'])

class RequestInput(BaseModel):
    resident_profile_id: str
    property_id: str

class MessageInput(BaseModel):
    body: str = Field(min_length=1, max_length=4000)

@router.get('/requests')
def list_requests(db: Client = Depends(get_user_db)):
    # RLS limits this query to requests where the caller is a participant.
    return db.table('chat_requests').select('id,requester_id,resident_id,property_id,status,created_at').order('created_at', desc=True).execute().data

@router.post('/requests', status_code=201)
def create_request(payload: RequestInput, db: Client = Depends(get_user_db)):
    created_id = db.rpc('request_resident_chat', {'target_profile': payload.resident_profile_id, 'target_property': payload.property_id}).execute().data
    return {'id': created_id, 'status': 'pending'}

def decide_request(request_id: str, status: str, db: Client):
    if status == 'accepted':
        conversation_id = db.rpc('accept_chat_request', {'request_id': request_id}).execute().data
        return {'request_id': request_id, 'status': 'accepted', 'conversation_id': conversation_id}
    changed = db.rpc('reject_chat_request', {'request_id': request_id}).execute().data
    if not changed:
        raise HTTPException(404, 'Request unavailable or not accessible.')
    return {'request_id': request_id, 'status': 'rejected'}

@router.post('/requests/{request_id}/accept')
def accept_request(request_id: str, db: Client = Depends(get_user_db)):
    return decide_request(request_id, 'accepted', db)

@router.post('/requests/{request_id}/reject')
def reject_request(request_id: str, db: Client = Depends(get_user_db)):
    return decide_request(request_id, 'rejected', db)

@router.get('/conversations')
def list_conversations(db: Client = Depends(get_user_db)):
    return db.table('conversations').select('id,chat_request_id,status,created_at,chat_requests(requester_id,resident_id,property_id)').order('created_at', desc=True).execute().data

@router.get('/conversations/{conversation_id}/messages')
def list_messages(conversation_id: str, db: Client = Depends(get_user_db)):
    return db.table('messages').select('id,conversation_id,sender_id,body,created_at').eq('conversation_id', conversation_id).order('created_at').execute().data

@router.post('/conversations/{conversation_id}/messages', status_code=201)
def send_message(conversation_id: str, payload: MessageInput, db: Client = Depends(get_user_db)):
    return db.table('messages').insert({'conversation_id': conversation_id, 'body': payload.body}).execute().data[0]
