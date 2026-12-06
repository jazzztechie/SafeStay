import base64
import json
import re
from datetime import datetime, timezone
import cv2
import numpy as np
import httpx
from fastapi import APIRouter, Depends, HTTPException
from app.config import get_settings
from app.db import get_user_db
from supabase import Client, StorageException

router = APIRouter(prefix='/inspection', tags=['photo inspection'])

@router.get('/{inspection_id}/results')
def inspection_results(inspection_id: str, db: Client = Depends(get_user_db)):
    result = db.table('photo_inspections').select('id,property_id,category,observation,explanation,confidence,next_step,model_id,model_status,created_at').eq('id', inspection_id).maybe_single().execute()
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
            if isinstance(exc, StorageException):
                detail = f"{getattr(exc, 'status', 'Storage')} {getattr(exc, 'code', 'error')}: {getattr(exc, 'message', str(exc))}"
            else:
                detail = f"Storage network error ({type(exc).__name__})"
            raise HTTPException(502, f'Supabase Storage signing failed: {detail[:300]}') from exc
        signed_url = signed.get('signedURL') or signed.get('signedUrl')
        if not signed_url:
            raise HTTPException(503, 'Could not securely read the uploaded photo.')
        async with httpx.AsyncClient(timeout=httpx.Timeout(180.0, connect=15.0), follow_redirects=False) as client:
            photo_response = await client.get(signed_url, timeout=httpx.Timeout(30.0, connect=10.0))
            photo_response.raise_for_status()
            raw = np.frombuffer(photo_response.content, dtype=np.uint8)
            image = cv2.imdecode(raw, cv2.IMREAD_COLOR)
            if image is None:
                raise HTTPException(415, 'The uploaded file is not a readable image.')
            height, width = image.shape[:2]
            if width > 1280 or height > 1280:
                scale = min(1280 / width, 1280 / height)
                image = cv2.resize(image, (int(width * scale), int(height * scale)), interpolation=cv2.INTER_AREA)
            ok, encoded = cv2.imencode('.jpg', image, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
            if not ok:
                raise HTTPException(500, 'Could not prepare the image for analysis.')
            image_data = 'data:image/jpeg;base64,' + base64.b64encode(encoded.tobytes()).decode('ascii')
            endpoint = settings.vision_api_url.rstrip('/')
            if not endpoint.endswith('/chat/completions'):
                endpoint += '/chat/completions'
            stage = 'Gemini vision request'
            prompt = (
                'Describe only directly visible features in this accommodation photograph. Do not determine or certify structural safety, '
                'legality, or whether a building is safe/unsafe. Do not infer hidden damage. If a feature is unclear, say so. Return strict JSON '
                'with exactly these fields: observation (short neutral sentence), explanation (what is visibly present and image limitations), '
                'next_step (a cautious practical follow-up). Do not include a confidence score.'
            )
            result = await client.post(endpoint, headers={'Authorization': 'Bearer ' + settings.vision_api_key, 'Content-Type': 'application/json'}, json={
                'model': settings.vision_model,
                'temperature': 0,
                'reasoning_effort': 'low',
                'response_format': {
                    'type': 'json_schema',
                    'json_schema': {
                        'name': 'inspection_observation',
                        'strict': True,
                        'schema': {
                            'type': 'object',
                            'properties': {
                                'observation': {'type': 'string'},
                                'explanation': {'type': 'string'},
                                'next_step': {'type': 'string'},
                            },
                            'required': ['observation', 'explanation', 'next_step'],
                            'additionalProperties': False,
                        },
                    },
                },
                'messages': [{'role':'user','content':[{'type':'text','text':prompt+' Inspection category: '+item['category']+'.'},{'type':'image_url','image_url':{'url':image_data}}]}],
            })
            result.raise_for_status()
            content = result.json()['choices'][0]['message']['content']
        if isinstance(content, list):
            content = ''.join(block.get('text','') for block in content if isinstance(block,dict))
        raw_content = str(content).strip()
        if raw_content.startswith(chr(96) * 3):
            raw_content = raw_content.strip(chr(96)).strip()
        object_start = raw_content.find('{')
        if object_start < 0:
            raise ValueError('Vision provider response did not contain a JSON object.')
        try:
            observation = json.loads(raw_content[object_start:])
        except json.JSONDecodeError:
            observation, _ = json.JSONDecoder().raw_decode(raw_content[object_start:])
        if not isinstance(observation, dict):
            raise ValueError('Vision provider response was not a JSON object.')
        fields = {key: str(observation.get(key, '')).strip()[:2000] for key in ('observation','explanation','next_step')}
        if not all(fields.values()):
            raise ValueError('Vision provider returned incomplete observations.')
        # Deliberately leave confidence NULL: visual language-model confidence is not calibrated.
        saved = db.table('photo_inspections').update({**fields,'confidence':None,'model_id':settings.vision_model,'model_status':'complete'}).eq('id',inspection_id).execute()
        if not saved.data:
            raise HTTPException(403, 'Inspection result could not be saved to this account.')
        return {'id':inspection_id,**fields,'confidence':None,'model_id':settings.vision_model,'model_status':'complete','analyzed_at':datetime.now(timezone.utc).isoformat(),'limitations':'This is a preliminary visual observation. It is not a structural safety assessment.'}
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        provider_message = ''
        try:
            error_body = exc.response.json()
            error_object = error_body.get('error', {}) if isinstance(error_body, dict) else {}
            if isinstance(error_object, dict):
                provider_message = str(error_object.get('message') or '')
        except (ValueError, json.JSONDecodeError):
            pass
        if settings.vision_api_key:
            provider_message = provider_message.replace(settings.vision_api_key, '[redacted]')
        suffix = f': {provider_message[:240]}' if provider_message else ''
        raise HTTPException(502, f'Vision provider returned HTTP {exc.response.status_code}{suffix}. The photo remains stored privately.') from exc
    except httpx.TimeoutException as exc:
        raise HTTPException(504, f'{stage} timed out. The photo remains stored privately; you can retry.') from exc
    except httpx.RequestError as exc:
        raise HTTPException(502, f'Could not connect to the vision provider ({type(exc).__name__}). The photo remains stored privately.') from exc
    except KeyError as exc:
        raise HTTPException(502, f'Vision provider response was missing expected field {exc.args[0]!r}. The photo remains stored privately.') from exc
    except (ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(502, f'{str(exc)[:240]} The photo remains stored privately.') from exc
