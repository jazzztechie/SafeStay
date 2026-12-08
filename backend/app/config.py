from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

_ENV_PATH = Path(__file__).resolve().parent.parent / '.env'


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(_ENV_PATH), extra='ignore')
    supabase_url: str = ''
    supabase_anon_key: str = ''
    supabase_service_role_key: str = ''
    frontend_origin: str = 'http://localhost:5173'
    frontend_origin_regex: str = ''
    reddit_client_id: str = ''
    reddit_client_secret: str = ''
    reddit_user_agent: str = 'SafeStay/0.1'
    reddit_data_api_approved: bool = False
    tinyfish_api_key: str = ''
    google_maps_api_key: str = ''
    vision_api_url: str = ''
    vision_api_key: str = ''
    vision_model: str = 'gemini-3.5-flash-lite'
    upload_max_mb: int = 10

@lru_cache
def get_settings() -> Settings:
    return Settings()
