from fastapi import HTTPException, Request
from supabase import Client, ClientOptions, create_client
from app.config import get_settings

def get_user_db(request: Request) -> Client:
    """Use the caller JWT with Supabase so PostgreSQL RLS remains authoritative."""
    settings = get_settings()
    auth = request.headers.get('authorization', '')
    token = auth.removeprefix('Bearer ').strip()
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise HTTPException(503, 'Supabase database access is not configured.')
    options = ClientOptions()
    if token:
        # Apply the caller JWT to all Supabase services, including private Storage.
        options.headers["Authorization"] = f"Bearer {token}"
    client = create_client(settings.supabase_url, settings.supabase_anon_key, options=options)
    if token:
        client.postgrest.auth(token)
    return client

def require_service_config() -> None:
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_service_role_key:
        raise HTTPException(503, 'This workflow requires a configured SafeStay backend and authorized reviewer.')
