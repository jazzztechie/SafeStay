from fastapi import APIRouter, Depends, HTTPException, Query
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
