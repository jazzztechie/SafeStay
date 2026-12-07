import { useCallback, useEffect, useState } from 'react'
import { properties as previewProperties, type Property } from '../data'
import { isSupabaseConfigured, supabase } from './supabase'

export function useProperties() {
  const [items, setItems] = useState<Property[]>(isSupabaseConfigured ? [] : previewProperties)
  const [loading, setLoading] = useState(isSupabaseConfigured)
  const [error, setError] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const refresh = useCallback(() => setRefreshVersion((version) => version + 1), [])
  useEffect(() => {
    const handleFocus = () => refresh()
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [refresh])
  useEffect(() => {
    if (!supabase) return
    let active = true
    setError('')
    supabase.from('properties').select('id,name,city,locality,nearby_college,monthly_rent,property_type,sharing_type,amenities').eq('published', true).order('created_at', { ascending: false }).then(async ({ data, error: queryError }) => {
      if (!active) return
      if (queryError) setError(queryError.message)
      else {
        const propertyRows = data ?? []
        const photoResult = propertyRows.length
          ? await supabase!.from('property_photos').select('id,property_id,storage_path,caption').in('property_id', propertyRows.map((row) => row.id))
          : { data: [], error: null }
        if (photoResult.error) setError('Could not load published listing photos: ' + photoResult.error.message)
        const photoRows = photoResult.data ?? []
        const signedPhotos = await Promise.all(photoRows.map(async (photo) => {
          const { data: signed, error: signingError } = await supabase!.storage.from('property-photos').createSignedUrl(photo.storage_path, 3600)
          return { id: photo.id, propertyId: photo.property_id, caption: photo.caption || '', image: signed?.signedUrl || '', error: signingError?.message }
        }))
        const signingErrors = signedPhotos.filter((photo) => photo.error)
        if (signingErrors.length) setError('Could not create a display link for a saved listing photo: ' + signingErrors[0].error)
        const photosByProperty = new Map<string, typeof signedPhotos>()
        for (const photo of signedPhotos.filter((item) => item.image)) {
          const group = photosByProperty.get(photo.propertyId) || []
          group.push(photo)
          photosByProperty.set(photo.propertyId, group)
        }
        const mapped = propertyRows.map((row) => {
          const photos = (photosByProperty.get(row.id) || []).map(({ id, caption, image, error }) => ({ id, caption, image, error }))
          return {
        id: row.id, name: row.name, city: row.city, locality: row.locality,
        college: row.nearby_college || 'College details unavailable', rent: row.monthly_rent ?? 0,
        type: ({ girls_pg: 'Girls PG', boys_pg: 'Boys PG', co_living: 'Co-living', hostel: 'Hostel' } as Record<string,string>)[row.property_type] || 'Accommodation',
        sharing: ({ single: 'Single', double: 'Double', triple: 'Triple', other: 'Shared' } as Record<string,string>)[row.sharing_type] || 'Shared',
        image: photos.find((photo) => photo.image)?.image || '', photos, amenities: row.amenities || [], note: 'Listing details provided by the property publisher.'
          }
        })
        if (active) setItems(mapped)
      }
      setLoading(false)
    })
    return () => { active = false }
  }, [refreshVersion])
  return { properties: items, loading, error, isPreview: !isSupabaseConfigured, refresh }
}
