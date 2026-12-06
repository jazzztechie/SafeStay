from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
import httpx
from app.config import get_settings
from app.db import get_user_db
from supabase import Client

router = APIRouter(prefix='/reddit', tags=['reddit'])

async def search_public_posts(query: str) -> list[dict]:
    """Search Reddit through OAuth; never fall back to fabricated or unauthenticated results."""
    settings = get_settings()
    if not settings.reddit_data_api_approved:
        raise HTTPException(503, 'Reddit Data API collection is disabled until Reddit approves this app for the intended use. Reddit search links remain available.')
    if not settings.reddit_client_id or not settings.reddit_client_secret:
        raise HTTPException(503, 'Authorized Reddit API credentials are not configured. No live results are available.')
    headers = {'User-Agent': settings.reddit_user_agent}
    timeout = httpx.Timeout(15.0, connect=5.0)
    try:
        async with httpx.AsyncClient(timeout=timeout, headers=headers, follow_redirects=False) as client:
            token_response = await client.post(
                'https://www.reddit.com/api/v1/access_token',
                auth=(settings.reddit_client_id, settings.reddit_client_secret),
                data={'grant_type': 'client_credentials'},
            )
            token_response.raise_for_status()
            token = token_response.json().get('access_token')
            if not token:
                raise HTTPException(502, 'Reddit did not return an access token.')
            response = await client.get(
                'https://oauth.reddit.com/search',
                params={'q': query, 'type': 'link', 'sort': 'relevance', 'limit': 8, 'raw_json': 1},
                headers={'Authorization': f'Bearer {token}'},
            )
            response.raise_for_status()
            children = response.json().get('data', {}).get('children', [])
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f'Reddit API returned HTTP {exc.response.status_code}.') from exc
    except httpx.RequestError as exc:
        raise HTTPException(503, 'Reddit API could not be reached.') from exc
    posts = []
    for child in children:
        post = child.get('data', {})
        if not post.get('permalink') or not post.get('title'):
            continue
        created = post.get('created_utc')
        posts.append({
            'id': post.get('id'), 'title': post['title'],
            'excerpt': (post.get('selftext') or '')[:360],
            'subreddit': post.get('subreddit_name_prefixed') or ('r/' + post.get('subreddit', '')),
            'published_at': datetime.fromtimestamp(created, tz=timezone.utc).isoformat() if created else None,
            'original_url': 'https://www.reddit.com' + post['permalink'],
            'source': 'Reddit public API',
        })
    return posts

@router.get('/search')
async def reddit_search(q: str = Query(min_length=2, max_length=240)):
    return {'source': 'Reddit public API', 'retrieved_at': datetime.now(timezone.utc).isoformat(), 'items': await search_public_posts(q)}

@router.get('/property/{property_id}')
async def reddit_for_property(property_id: str, db: Client = Depends(get_user_db)):
    result = db.table('properties').select('name,locality,city,nearby_college').eq('id', property_id).eq('published', True).maybe_single().execute()
    if not result.data:
        raise HTTPException(404, 'Property not found')
    p = result.data
    # A narrow, property-oriented query reduces unrelated matches; results remain third-party posts.
    query = f'"{p["name"]}" OR "{p["locality"]}" {p["city"]} PG hostel'
    return {'property_id': property_id, 'query': query, 'source': 'Reddit public API', 'retrieved_at': datetime.now(timezone.utc).isoformat(), 'items': await search_public_posts(query)}
