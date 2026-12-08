import { useEffect, useState } from 'react'
import { properties as previewProperties, type Property } from '../data'
import { isSupabaseConfigured, supabase } from './supabase'

const BLOCKED_COVER_SUBSTRINGS = [
  'reddit.com', 'redd.it', 'redditmedia.com', 'imgur.com',
  'amity', 'nitgoa', 'ico-skip', 'screenreader', 'team.jpeg', 'bg50',
  'header-image', 'home-banners', '/themes/',
  '.gov.in', '.nic.in', 'emblem', 'ashoka', 'satyamev', 'ministry', 'seal',
  'digital-india', 'digitalindia', 'azadi', 'swachh', 'swatch', 'mygov',
  'gov_logo', 'gov-logo', 'nic.png', 'india-gov', 'g20',
  'shiksha.', 'collegedunia.', 'i.ytimg.com', 'img.youtube.com',
  '_205x160', '/articles/', '_m.jpeg', 'share-default',
]

export function isValidFeeText(raw?: string | null): boolean {
  const val = (raw || '').trim()
  if (!val || val.length > 130) return false
  const lower = val.toLowerCase()
  if (
    lower.includes('not published') ||
    lower.includes('not specified') ||
    lower.includes('managed internally') ||
    lower.includes('not explicitly quantified') ||
    lower.includes('ask for') ||
    lower.includes('unavailable')
  ) {
    return false
  }
  return /[₹0-9]/.test(val)
}

export function formatShortFee(raw?: string | null): string {
  if (!isValidFeeText(raw)) return ''
  const first = String(raw).split(';')[0].trim()
  return first.length > 48 ? first.slice(0, 46).trimEnd() + '…' : first
}

function isAllowedCoverUrl(img: { url?: string; source_type?: string; match_status?: string; site_name?: string }, collegeHint = ''): boolean {
  const url = (img.url || '').trim()
  if (!url.startsWith('https://')) return false
  const srcType = (img.source_type || '').toLowerCase()
  const lower = url.toLowerCase()
  if (BLOCKED_COVER_SUBSTRINGS.some((tok) => lower.includes(tok))) return false
  if (collegeHint.toLowerCase().includes('igdtuw') && lower.includes('aud.delhi.gov.in')) return false
  if (srcType === 'official' || srcType === 'property_site') return true
  if (srcType === 'review_platform') {
    const trusted = [
      'justdial.', 'magicbricks.', 'nobroker.', 'housing.com', '99acres.',
      'hostel360.in', 'roomniva.com', 'propjd.com', 'magicpin.in', 'yappe.in', 'cofynd.com',
      'your-space.in', 'zolostays.com', 'stanzaliving.com',
    ]
    const siteLower = `${img.site_name || ''} ${lower}`.toLowerCase()
    return (img.match_status === 'confirmed_match' || img.match_status === 'name_and_address_matched') && trusted.some((t) => siteLower.includes(t))
  }
  return false
}

function firstOfficialImageFromAnalysis(analysis: any, collegeHint = ''): string {
  const list = Array.isArray(analysis?.hostel_images) ? analysis.hostel_images : []
  const hit = list.find((img: any) => img && isAllowedCoverUrl(img, collegeHint))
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
        .select('id,property_id,status,started_at,documents_found,sources_found,search_name,analysis')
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

      const propNameById = new Map<string, string>()
      for (const r of propRes.data ?? []) {
        propNameById.set(r.id, `${r.name || ''} ${r.nearby_college || ''}`)
      }

      const bestScanByProp = new Map<string, any>()
      const scoreScan = (s: any) => {
        const hint = propNameById.get(s.property_id) || s.search_name || ''
        const imgs = Array.isArray(s.analysis?.hostel_images)
          ? s.analysis.hostel_images.filter((x: any) => x && isAllowedCoverUrl(x, hint)).length
          : 0
        const hasFee = isValidFeeText(s.analysis?.pg_details?.rent_display) ? 1 : 0
        const hasQuotes = Array.isArray(s.analysis?.reddit_summary?.student_quotes) && s.analysis.reddit_summary.student_quotes.length > 0 ? 1 : 0
        const isDone = s.status === 'completed' ? 1 : 0
        return hasFee * 100000 + hasQuotes * 10000 + (imgs > 0 ? 1000 : 0) + isDone * 100 + (s.documents_found || 0)
      }
      for (const s of scanRes.data ?? []) {
        if (!s.property_id) continue
        const prev = bestScanByProp.get(s.property_id)
        if (!prev || scoreScan(s) > scoreScan(prev)) {
          bestScanByProp.set(s.property_id, s)
        }
      }

      const mapped = await Promise.all(
        (propRes.data ?? []).map(async (row: any) => {
          const scan = bestScanByProp.get(row.id)
          const analysis = scan?.analysis || undefined
          const hint = `${row.name || ''} ${row.nearby_college || ''} ${scan?.search_name || ''}`
          const photoPath = row.property_photos?.[0]?.storage_path
          let image = ''
          if (photoPath) {
            const { data: signed } = await supabase!.storage.from('property-photos').createSignedUrl(photoPath, 3600)
            image = signed?.signedUrl || ''
          }
          if (!image && analysis) {
            image = firstOfficialImageFromAnalysis(analysis, hint)
          }

          const rawRentDisplay = String(analysis?.pg_details?.rent_display || '').trim()
          const feeSummary = isValidFeeText(rawRentDisplay) ? rawRentDisplay : ''

          const officialName = String(analysis?.official_identity?.official_name || '').trim()
          const scanName = String(scan?.search_name || '').trim()
          let displayName = row.name
          if (row.name === row.name.toLowerCase() && (scanName || officialName)) {
            displayName = scanName || officialName
          } else if (/maharaja\s+pratap/i.test(row.name) && /raja\s+mahendra\s+pratap/i.test(officialName)) {
            displayName = officialName
          }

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
                pg_details: analysis.pg_details
                  ? {
                      ...analysis.pg_details,
                      rent_display: isValidFeeText(analysis.pg_details.rent_display)
                        ? analysis.pg_details.rent_display
                        : 'Ask for fees',
                    }
                  : undefined,
                hostel_images: Array.isArray(analysis.hostel_images)
                  ? analysis.hostel_images.filter((x: any) => x && isAllowedCoverUrl(x, hint))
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
