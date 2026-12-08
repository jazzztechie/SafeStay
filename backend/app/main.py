from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from app.config import get_settings
from app.routers import properties, verification, community, reddit, inspection, reports, chat, admin, sources

settings = get_settings()
app = FastAPI(title='SafeStay API', version='0.1.0', description='Evidence-first student accommodation discovery API')
configured_origins = [
    origin.strip().rstrip('/')
    for origin in (settings.frontend_origin or '').split(',')
    if origin.strip()
]
cors_origins = list(dict.fromkeys([
    *configured_origins,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
]))
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_origin_regex=(settings.frontend_origin_regex or None),
    allow_credentials=True,
    allow_methods=['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allow_headers=['Authorization', 'Content-Type'],
)
for router in (properties.router, verification.router, community.router, reddit.router, inspection.router, reports.router, chat.router, admin.router, sources.router):
    app.include_router(router, prefix='/api')

@app.get('/')
def root():
    return {'service': 'safestay-api', 'status': 'ok', 'health': '/health'}

@app.get('/health')
def health():
    return {'status': 'ok', 'mode': 'configured' if settings.supabase_url else 'integration_setup_required'}

@app.get('/api/auth/profile')
def profile(request: Request):
    from app.db import get_user_db
    db = get_user_db(request)
    token = request.headers.get('authorization', '').removeprefix('Bearer ').strip()
    try:
        auth_user = db.auth.get_user(token).user
    except Exception as exc:
        raise HTTPException(401, 'Invalid or expired session') from exc
    if not auth_user:
        raise HTTPException(401, 'Invalid or expired session')
    result = db.table('users').select('id,role,display_name,created_at').eq('id', auth_user.id).single().execute()
    return {'user': result.data, 'email': auth_user.email}
