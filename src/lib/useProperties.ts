import { useEffect, useState } from 'react'
import { properties as previewProperties, type Property } from '../data'
import { isSupabaseConfigured, supabase } from './supabase'

const BLOCKED_COVER_SUBSTRINGS = [
  'reddit.com', 'redd.it', 'redditmedia.com', 'imgur.com',
  'collegedunia.', 'shiksha.', 'zollege.', 'collegebatch.', 'careers360.',
  'getmyuni.', 'collegepravesh.', 'sarvgyan.', 'jagranjosh.', 'vidyavision.',
  'universitykart.', 'admissionindia.', 'justdial.', 'sulekha.', 'magicbricks.',
  '99acres.', 'housing.com', 'nobroker.', 'amity', 'nitgoa', 'ico-skip',
  'screenreader', 'team.jpeg', 'bg50',
]

function isAllowedCoverUrl(img: { url?: string; source_type?: string }): boolean {
  const url = (img.url || '').trim()
  if (!url.startsWith('https://')) return false
  const srcType = (img.source_type || '').toLowerCase()
  if (srcType !== 'official' && srcType !== 'property_site') return false
  const lower = url.toLowerCase()
  return !BLOCKED_COVER_SUBSTRINGS.some((tok) => lower.includes(tok))
}

function firstOfficialImageFromAnalysis(analysis: any): string {
  const list = Array.isArray(analysis?.hostel_images) ? analysis.hostel_images : []
  const hit = list.find((img: any) => img && isAllowedCoverUrl(img))
  return hit?.url || ''
}

let cachedProperties: Property[] | null = null

export function invalidatePropertiesCache() {
  cachedProperties = null
}

export function useProperties() {
  const [items, setItems] = useState<Property[]>(() =>
    isSupabaseConfigured ? (cachedProperties ?? []) : previewProperties,
  )
  const [loading, setLoading] = useState(isSupabaseConfigured && !cachedProperties)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!supabase) return
    let active = true

    Promise.all([
      supabase
        .from('properties')
        .select('id,name,city,locality,nearby_college,monthly_rent,property_type,sharing_type,amenities,property_photos(storage_path)')
        .eq('published', true)
        .order('created_at', { ascending: false }),
      supabase
        .from('property_scans')
        .select('id,property_id,status,started_at,documents_found,sources_found,analysis')
        .in('status', ['completed', 'partial'])
        .not('property_id', 'is', null)
        .order('started_at', { ascending: false })
        .limit(40),
    ]).then(async ([propRes, scanRes]) => {
      if (!active) return
      if (propRes.error) {
        setError(propRes.error.message)
        setLoading(false)
        return
      }

      const bestScanByProp = new Map<string, any>()
      for (const s of scanRes.data ?? []) {
        if (!s.property_id) continue
        const prev = bestScanByProp.get(s.property_id)
        const sImgs = Array.isArray(s.analysis?.hostel_images)
          ? s.analysis.hostel_images.filter((x: any) => x && isAllowedCoverUrl(x)).length
          : 0
        const prevImgs = prev && Array.isArray(prev.analysis?.hostel_images)
          ? prev.analysis.hostel_images.filter((x: any) => x && isAllowedCoverUrl(x)).length
          : 0
        const sFee = s.analysis?.pg_details?.rent_display && !String(s.analysis.pg_details.rent_display).toLowerCase().includes('not published') ? 1 : 0
        const prevFee = prev?.analysis?.pg_details?.rent_display && !String(prev.analysis.pg_details.rent_display).toLowerCase().includes('not published') ? 1 : 0
        const score = (s.status === 'completed' ? 1000 : 0) + sImgs * 50 + sFee * 20 + (s.documents_found || 0)
        const prevScore = prev ? (prev.status === 'completed' ? 1000 : 0) + prevImgs * 50 + prevFee * 20 + (prev.documents_found || 0) : -1
        if (!prev || score > prevScore) {
          bestScanByProp.set(s.property_id, s)
        }
      }

      const mapped = await Promise.all(
        (propRes.data ?? []).map(async (row: any) => {
          const scan = bestScanByProp.get(row.id)
          const analysis = scan?.analysis || undefined
          const photoPath = row.property_photos?.[0]?.storage_path
          let image = ''
          if (photoPath) {
            const { data: signed } = await supabase!.storage.from('property-photos').createSignedUrl(photoPath, 3600)
            image = signed?.signedUrl || ''
          }
          if (!image && analysis) {
            image = firstOfficialImageFromAnalysis(analysis)
          }

          const rawRentDisplay = String(analysis?.pg_details?.rent_display || '').trim()
          const feeSummary =
            rawRentDisplay && !rawRentDisplay.toLowerCase().includes('not published') && !rawRentDisplay.toLowerCase().includes('not specified')
              ? rawRentDisplay
              : ''

          const officialName = String(analysis?.official_identity?.official_name || '').trim()
          const scanName = String(scan?.search_name || '').trim()
          const displayName =
            row.name === row.name.toLowerCase() && (scanName || officialName)
              ? (scanName || officialName)
              : row.name

          const inferredCollege =
            row.nearby_college ||
            (/igdtuw/i.test(`${displayName} ${officialName}`)
              ? 'IGDTUW'
              : /msit|surajmal/i.test(`${displayName} ${officialName}`)
                ? 'MSIT'
                : 'Campus details inside')

          const overview = String(analysis?.overview_summary || '').trim()
          const cleanOverview = overview
            ? overview.replace(/\bTinyFish\s+scanned\b/gi, 'Reviewed')
            : 'Details combined from official notices and student discussions.'

          const amenities =
            Array.isArray(row.amenities) && row.amenities.length > 0
              ? row.amenities
              : Array.isArray(analysis?.pg_details?.amenities)
                ? analysis.pg_details.amenities
                : []

          const sanitizedAnalysis = analysis
            ? {
                ...analysis,
                overview_summary: typeof analysis.overview_summary === 'string'
                  ? analysis.overview_summary.replace(/\bTinyFish\s+scanned\b/gi, 'Reviewed')
                  : analysis.overview_summary,
                hostel_images: Array.isArray(analysis.hostel_images)
                  ? analysis.hostel_images.filter((x: any) => x && isAllowedCoverUrl(x))
                  : [],
              }
            : undefined

          return {
            id: row.id,
            name: displayName,
            city: row.city,
            locality: row.locality,
            college: inferredCollege,
            rent: row.monthly_rent ?? 0,
            feeSummary,
            type: ({ girls_pg: 'Girls PG', boys_pg: 'Boys PG', co_living: 'Co-living', hostel: 'Hostel' } as Record<string, string>)[row.property_type] || 'Accommodation',
            sharing: ({ single: 'Single', double: 'Double', triple: 'Triple', other: 'Shared' } as Record<string, string>)[row.sharing_type] || 'Shared',
            image,
            amenities,
            note: cleanOverview,
            preloadedAnalysis: sanitizedAnalysis,
          }
        }),
      )
      cachedProperties = mapped
      if (active) {
        setItems(mapped)
        setLoading(false)
      }
    })

    return () => {
      active = false
    }
  }, [])

  return { properties: items, loading, error, isPreview: !isSupabaseConfigured }
}
