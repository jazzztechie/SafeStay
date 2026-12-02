import { useEffect, useState } from 'react'
import { properties as previewProperties, type Property } from '../data'
import { isSupabaseConfigured, supabase } from './supabase'

export function useProperties() {
  const [items, setItems] = useState<Property[]>(isSupabaseConfigured ? [] : previewProperties)
  const [loading, setLoading] = useState(isSupabaseConfigured)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!supabase) return
    let active = true
    supabase.from('properties').select('id,name,city,locality,nearby_college,monthly_rent,property_type,sharing_type,amenities,property_photos(storage_path)').eq('published', true).order('created_at', { ascending: false }).then(async ({ data, error: queryError }) => {
      if (!active) return
      if (queryError) setError(queryError.message)
      else {
        const mapped = await Promise.all((data ?? []).map(async (row) => {
          const photoPath = row.property_photos?.[0]?.storage_path
          let image = ''
          if (photoPath) {
            const { data: signed } = await supabase!.storage.from('property-photos').createSignedUrl(photoPath, 3600)
            image = signed?.signedUrl || ''
          }
          return {
        id: row.id, name: row.name, city: row.city, locality: row.locality,
        college: row.nearby_college || 'College details unavailable', rent: row.monthly_rent ?? 0,
        type: ({ girls_pg: 'Girls PG', boys_pg: 'Boys PG', co_living: 'Co-living', hostel: 'Hostel' } as Record<string,string>)[row.property_type] || 'Accommodation',
        sharing: ({ single: 'Single', double: 'Double', triple: 'Triple', other: 'Shared' } as Record<string,string>)[row.sharing_type] || 'Shared',
        image, amenities: row.amenities || [], note: 'Listing details provided by the property publisher.'
          }
        }))
        if (active) setItems(mapped)
      }
      setLoading(false)
    })
    return () => { active = false }
  }, [])
  return { properties: items, loading, error, isPreview: !isSupabaseConfigured }
}
