import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bookmark,
  Building2,
  Check,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  Compass,
  FileSearch,
  FileText,
  Heart,
  Image,
  LockKeyhole,
  MapPin,
  MessageCircle,
  Pause,
  Play,
  Quote,
  Radar,
  Shield,
  Sparkles,
  Star,
  Users,
} from 'lucide-react'
import { disclaimer, type Property } from '../data'
import { useAuth } from '../lib/AuthContext'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { formatShortFee, isValidFeeText } from '../lib/useProperties'

const apiBase = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/$/, '')

export type ScanSource = {
  id: string
  scan_id?: string
  source_type: string
  site_name: string
  title: string
  source_url: string
  excerpt: string
  retrieved_at: string
  match_status: string
  metadata?: { fetched?: boolean; image_urls?: string[] }
}

export type ScanDocument = {
  id: string
  scan_id?: string
  source_id?: string | null
  title: string
  document_type: string
  document_url: string
  source_url: string
  retrieved_at: string
  match_status: string
}

export type SafetyCheckItem = {
  category: string
  status: 'records_or_leads_found' | 'not_found_online'
  documents: { title: string; document_type: string; document_url: string; source_url: string }[]
  sources: { title: string; site_name: string; source_url: string; excerpt: string }[]
  note: string
  checked_sites?: string
}

export type HostelImage = {
  url: string
  source_url: string
  source_type: string
  site_name: string
  caption: string
  match_status?: string
}

export type ScanAnalysis = {
  stage?: string
  official_identity?: {
    official_name?: string
    address?: string
    management?: string
    lat?: number
    lon?: number
  }
  overview_summary?: string
  safety_checks?: SafetyCheckItem[]
  pg_details?: {
    accommodation_type?: string
    rent_display?: string
    rent_source_label?: string
    fee_breakdown?: { item: string; amount: string; note?: string; source_kind?: string }[]
    rent_values?: number[]
    rent_sources?: { site_name: string; source_url: string; values: number[] }[]
    room_sharing?: string[]
    ac_availability?: string
    building_and_scale?: string[]
    food_and_meals?: string[]
    food_summary?: string
    amenities?: string[]
    deposit_mentions?: string[]
    rules_and_curfew?: string[]
    field_sources?: { label: string; source_url: string; site_name: string; source_kind?: string }[]
  }
  reviews_summary?: {
    google_maps_url?: string
    platform_count?: number
    rating_mentions?: string[]
    consensus_summary?: string
    pros?: string[]
    cons?: string[]
    items?: {
      site_name: string
      title: string
      excerpt: string
      source_url: string
      rating_mentions?: string[]
      retrieved_at?: string
    }[]
  }
  reddit_summary?: {
    thread_count?: number
    consensus_summary?: string
    student_quotes?: {
      quote: string
      topic?: string
      thread_title?: string
      source_url?: string
    }[]
    items?: {
      title: string
      excerpt: string
      source_url: string
      site_name?: string
      retrieved_at?: string
    }[]
  }
  hostel_images?: HostelImage[]
  data_gaps?: string[]
  curated_documents?: Array<{
    title?: string
    url?: string
    source_url?: string
    category?: string
    summary?: string
    status?: string
    file_type?: string
  }>
  curated_sources?: Array<{
    title?: string
    url?: string
    source_type?: string
    summary?: string
  }>
  audit_review?: {
    verified_valid?: boolean
    issues_caught?: string[]
    gaps_filled_from_reddit?: string[]
    summary?: string
  }
}

export type PublicScan = {
  id: string
  property_id: string | null
  status: string
  started_at: string
  completed_at?: string | null
  sources_found: number
  documents_found: number
  search_failures?: number
  error_summary?: string | null
  search_name: string
  search_address?: string | null
  search_locality: string
  search_city: string
  analysis?: ScanAnalysis
  sources?: ScanSource[]
  documents?: ScanDocument[]
  google_maps_url?: string
  fresh?: boolean
}

export type NearbyCandidate = {
  name: string
  title: string
  snippet: string
  source_url: string
  site_name: string
  locality: string
  city: string
  cached_scan_id: string | null
  cached_sources: number
}

const LOCAL_SAVED_SCANS_KEY = 'safestay:saved_scans'
const LOCAL_RECENT_SCANS_KEY = 'safestay:recent_scans'

function canonicalScanKey(scan: PublicScan): string {
  const official = scan.analysis?.official_identity?.official_name || ''
  const combined = `${scan.search_name || ''} ${official} ${scan.search_locality || ''}`.toLowerCase()
  const inst =
    combined.includes('igdtuw') || combined.includes('indira gandhi delhi technical')
      ? 'igdtuw'
      : combined.includes('nsut') || combined.includes('nsit') || combined.includes('netaji subhas')
        ? 'nsut'
        : combined.includes('msit') || combined.includes('surajmal')
          ? 'msit'
          : combined.includes('dtu') || combined.includes('delhi technological')
            ? 'dtu'
            : ''
  const rawHead = (official || scan.search_name || '').split(/[,(\-–]/)[0].replace(/\bof\b.*$/i, '').toLowerCase()
  const stop = new Set([
    'hostel', 'pg', 'paying', 'guest', 'accommodation', 'stay', 'boys', 'girls', 'of', 'in', 'the', 'near',
    'university', 'institute', 'college', 'technical', 'women', 'campus', 'delhi', 'igdtuw', 'nsut', 'msit', 'dtu',
    'raja', 'maharaja', 'mahendra',
  ])
  const core = rawHead
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !stop.has(w))
    .sort()
  const parts = inst ? [...core, inst] : core
  return parts.join(' ') || (scan.search_name || '').trim().toLowerCase()
}

export function deduplicateScans(scans: PublicScan[]): PublicScan[] {
  const best = new Map<string, PublicScan>()
  const scoreOf = (s: PublicScan) =>
    (s.status === 'completed' ? 100000 : 0) - (s.search_failures || 0) * 100 + (s.documents_found || 0) * 10 + (s.sources_found || 0)
  for (const s of scans) {
    if (!s.search_name) continue
    const key = canonicalScanKey(s)
    const prev = best.get(key)
    if (!prev || scoreOf(s) > scoreOf(prev)) {
      best.set(key, s)
    }
  }
  return Array.from(best.values())
}

export async function fetchPublicScans(limit = 30): Promise<PublicScan[]> {
  try {
    const res = await fetch(`${apiBase}/api/sources/public-scans?limit=${limit}`)
    if (res.ok) {
      const data = await res.json().catch(() => [])
      if (Array.isArray(data) && data.length > 0) {
        return deduplicateScans(data).slice(0, limit)
      }
    }
  } catch {
    // Fallback to direct Supabase query below if local API is unreachable or CORS-restricted.
  }
  if (!supabase) return []
  const { data, error } = await supabase
    .from('property_scans')
    .select(
      'id,property_id,status,started_at,completed_at,sources_found,documents_found,search_failures,search_name,search_address,search_locality,search_city,analysis',
    )
    .in('status', ['completed', 'partial'])
    .neq('search_name', '')
    .order('started_at', { ascending: false })
    .limit(Math.min(100, limit * 3))
  if (error || !Array.isArray(data)) return []
  return deduplicateScans(data as PublicScan[]).slice(0, limit)
}

export function getLocalIds(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function rememberRecentScan(scanId: string) {
  if (!scanId) return
  const next = [scanId, ...getLocalIds(LOCAL_RECENT_SCANS_KEY).filter((x) => x !== scanId)].slice(0, 12)
  try {
    localStorage.setItem(LOCAL_RECENT_SCANS_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage quota issues.
  }
}

function splitSentences(text: string): string[] {
  const clean = text.trim()
  if (!clean) return []
  // Split only at real sentence endings followed by whitespace + sentence starter (never mid-number decimals like 1.6L or Rs.)
  return clean
    .split(/(?<!\b(?:Rs|No|Dr|Mr|Ms|St|vs|etc|approx|min|max|incl|excl))(?<=[.!?])\s+(?=[A-Z0-9₹“"'(\[])/i)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function SentenceTypewriter({
  text,
  paused = false,
  intervalMs = 420,
}: {
  text: string
  paused?: boolean
  intervalMs?: number
}) {
  const sentences = useMemo(() => splitSentences(text), [text])
  const prefersReduced =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const [visibleCount, setVisibleCount] = useState(() =>
    prefersReduced || paused ? sentences.length : Math.min(1, sentences.length),
  )

  useEffect(() => {
    if (prefersReduced || paused) {
      setVisibleCount(sentences.length)
      return
    }
    setVisibleCount((prev) => Math.max(1, Math.min(prev, sentences.length)))
    if (sentences.length <= 1) {
      setVisibleCount(sentences.length)
      return
    }
    const timer = window.setInterval(() => {
      setVisibleCount((prev) => {
        if (prev >= sentences.length) {
          window.clearInterval(timer)
          return prev
        }
        return prev + 1
      })
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [text, paused, prefersReduced, intervalMs, sentences.length])

  if (!sentences.length) return null

  return (
    <span className="sentence-typewriter">
      {sentences.slice(0, visibleCount).map((sentence, idx) => {
        const isNewest = idx === visibleCount - 1 && visibleCount < sentences.length && !paused && !prefersReduced
        return (
          <span
            key={`${idx}-${sentence.slice(0, 24)}`}
            className={`typed-sentence ${isNewest ? 'is-typing' : ''}`}
            style={{ '--sibling-index': idx + 1 } as CSSProperties}
          >
            {sentence}{' '}
          </span>
        )
      })}
    </span>
  )
}

export function useSavedScanState(scanId: string) {
  const { user } = useAuth()
  const [saved, setSaved] = useState(() => getLocalIds(LOCAL_SAVED_SCANS_KEY).includes(scanId))

  useEffect(() => {
    if (!scanId) return
    if (!supabase || !user) {
      setSaved(getLocalIds(LOCAL_SAVED_SCANS_KEY).includes(scanId))
      return
    }
    let active = true
    supabase
      .from('saved_scans')
      .select('scan_id')
      .eq('scan_id', scanId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active || error) return
        setSaved(Boolean(data))
      })
    return () => {
      active = false
    }
  }, [scanId, user?.id])

  async function toggle() {
    if (!scanId) return
    if (supabase && user) {
      const res = saved
        ? await supabase.from('saved_scans').delete().eq('scan_id', scanId)
        : await supabase.from('saved_scans').insert({ scan_id: scanId })
      if (!res.error) setSaved(!saved)
      return
    }
    const current = getLocalIds(LOCAL_SAVED_SCANS_KEY)
    const next = saved ? current.filter((x) => x !== scanId) : [scanId, ...current]
    localStorage.setItem(LOCAL_SAVED_SCANS_KEY, JSON.stringify(next))
    setSaved(!saved)
  }

  return { saved, toggle }
}

export function ScanSummaryCard({ scan, defaultTab }: { scan: PublicScan; defaultTab?: ScanTab }) {
  const { saved, toggle } = useSavedScanState(scan.id)
  const pg = scan.analysis?.pg_details
  const redditCount = scan.analysis?.reddit_summary?.items?.length ?? scan.analysis?.reddit_summary?.thread_count ?? 0
  const images = (scan.analysis?.hostel_images || []).filter(isOfficialHostelPhoto)
  const heroPhoto = images[0]?.url || ''
  const baseTarget = scan.property_id ? `/property/${scan.property_id}` : `/scan/${scan.id}`
  const target = !scan.property_id && defaultTab ? `${baseTarget}?tab=${encodeURIComponent(defaultTab)}` : baseTarget
  const typeLine = [pg?.accommodation_type || 'PG / Hostel', (pg?.room_sharing || []).join(', ')].filter(Boolean).join(' · ')
  const rentLine = formatShortFee(pg?.rent_display) || 'Ask for fees'
  const foodCoolingLine = [
    pg?.ac_availability && pg.ac_availability !== 'Not specified in fetched pages' ? pg.ac_availability : 'Cooling not specified',
    pg?.food_and_meals?.length ? pg.food_and_meals.slice(0, 2).join(', ') : 'Mess info inside',
  ].join(' · ')

  return (
    <article className="property-card">
      <div className="property-image-wrap scan-card-thumb">
        <Link to={target}>
          {heroPhoto ? (
            <img className="property-image" src={heroPhoto} alt={`${scan.search_name} campus or hostel`} loading="lazy" />
          ) : (
            <div className="property-placeholder">
              <Building2 size={28} />
              <span>View hostel details</span>
            </div>
          )}
        </Link>
        <button
          type="button"
          className={`save-button ${saved ? 'is-saved' : ''}`}
          aria-label={saved ? 'Remove saved stay' : 'Save stay to dashboard'}
          onClick={() => void toggle()}
        >
          <Heart size={17} fill={saved ? 'currentColor' : 'none'} />
        </button>
        <span className="image-tag">{pg?.accommodation_type || 'Hostel / PG'}</span>
      </div>

      <div className="property-content">
        <div className="property-title-row">
          <Link to={target}>
            <h3>{scan.analysis?.official_identity?.official_name || scan.search_name}</h3>
          </Link>
        </div>
        <p className="location">
          {scan.search_locality || 'Delhi'}
          {scan.search_city ? `, ${scan.search_city}` : ''}
        </p>

        <dl className="scan-card-facts scan-card-content-facts">
          <div>
            <dt>Rooms</dt>
            <dd>{typeLine}</dd>
          </div>
          <div>
            <dt>Rent &amp; fees</dt>
            <dd>{rentLine}</dd>
          </div>
          <div>
            <dt>AC &amp; food</dt>
            <dd>{foodCoolingLine}</dd>
          </div>
          <div>
            <dt>Public clues</dt>
            <dd>
              {scan.documents_found} PDFs · {redditCount} Reddit · {scan.sources_found} sources
            </dd>
          </div>
        </dl>

        <div className="card-bottom">
          <span className="evidence-label">
            <span className="dot dot-amber" /> Clues ready
          </span>
          <Link className="text-link" to={target}>
            View Full Details <ArrowRight size={14} />
          </Link>
        </div>
      </div>
    </article>
  )
}

export function ScanSearchPanel({
  initialQuery = '',
  mode = 'default',
  onScanStarted,
}: {
  initialQuery?: string
  mode?: 'default' | 'paperwork' | 'reddit'
  onScanStarted?: () => void
}) {
  const { session } = useAuth()
  const navigate = useNavigate()
  const formTitleId = useId()
  const nameId = useId()
  const localityId = useId()
  const cityId = useId()

  const [pgName, setPgName] = useState(initialQuery)
  const [locality, setLocality] = useState('')
  const [city, setCity] = useState('Delhi')
  const [busy, setBusy] = useState(false)
  const [locating, setLocating] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [nearby, setNearby] = useState<NearbyCandidate[]>([])
  const [cachedAreaScans, setCachedAreaScans] = useState<PublicScan[]>([])

  useEffect(() => {
    if (initialQuery && !pgName) setPgName(initialQuery)
  }, [initialQuery])

  async function authHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`
    return headers
  }

  async function useMyLocation() {
    if (!navigator.geolocation) {
      setStatusMessage('Geolocation is not supported by this browser. Enter your Delhi area manually.')
      return
    }
    setLocating(true)
    setStatusMessage('Checking your current location…')
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const res = await fetch(
            `${apiBase}/api/sources/reverse-geocode?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}`,
          )
          const body = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(body.detail || 'Could not resolve your area.')
          const detectedLocality = body.locality || body.city || ''
          const detectedCity = body.city || 'Delhi'
          setLocality(detectedLocality)
          setCity(detectedCity)
          if (detectedLocality) {
            setStatusMessage(`Location detected: ${detectedLocality}, ${detectedCity}. Searching nearby PGs…`)
            await searchNearby(detectedLocality, detectedCity)
          } else {
            setStatusMessage('Location detected, but locality name was unavailable. Enter an area name manually.')
          }
        } catch (err) {
          setStatusMessage(err instanceof Error ? err.message : 'Could not detect your locality.')
        } finally {
          setLocating(false)
        }
      },
      () => {
        setLocating(false)
        setStatusMessage('Location access was declined. Enter a Delhi locality (e.g., North Campus, Janakpuri).')
      },
      { enableHighAccuracy: false, timeout: 10000 },
    )
  }

  async function searchNearby(locOverride?: string, cityOverride?: string) {
    const targetLocality = (locOverride ?? locality).trim()
    const targetCity = (cityOverride ?? city).trim() || 'Delhi'
    if (!targetLocality) {
      setStatusMessage('Enter a Delhi locality or click "Use my location" to find nearby PGs.')
      return
    }
    setBusy(true)
    setStatusMessage(`Searching stays near ${targetLocality}, ${targetCity}…`)
    try {
      const res = await fetch(`${apiBase}/api/sources/nearby`, {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({ locality: targetLocality, city: targetCity }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.detail || 'Nearby PG discovery failed.')
      setNearby(body.candidates || [])
      setCachedAreaScans(body.cached_scans || [])
      const count = (body.candidates || []).length
      setStatusMessage(
        count
          ? `Found ${count} nearby PG/hostel lead(s) in ${targetLocality}. Pick one to inspect its full details.`
          : `No nearby web leads returned for ${targetLocality}. Try typing the PG name directly.`,
      )
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Could not search nearby PGs.')
    } finally {
      setBusy(false)
    }
  }

  async function launchFullScan(targetName: string, targetLocality: string, targetCity: string) {
    const cleanName = targetName.trim()
    if (cleanName.length < 2) {
      setStatusMessage('Enter the PG or hostel name (at least 2 characters) to look up details.')
      return
    }
    setBusy(true)
    setStatusMessage(`Opening full research report for "${cleanName}"…`)
    try {
      const res = await fetch(`${apiBase}/api/sources/public-scan`, {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          name: cleanName,
          locality: targetLocality.trim(),
          city: targetCity.trim() || 'Delhi',
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.detail || 'Could not look up that stay right now.')
      const scanId = body.scan?.id
      if (!scanId) throw new Error('Stay identifier missing.')
      onScanStarted?.()
      const destTab = mode === 'paperwork' ? '?tab=Paperwork' : mode === 'reddit' ? '?tab=Reddit' : ''
      navigate(`/scan/${scanId}${destTab}`)
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Scan could not start.')
    } finally {
      setBusy(false)
    }
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pgName.trim()) {
      void launchFullScan(pgName, locality, city)
    } else {
      void searchNearby()
    }
  }

  const modeHeading =
    mode === 'paperwork'
      ? 'Check official paperwork & safety PDFs'
      : mode === 'reddit'
        ? 'Check Reddit threads & student buzz'
        : 'Look up any PG or hostel'
  const modeSub =
    mode === 'paperwork'
      ? 'Type any PG, hostel, or college hostel name to check fire safety notices, municipal records, disclosures, and official PDFs.'
      : mode === 'reddit'
        ? 'Type any college, hostel, or PG name to pull filtered Reddit discussions, student fee quotes, and verified public links.'
        : 'Enter a hostel or PG name to gather fees, mess reviews, official paperwork, student Reddit quotes, and photos—or check nearby areas.'
  const submitLabel =
    mode === 'paperwork' ? 'Check paperwork' : mode === 'reddit' ? 'Check Reddit & sources' : 'Check hostel details'

  return (
    <section className="tinyfish-search-box" aria-labelledby={formTitleId}>
      <div className="tinyfish-search-header">
        <div>
          <span className="eyebrow">Hostel &amp; PG research · Fees, rules &amp; student buzz</span>
          <h2 id={formTitleId}>{modeHeading}</h2>
          <p>{modeSub}</p>
        </div>
        <button
          type="button"
          className="button button-outline"
          onClick={() => void useMyLocation()}
          disabled={locating || busy}
        >
          <MapPin size={15} /> {locating ? 'Locating…' : 'Use my location'}
        </button>
      </div>

      <search>
        <form className="tinyfish-form" onSubmit={handleSubmit} aria-labelledby={formTitleId}>
          <div className="tinyfish-field">
            <label htmlFor={nameId}>PG or hostel name</label>
            <input
              id={nameId}
              name="pg_name"
              type="search"
              value={pgName}
              onChange={(e) => setPgName(e.target.value)}
              placeholder="e.g. Kaveri Hostel IGDTUW, Maharaja Pratap Hostel MSIT"
              enterKeyHint="search"
            />
          </div>

          <div className="tinyfish-field">
            <label htmlFor={localityId}>Locality or college area</label>
            <input
              id={localityId}
              name="locality"
              type="text"
              value={locality}
              onChange={(e) => setLocality(e.target.value)}
              placeholder="e.g. Kashmere Gate, Janakpuri, North Campus"
              enterKeyHint="next"
            />
          </div>

          <div className="tinyfish-field">
            <label htmlFor={cityId}>City</label>
            <input id={cityId} name="city" type="text" value={city} onChange={(e) => setCity(e.target.value)} enterKeyHint="done" />
          </div>

          <div className="tinyfish-actions">
            <button className="button button-dark" type="submit" disabled={busy}>
              <Compass size={15} /> {busy ? 'Gathering details…' : submitLabel}
            </button>
            <button
              type="button"
              className="button button-outline"
              disabled={busy || !locality.trim()}
              onClick={() => void searchNearby()}
            >
              <Compass size={15} /> Find nearby PGs
            </button>
          </div>
        </form>
      </search>

      {statusMessage && (
        <div className="auth-notice" role="status" aria-live="polite">
          {statusMessage}
        </div>
      )}

      {cachedAreaScans.length > 0 && (
        <div className="nearby-results-block">
          <h3>Already researched in {locality}</h3>
          <div className="property-grid">
            {cachedAreaScans.map((s) => (
              <ScanSummaryCard key={s.id} scan={s} />
            ))}
          </div>
        </div>
      )}

      {nearby.length > 0 && (
        <div className="nearby-results-block">
          <h3>Nearby stays in {locality}</h3>
          <div className="nearby-grid stagger-list">
            {nearby.map((c, idx) => (
              <article className="nearby-card stagger-item" key={c.source_url} style={{ '--sibling-index': idx + 1 } as CSSProperties}>
                <small>{c.site_name}</small>
                <h4>{c.name}</h4>
                <p>{c.snippet || c.title}</p>
                <div className="nearby-card-actions">
                  {c.cached_scan_id ? (
                    <Link className="button button-dark button-small" to={`/scan/${c.cached_scan_id}`}>
                      Open saved report ({c.cached_sources}) <ArrowRight size={14} />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="button button-dark button-small"
                      disabled={busy}
                      onClick={() => void launchFullScan(c.name, c.locality, c.city)}
                    >
                      Check details <ArrowRight size={14} />
                    </button>
                  )}
                  <a className="text-link" href={c.source_url} target="_blank" rel="noreferrer">
                    Source <ArrowUpRight size={13} />
                  </a>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

const HOSTEL_LOOP_SENTENCES: { topic: string; text: string }[] = [
  { topic: 'Paperwork', text: 'Checking official college circulars and hostel brochures for fee schedules…' },
  { topic: 'Safety Clues', text: 'Looking up public fire clearances, building approvals, and safety notices…' },
  { topic: 'Fee Check', text: 'Checking annual room rent, caution deposit, and semester mess charges…' },
  { topic: 'Student Buzz', text: 'Checking Reddit discussions for student-reported fees and daily living tips…' },
  { topic: 'Room Options', text: 'Comparing single, double, and sharing room layouts with AC and cooler rules…' },
  { topic: 'Campus Filter', text: 'Filtering out similarly named hostels at other colleges so your notes stay accurate…' },
  { topic: 'Mess & Food', text: 'Reading mess feedback to compare promised menus against real student takes…' },
  { topic: 'Curfew & Rules', text: 'Extracting gate timings, night attendance policies, and hostel security rules…' },
  { topic: 'Student Quotes', text: 'Pulling real quotes from campus threads on room quality and wardens…' },
  { topic: 'Reviews Check', text: 'Comparing public ratings and reviews across trusted education portals…' },
  { topic: 'Photos', text: 'Gathering verified building and campus photos from public college pages…' },
  { topic: 'Summary', text: 'Bringing fees, paperwork clues, food reality, and quotes together cleanly…' },
]

const SCAN_TOPICS = ['All', 'Paperwork', 'Fee Check', 'Student Quotes', 'Mess & Food', 'Photos'] as const

function HostelBuildingLoader({
  title,
  scan,
  elapsedSec = 0,
  paused,
  onTogglePause,
}: {
  title: string
  scan?: PublicScan | null
  elapsedSec?: number
  paused: boolean
  onTogglePause: () => void
}) {
  const stage = scan?.analysis?.stage || 'searching'
  const [sentenceIdx, setSentenceIdx] = useState(0)
  const [activeTopic, setActiveTopic] = useState<string>('All')

  const filteredSentences = useMemo(() => {
    if (activeTopic === 'All') return HOSTEL_LOOP_SENTENCES
    const key = activeTopic.split(' ')[0].toLowerCase()
    const matches = HOSTEL_LOOP_SENTENCES.filter((s) => s.topic.toLowerCase().includes(key))
    return matches.length ? matches : HOSTEL_LOOP_SENTENCES
  }, [activeTopic])

  useEffect(() => {
    setSentenceIdx(0)
  }, [activeTopic])

  useEffect(() => {
    if (paused) return
    const timer = window.setInterval(() => {
      setSentenceIdx((prev) => (prev + 1) % filteredSentences.length)
    }, 4500)
    return () => window.clearInterval(timer)
  }, [paused, filteredSentences.length])

  const steps = [
    { id: 'searching', label: 'Checking official circulars & portals', done: (scan?.sources_found || 0) > 0 || stage !== 'searching' },
    { id: 'fetching', label: 'Reading full pages, fee notices & student threads', done: stage === 'analyzing' || stage === 'complete' },
    { id: 'analyzing', label: 'Organizing fees, quotes & safety clues', done: stage === 'complete' || (scan ? scan.status !== 'running' : false) },
  ]
  const redditCount = scan?.analysis?.reddit_summary?.items?.length || 0
  const photoCount = (scan?.analysis?.hostel_images || []).filter(isOfficialHostelPhoto).length
  const currentSentence = filteredSentences[sentenceIdx % filteredSentences.length] || HOSTEL_LOOP_SENTENCES[0]

  return (
    <section className={`hostel-loader-card ${paused ? 'motion-paused' : ''}`} aria-live="polite">
      <div className="hostel-loader-head">
        <div>
          <span className="eyebrow">SafeStay stay check</span>
          <strong>
            Looking up {title}
            {elapsedSec > 0 ? ` · ${elapsedSec}s` : ''}
          </strong>
          <small>Gathering verified fees, public records, food notes, and honest student discussions.</small>
        </div>
        <div className="theater-top-actions">
          <button
            type="button"
            className="button button-outline button-small"
            onClick={() => setSentenceIdx((prev) => (prev + 1) % filteredSentences.length)}
          >
            Next clue <ChevronRight size={14} />
          </button>
          <button type="button" className="button button-outline button-small" onClick={onTogglePause}>
            {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? 'Resume' : 'Pause animation'}
          </button>
        </div>
      </div>

      <div className="hostel-scene-wrap">
        <div className="hostel-svg-stage" aria-hidden="true">
          <svg className="hostel-building-svg" viewBox="0 0 360 190" fill="none" xmlns="http://www.w3.org/2000/svg">
            {/* Soft clouds matching SafeStay cream/lavender palette */}
            <g className="hostel-cloud-left">
              <rect x="20" y="28" width="54" height="18" rx="9" fill="#ffffff" stroke="#29213b" strokeWidth="2" />
              <circle cx="38" cy="28" r="10" fill="#ffffff" stroke="#29213b" strokeWidth="2" />
            </g>
            <g className="hostel-cloud-right">
              <rect x="278" y="34" width="60" height="18" rx="9" fill="#ffffff" stroke="#29213b" strokeWidth="2" />
              <circle cx="304" cy="34" r="11" fill="#ffffff" stroke="#29213b" strokeWidth="2" />
            </g>

            {/* Left hostel wing */}
            <g className="hostel-wing-left">
              <rect x="46" y="76" width="58" height="92" rx="6" fill="#f5effb" stroke="#29213b" strokeWidth="2.5" />
              <rect x="57" y="90" width="14" height="16" rx="3" className="hostel-win hostel-win-d1" stroke="#29213b" strokeWidth="2" />
              <rect x="79" y="90" width="14" height="16" rx="3" className="hostel-win hostel-win-d2" stroke="#29213b" strokeWidth="2" />
              <rect x="57" y="118" width="14" height="16" rx="3" className="hostel-win hostel-win-d3" stroke="#29213b" strokeWidth="2" />
              <rect x="79" y="118" width="14" height="16" rx="3" className="hostel-win hostel-win-d4" stroke="#29213b" strokeWidth="2" />
            </g>

            {/* Right hostel wing */}
            <g className="hostel-wing-right">
              <rect x="256" y="76" width="58" height="92" rx="6" fill="#f5effb" stroke="#29213b" strokeWidth="2.5" />
              <rect x="267" y="90" width="14" height="16" rx="3" className="hostel-win hostel-win-d2" stroke="#29213b" strokeWidth="2" />
              <rect x="289" y="90" width="14" height="16" rx="3" className="hostel-win hostel-win-d3" stroke="#29213b" strokeWidth="2" />
              <rect x="267" y="118" width="14" height="16" rx="3" className="hostel-win hostel-win-d4" stroke="#29213b" strokeWidth="2" />
              <rect x="289" y="118" width="14" height="16" rx="3" className="hostel-win hostel-win-d1" stroke="#29213b" strokeWidth="2" />
            </g>

            {/* Central main SafeStay hostel block */}
            <rect x="104" y="44" width="152" height="124" rx="8" fill="#fffefa" stroke="#29213b" strokeWidth="3" />
            {/* Rooftop pennant */}
            <line x1="180" y1="44" x2="180" y2="18" stroke="#29213b" strokeWidth="2.5" strokeLinecap="round" />
            <g className="hostel-flag">
              <polygon points="180,18 208,25 180,32" fill="#ff684c" stroke="#29213b" strokeWidth="2" />
            </g>
            {/* Hostel sign */}
            <rect x="134" y="53" width="92" height="19" rx="9" fill="#d4f099" stroke="#29213b" strokeWidth="2" />
            <text x="180" y="66" textAnchor="middle" fill="#29213b" fontSize="9.5" fontWeight="800" fontFamily="Space Grotesk, sans-serif">
              SAFESTAY HOSTEL
            </text>

            {/* Glowing room windows across 2 floors */}
            <rect x="122" y="83" width="22" height="22" rx="4" className="hostel-win hostel-win-d1" stroke="#29213b" strokeWidth="2" />
            <rect x="156" y="83" width="22" height="22" rx="4" className="hostel-win hostel-win-d2" stroke="#29213b" strokeWidth="2" />
            <rect x="190" y="83" width="22" height="22" rx="4" className="hostel-win hostel-win-d3" stroke="#29213b" strokeWidth="2" />
            <rect x="224" y="83" width="22" height="22" rx="4" className="hostel-win hostel-win-d4" stroke="#29213b" strokeWidth="2" />

            <rect x="122" y="114" width="22" height="22" rx="4" className="hostel-win hostel-win-d4" stroke="#29213b" strokeWidth="2" />
            <rect x="224" y="114" width="22" height="22" rx="4" className="hostel-win hostel-win-d1" stroke="#29213b" strokeWidth="2" />

            {/* Coral awning & main entrance */}
            <path d="M150 132 H210 L214 142 H146 Z" fill="#ff684c" stroke="#29213b" strokeWidth="2" />
            <rect x="163" y="142" width="34" height="26" rx="3" fill="#b08be9" stroke="#29213b" strokeWidth="2.5" />
            <line x1="180" y1="142" x2="180" y2="168" stroke="#29213b" strokeWidth="2" />

            {/* Ground line */}
            <line x1="16" y1="168" x2="344" y2="168" stroke="#29213b" strokeWidth="3" strokeLinecap="round" />
          </svg>
        </div>

        <div className="hostel-loop-banner" key={currentSentence.text}>
          <span className="hostel-loop-pill">{currentSentence.topic}</span>
          <p className="hostel-loop-text">{currentSentence.text}</p>
          <span className="hostel-loop-step">
            {(sentenceIdx % filteredSentences.length) + 1} / {filteredSentences.length}
          </span>
        </div>
      </div>

      <div className="theater-topic-pills" role="group" aria-label="Filter topics to follow while loading">
        {SCAN_TOPICS.map((topic) => (
          <button
            key={topic}
            type="button"
            className={`theater-pill ${activeTopic === topic ? 'is-selected' : ''}`}
            onClick={() => setActiveTopic(topic)}
          >
            {topic}
          </button>
        ))}
      </div>

      <ol className="scan-stepper">
        {steps.map((st, idx) => {
          const active =
            (idx === 0 && !st.done) ||
            (idx === 1 && steps[0].done && !st.done) ||
            (idx === 2 && steps[1].done && !st.done)
          return (
            <li key={st.id} className={`scan-step ${st.done ? 'is-done' : active ? 'is-active' : ''}`}>
              <span className="step-dot">{st.done ? <Check size={12} /> : idx + 1}</span>
              <span>{st.label}</span>
            </li>
          )
        })}
      </ol>

      {scan && (
        <div className="live-counters">
          <span><strong>{scan.sources_found}</strong> sources checked</span>
          <span><strong>{scan.documents_found}</strong> PDFs found</span>
          <span><strong>{redditCount}</strong> Reddit threads</span>
          <span><strong>{photoCount}</strong> photos</span>
        </div>
      )}
    </section>
  )
}

const BLOCKED_PHOTO_SUBSTRINGS = [
  'reddit.com', 'redd.it', 'redditmedia.com', 'imgur.com',
  'amity', 'nitgoa', 'header-image', 'home-banners', 'ico-skip', 'screenreader', '/themes/',
  '.gov.in', '.nic.in', 'emblem', 'ashoka', 'satyamev', 'ministry', 'seal',
  'digital-india', 'digitalindia', 'azadi', 'swachh', 'swatch', 'mygov',
  'gov_logo', 'gov-logo', 'nic.png', 'india-gov', 'g20', 'team.jpeg',
  'shiksha.', 'collegedunia.', 'i.ytimg.com', 'img.youtube.com',
  '_205x160', '/articles/', '_m.jpeg', 'share-default',
]

export function isOfficialHostelPhoto(img: HostelImage): boolean {
  const srcType = (img.source_type || '').toLowerCase()
  const blob = `${img.url || ''} ${img.source_url || ''} ${img.site_name || ''}`.toLowerCase()
  if (BLOCKED_PHOTO_SUBSTRINGS.some((token) => blob.includes(token))) return false
  if (srcType === 'official' || srcType === 'property_site' || srcType === 'owner_upload' || srcType === 'google_maps') return true
  if (srcType === 'review_platform') {
    const trusted = [
      'justdial.', 'magicbricks.', 'nobroker.', 'housing.com', '99acres.',
      'hostel360.in', 'roomniva.com', 'propjd.com', 'magicpin.in', 'yappe.in', 'cofynd.com',
      'your-space.in', 'zolostays.com', 'stanzaliving.com',
    ]
    return (img.match_status === 'confirmed_match' || img.match_status === 'name_and_address_matched') && trusted.some((t) => blob.includes(t))
  }
  return false
}

export function AddressMapPreview({
  name,
  address,
  locality,
  city,
  googleMapsUrl,
}: {
  name: string
  address?: string
  locality?: string
  city?: string
  lat?: number
  lon?: number
  googleMapsUrl?: string
}) {
  const mapQuery = [address || name, locality, city].filter(Boolean).join(', ') || name
  const gmapsLink =
    googleMapsUrl ||
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([name, address, locality, city].filter(Boolean).join(' '))}`
  const embedSrc = `https://maps.google.com/maps?q=${encodeURIComponent(mapQuery)}&t=&z=16&ie=UTF8&iwloc=&output=embed`

  return (
    <div className="address-map-card">
      <div className="address-map-frame">
        <iframe
          title={`Google Map preview for ${name}`}
          src={embedSrc}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
        />
      </div>
      <div className="address-map-actions">
        <a className="text-link" href={gmapsLink} target="_blank" rel="noreferrer">
          <MapPin size={13} /> Open in Google Maps <ArrowUpRight size={13} />
        </a>
      </div>
    </div>
  )
}

export function HostelGallery({ images }: { images?: HostelImage[] }) {
  const cleanImages = (images || []).filter(isOfficialHostelPhoto)
  if (cleanImages.length === 0) {
    return (
      <div className="empty-state compact">
        <Image size={22} />
        <h3>No official website photos extracted yet</h3>
        <p>Only verified photos from the hostel/PG&apos;s official website or exact address-matched listings appear here (owner and resident photos show on the stay listing).</p>
      </div>
    )
  }

  return (
    <div className="hostel-photo-grid stagger-list">
      {cleanImages.map((img, idx) => (
        <figure
          className="hostel-photo-card stagger-item"
          key={img.url}
          style={{ '--sibling-index': idx + 1 } as CSSProperties}
        >
          <a href={img.url} target="_blank" rel="noreferrer">
            <img src={img.url} alt={img.caption || 'Official hostel or campus photo'} loading="lazy" />
          </a>
          <figcaption>
            <span className="photo-origin-pill">{img.site_name || 'Official website'}</span>
            <a className="text-link" href={img.source_url || img.url} target="_blank" rel="noreferrer">
              Source <ArrowUpRight size={12} />
            </a>
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

export function AnalysisBreakdown({
  analysis,
  paused = false,
  name,
  locality,
  city,
  googleMapsUrl,
}: {
  analysis?: ScanAnalysis
  paused?: boolean
  name?: string
  locality?: string
  city?: string
  googleMapsUrl?: string
}) {
  if (!analysis || (!analysis.overview_summary && !analysis.pg_details && !analysis.safety_checks?.length)) {
    return (
      <div className="empty-state compact">
        <FileSearch size={24} />
        <h3>Details are still loading</h3>
        <p>Check back in a moment for the structured fee breakdown, facility notes, and public records.</p>
      </div>
    )
  }

  const identity = analysis.official_identity
  const pg = analysis.pg_details
  const checks = analysis.safety_checks || []
  const gaps = analysis.data_gaps || []
  const images = (analysis.hostel_images || []).filter(isOfficialHostelPhoto)
  const studentQuotes = analysis.reddit_summary?.student_quotes || []
  const redditConsensus = analysis.reddit_summary?.consensus_summary || ''
  const mapQueryName = identity?.official_name || name || ''

  return (
    <div className="analysis-stack">
      {(identity?.official_name || identity?.address || mapQueryName) && (
        <div className="identity-banner reveal-card">
          <div>
            <small>Verified identity &amp; location map</small>
            {identity?.official_name && <strong>{identity.official_name}</strong>}
            {identity?.address && <p>{identity.address}</p>}
            {identity?.management && <span className="identity-mgmt">Managed by {identity.management}</span>}
          </div>
          {mapQueryName && (
            <AddressMapPreview
              name={mapQueryName}
              address={identity?.address}
              locality={locality}
              city={city}
              lat={identity?.lat}
              lon={identity?.lon}
              googleMapsUrl={googleMapsUrl}
            />
          )}
        </div>
      )}

      {analysis.overview_summary && (
        <div className="summary-box reveal-card">
          <strong>Structured analysis summary</strong>
          <p>
            <SentenceTypewriter text={analysis.overview_summary} paused={paused} intervalMs={440} />
          </p>
        </div>
      )}

      {pg && (
        <section className="analysis-section reveal-card">
          <h3>Rooms, capacity &amp; facilities</h3>
          <div className="pg-facts-grid stagger-list">
            {[
              ['Type', pg.accommodation_type || 'PG / Hostel', ''],
              ['Rent & fees', isValidFeeText(pg.rent_display) ? pg.rent_display! : 'Ask for fees', pg.rent_source_label || ''],
              ['AC / Cooling', pg.ac_availability || 'Not specified', ''],
              ['Room sharing', pg.room_sharing?.length ? pg.room_sharing.join(', ') : 'Not specified', ''],
              ['Building & scale', pg.building_and_scale?.length ? pg.building_and_scale.join(' · ') : 'Not stated online', ''],
              ['Food & mess', pg.food_and_meals?.length ? pg.food_and_meals.join(', ') : 'Not published online', ''],
            ].map(([label, val, sourceBadge], idx) => (
              <div className="pg-fact stagger-item" key={label} style={{ '--sibling-index': idx + 1 } as CSSProperties}>
                <small>{label}</small>
                <strong>{val}</strong>
                {sourceBadge && <span className="source-attribution-chip">{sourceBadge}</span>}
              </div>
            ))}
          </div>

          {pg.fee_breakdown && pg.fee_breakdown.length > 0 && (
            <div className="fee-table-wrap">
              <h4>Fee &amp; cost breakdown</h4>
              <table className="fee-table">
                <thead>
                  <tr>
                    <th>Fee component</th>
                    <th>Amount</th>
                    <th>Source &amp; notes</th>
                  </tr>
                </thead>
                <tbody>
                  {pg.fee_breakdown.map((f) => (
                    <tr key={`${f.item}-${f.amount}`}>
                      <td>{f.item}</td>
                      <td><strong>{f.amount}</strong></td>
                      <td>
                        {f.source_kind && <span className="fee-source-badge">{f.source_kind}</span>}{' '}
                        {f.note || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {pg.food_summary && (
            <div className="pg-note-box food-box">
              <h4>Food &amp; mess reality check</h4>
              <p>
                <SentenceTypewriter text={pg.food_summary} paused={paused} intervalMs={480} />
              </p>
            </div>
          )}

          {pg.amenities && pg.amenities.length > 0 && (
            <div className="amenity-block">
              <h4>Detected amenities</h4>
              <div className="amenity-row large">
                {pg.amenities.map((a) => (
                  <span key={a}>{a}</span>
                ))}
              </div>
            </div>
          )}

          {(pg.deposit_mentions?.length || pg.rules_and_curfew?.length) ? (
            <div className="pg-notes-grid">
              {pg.deposit_mentions && pg.deposit_mentions.length > 0 && (
                <div className="pg-note-box">
                  <h4>Deposits &amp; refund rules</h4>
                  <ul>
                    {pg.deposit_mentions.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </div>
              )}
              {pg.rules_and_curfew && pg.rules_and_curfew.length > 0 && (
                <div className="pg-note-box">
                  <h4>Curfew, attendance &amp; hostel rules</h4>
                  <ul>
                    {pg.rules_and_curfew.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : null}

          {pg.field_sources && pg.field_sources.length > 0 && (
            <div className="citation-strip">
              <small>Verified detail sources:</small>
              {pg.field_sources.map((f) => (
                <a key={f.source_url + f.label} className="text-link" href={f.source_url} target="_blank" rel="noreferrer">
                  {f.label} · {f.site_name || f.source_kind || 'Source'} <ArrowUpRight size={13} />
                </a>
              ))}
            </div>
          )}
        </section>
      )}

      {(studentQuotes.length > 0 || redditConsensus) && (
        <section className="analysis-section reveal-card">
          <h3>What students say on Reddit ({studentQuotes.length})</h3>
          {redditConsensus && (
            <div className="summary-box" style={{ marginBottom: '0.75rem' }}>
              <strong>Reddit student takeaway (not official site)</strong>
              <p>
                <SentenceTypewriter text={redditConsensus} paused={paused} intervalMs={460} />
              </p>
            </div>
          )}
          <div className="student-quotes-grid stagger-list">
            {studentQuotes.slice(0, 4).map((q, idx) => (
              <blockquote
                className="student-quote-card stagger-item"
                key={`${q.quote.slice(0, 32)}-${idx}`}
                style={{ '--sibling-index': idx + 1 } as CSSProperties}
              >
                <div className="quote-card-head">
                  <span className="quote-topic-pill">{q.topic || 'Student note'}</span>
                  <Quote size={14} aria-hidden="true" />
                </div>
                <p>“{q.quote}”</p>
                {q.source_url && (
                  <a className="text-link" href={q.source_url} target="_blank" rel="noreferrer">
                    {q.thread_title || 'Open Reddit thread'} <ArrowUpRight size={13} />
                  </a>
                )}
              </blockquote>
            ))}
          </div>
        </section>
      )}

      {images.length > 0 && (
        <section className="analysis-section reveal-card">
          <h3>Hostel &amp; campus photos ({images.length})</h3>
          <HostelGallery images={images.slice(0, 6)} />
        </section>
      )}

      {checks.length > 0 && (
        <section className="analysis-section reveal-card">
          <h3>Safety, legal &amp; hygiene record analysis</h3>
          <div className="safety-check-grid stagger-list">
            {checks.map((item, idx) => (
              <article
                className="record-card stagger-item"
                key={item.category}
                style={{ '--sibling-index': idx + 1 } as CSSProperties}
              >
                <div className="record-card-top">
                  <strong>{item.category}</strong>
                  <span
                    className={`record-status ${
                      item.status === 'records_or_leads_found' ? 'status-record_found' : 'status-not_found'
                    }`}
                  >
                    <i className="dot" />
                    {item.status === 'records_or_leads_found' ? 'Records / leads found' : 'Not found online'}
                  </span>
                </div>
                <p>
                  <SentenceTypewriter text={item.note} paused={paused} intervalMs={500} />
                </p>
                {item.checked_sites && <small className="source-domain">{item.checked_sites}</small>}
                {item.documents.map((d) => (
                  <a key={d.document_url} className="text-link" href={d.document_url} target="_blank" rel="noreferrer">
                    PDF: {d.document_type} <ArrowUpRight size={13} />
                  </a>
                ))}
                {item.sources.slice(0, 2).map((s) => (
                  <a key={s.source_url} className="text-link" href={s.source_url} target="_blank" rel="noreferrer">
                    {s.site_name || s.title} <ArrowUpRight size={13} />
                  </a>
                ))}
              </article>
            ))}
          </div>
        </section>
      )}

      {analysis?.audit_review?.summary && (
        <section className="analysis-section reveal-card">
          <h3>AI validity audit &amp; Reddit gap-fill</h3>
          <div className="summary-box">
            <strong>{analysis.audit_review.verified_valid !== false ? 'Validated against fetched sources' : 'Anomalies flagged & corrected'}</strong>
            <p>{analysis.audit_review.summary}</p>
            {analysis.audit_review.gaps_filled_from_reddit && analysis.audit_review.gaps_filled_from_reddit.length > 0 && (
              <ul className="gaps-list" style={{ marginTop: '0.5rem' }}>
                {analysis.audit_review.gaps_filled_from_reddit.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
            {analysis.audit_review.issues_caught && analysis.audit_review.issues_caught.length > 0 && (
              <ul className="gaps-list" style={{ marginTop: '0.4rem' }}>
                {analysis.audit_review.issues_caught.map((issue) => (
                  <li key={issue}>Audit note: {issue}</li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {gaps.length > 0 && (
        <section className="analysis-section reveal-card">
          <h3>What could not be verified online</h3>
          <ul className="gaps-list">
            {gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export function ReviewsTabContent({
  name,
  locality,
  city,
  sources,
  analysis,
  googleMapsUrl,
  paused = false,
}: {
  name: string
  locality: string
  city: string
  sources: ScanSource[]
  analysis?: ScanAnalysis
  googleMapsUrl?: string
  paused?: boolean
}) {
  const gmaps =
    googleMapsUrl ||
    analysis?.reviews_summary?.google_maps_url ||
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([name, locality, city].filter(Boolean).join(' '))}`

  const PLACEMENT_NOISE_RE = /\b(placed|placement\s*(?:rate|package|cell|drive|stats)|avg\s*ctc|highest\s*package|recruiters?)\b/i
  const rawReviewItems =
    analysis?.reviews_summary?.items && analysis.reviews_summary.items.length > 0
      ? analysis.reviews_summary.items
      : sources
          .filter((s) => s.source_type === 'review_platform')
          .map((s) => ({
            site_name: s.site_name,
            title: s.title,
            excerpt: s.excerpt,
            source_url: s.source_url,
            rating_mentions: [] as string[],
            retrieved_at: s.retrieved_at,
          }))
  const reviewItems = rawReviewItems.filter((item) => !PLACEMENT_NOISE_RE.test(`${item.title || ''} ${item.excerpt || ''}`))

  const ratings = (analysis?.reviews_summary?.rating_mentions || []).filter((r) => !PLACEMENT_NOISE_RE.test(r))
  const rawConsensus = analysis?.reviews_summary?.consensus_summary || ''
  const consensus = /\b(4\s+out\s+of\s+5\s+students|5\s+out\s+of\s+5\s+students)\b/i.test(rawConsensus)
    ? rawConsensus.replace(/\b[345]\s+out\s+of\s+5\s+students\s+(?:report|say|mention|note)\b/gi, 'Several student reviews note')
    : rawConsensus
  const pros = analysis?.reviews_summary?.pros || []
  const cons = analysis?.reviews_summary?.cons || []

  return (
    <div className="tab-panel">
      <span className="eyebrow">Public ratings &amp; review sites</span>
      <h2>Online reviews</h2>
      <p>
        Summarized from public student review portals. Google reviews open directly on Google Maps.
      </p>

      <div className="source-toolbar">
        <a className="button button-dark" href={gmaps} target="_blank" rel="noreferrer">
          Open Google Maps reviews <ArrowUpRight size={14} />
        </a>
        {ratings.length > 0 && (
          <span className="rating-pill">
            <Star size={14} /> Rating mentions found: {ratings.join(', ')} / 5
          </span>
        )}
      </div>

      {consensus && (
        <div className="summary-box reveal-card">
          <strong>Student review consensus</strong>
          <p>
            <SentenceTypewriter text={consensus} paused={paused} intervalMs={460} />
          </p>
        </div>
      )}

      {(pros.length > 0 || cons.length > 0) && (
        <div className="pg-notes-grid">
          {pros.length > 0 && (
            <div className="pg-note-box">
              <h4>Commonly praised</h4>
              <ul>
                {pros.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
          {cons.length > 0 && (
            <div className="pg-note-box">
              <h4>Common complaints</h4>
              <ul>
                {cons.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {reviewItems.length > 0 ? (
        <div className="source-card-grid stagger-list">
          {reviewItems.map((item, idx) => (
            <article
              className="source-card stagger-item"
              key={item.source_url}
              style={{ '--sibling-index': idx + 1 } as CSSProperties}
            >
              <small className="source-kind">Review platform</small>
              <h4>{item.title}</h4>
              <span className="source-domain">
                {item.site_name}
                {item.retrieved_at ? ` · ${new Date(item.retrieved_at).toLocaleDateString()}` : ''}
              </span>
              {item.rating_mentions && item.rating_mentions.length > 0 && (
                <span className="source-match">Mentioned rating: {item.rating_mentions[0]}/5</span>
              )}
              <p>{item.excerpt || 'Open the original review page to read student feedback.'}</p>
              <a className="text-link" href={item.source_url} target="_blank" rel="noreferrer">
                Read reviews on {item.site_name || 'source'} <ArrowUpRight size={14} />
              </a>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-state compact">
          <Star size={22} />
          <h3>No third-party review pages extracted yet</h3>
          <p>Use the Google Maps link above to check live Google reviews directly.</p>
        </div>
      )}
    </div>
  )
}

const JUNK_RECORD_PATTERN = /placement\s*(?:count|report|brochure|cell|stats)|sws\.delhi\.gov\.in|selected[-\s]*first|students[-\s]*selected|list[-\s]*of[-\s]*students|admission[-\s]*list|merit_coll|msnh\.pdf|bharti\s+college|2016507556\.pdf|magazine|annual\s*report|prospectus/i

export function humanizeRecordTitle(rawTitle: string, docType?: string, url?: string): string {
  let clean = (rawTitle || '').trim()
  if (/^\d{5,}(\.pdf)?$/i.test(clean) || /^document\.pdf$/i.test(clean) || clean.length < 4) {
    try {
      const seg = url ? decodeURIComponent(new URL(url).pathname.split('/').pop() || '') : ''
      if (seg && !/^\d+\.pdf$/i.test(seg) && seg.length > 5) clean = seg
    } catch {
      /* ignore */
    }
  }
  clean = clean.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean || /^\d+$/.test(clean) || /^document$/i.test(clean)) {
    return docType ? `${docType} Disclosure` : 'Verified Official Document'
  }
  return clean.slice(0, 120)
}

export interface CuratedDocItem {
  id: string
  title: string
  category: string
  summary: string
  document_url: string
  source_url: string
  retrieved_at?: string
}

export interface CuratedSourceItem {
  id: string
  title: string
  source_type: string
  site_name: string
  summary: string
  source_url: string
  retrieved_at?: string
}

export function getCuratedDocuments(analysis: ScanAnalysis | undefined, documents: ScanDocument[]): CuratedDocItem[] {
  const aiDocs = (analysis?.curated_documents || [])
    .filter((d) => d?.url && !JUNK_RECORD_PATTERN.test(`${d.title || ''} ${d.url || ''} ${d.summary || ''}`))
  if (aiDocs.length > 0) {
    return aiDocs.slice(0, 8).map((d, i) => ({
      id: `curated-doc-${i}-${d.url}`,
      title: humanizeRecordTitle(d.title || '', d.category || 'Official Document', d.url),
      category: d.category || 'Official Document',
      summary: (d.summary || '').trim() || 'Relevant public disclosure or compliance record for this stay.',
      document_url: d.url!,
      source_url: d.source_url || d.url!,
    }))
  }
  const seen = new Set<string>()
  const out: CuratedDocItem[] = []
  for (const doc of documents) {
    const blob = `${doc.title || ''} ${doc.document_url || ''} ${doc.document_type || ''}`
    if (JUNK_RECORD_PATTERN.test(blob)) continue
    const key = (doc.document_url || '').split('#')[0].toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      id: doc.id,
      title: humanizeRecordTitle(doc.title, doc.document_type, doc.document_url),
      category: doc.document_type || 'Official PDF',
      summary: 'Verified public PDF extracted during accommodation & compliance discovery.',
      document_url: doc.document_url,
      source_url: doc.source_url || doc.document_url,
      retrieved_at: doc.retrieved_at,
    })
    if (out.length >= 8) break
  }
  return out
}

export function getCuratedSources(analysis: ScanAnalysis | undefined, sources: ScanSource[]): CuratedSourceItem[] {
  const aiSources = (analysis?.curated_sources || [])
    .filter((s) => s?.url && !JUNK_RECORD_PATTERN.test(`${s.title || ''} ${s.url || ''} ${s.summary || ''}`))
  if (aiSources.length > 0) {
    return aiSources.slice(0, 10).map((s, i) => {
      let host = 'Verified source'
      try {
        host = new URL(s.url!).hostname.replace(/^www\./, '')
      } catch {
        /* ignore */
      }
      return {
        id: `curated-src-${i}-${s.url}`,
        title: (s.title || '').trim() || host,
        source_type: s.source_type || 'official',
        site_name: host,
        summary: (s.summary || '').trim() || 'Significant source contributing verified accommodation or safety context.',
        source_url: s.url!,
      }
    })
  }
  const seen = new Set<string>()
  const ranked = sources.filter((s) => {
    if (s.source_type === 'reddit') return false
    const blob = `${s.title || ''} ${s.source_url || ''} ${s.excerpt || ''}`
    if (JUNK_RECORD_PATTERN.test(blob)) return false
    const isPriority = s.source_type === 'official' || s.source_type === 'property_site' || s.source_type === 'review_platform'
    return isPriority || (s.excerpt || '').trim().length > 40
  })
  const out: CuratedSourceItem[] = []
  for (const s of ranked) {
    const key = (s.source_url || '').split('#')[0].toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      id: s.id,
      title: (s.title || '').trim() || s.site_name || 'Public source',
      source_type: s.source_type,
      site_name: s.site_name,
      summary: (s.excerpt || '').trim() || 'Public page containing accommodation or compliance information.',
      source_url: s.source_url,
      retrieved_at: s.retrieved_at,
    })
    if (out.length >= 10) break
  }
  return out
}

const SCAN_TABS = ['Overview', 'Records', 'Reviews', 'Photos', 'Community', 'Reddit'] as const
export type ScanTab = (typeof SCAN_TABS)[number]

function normalizeRequestedTab(raw: string | null): ScanTab {
  if (!raw) return 'Overview'
  const clean = raw.trim().toLowerCase()
  if (clean === 'records' || clean === 'paperwork' || clean === 'official pdfs' || clean === 'sources' || clean === 'all sources') {
    return 'Records'
  }
  if (clean === 'reviews') return 'Reviews'
  if (clean === 'photos') return 'Photos'
  if (clean === 'community' || clean === 'ask') return 'Community'
  if (clean === 'reddit') return 'Reddit'
  return 'Overview'
}

export function ScanReportPage({
  Shell,
  CommunityPanel,
}: {
  Shell: ({ children }: { children: React.ReactNode }) => React.ReactElement
  CommunityPanel?: ({ property }: { property: Property }) => React.ReactElement
}) {
  const { scanId = '' } = useParams()
  const location = useLocation()
  const rawTabParam = new URLSearchParams(location.search).get('tab')
  const [scan, setScan] = useState<PublicScan | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<ScanTab>(() => normalizeRequestedTab(rawTabParam))
  const [paused, setPaused] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [sourceFilter, setSourceFilter] = useState<string>('all')
  const [previewDocId, setPreviewDocId] = useState<string | null>(null)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const { saved, toggle } = useSavedScanState(scanId)

  useEffect(() => {
    if (rawTabParam) setTab(normalizeRequestedTab(rawTabParam))
  }, [rawTabParam])

  useEffect(() => {
    if (!scanId) return
    rememberRecentScan(scanId)
    let active = true
    let timer: number | undefined

    async function load() {
      try {
        const res = await fetch(`${apiBase}/api/sources/public-scan/${encodeURIComponent(scanId)}`)
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.detail || 'Could not load stay details right now.')
        if (!active) return
        setScan(body)
        setLoading(false)
        if (body.status === 'running') {
          timer = window.setTimeout(() => void load(), 1500)
        }
      } catch (err) {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Stay details unavailable.')
        setLoading(false)
      }
    }

    void load()
    return () => {
      active = false
      if (timer) window.clearTimeout(timer)
    }
  }, [scanId])

  useEffect(() => {
    if (!scan || scan.status !== 'running') return
    const startedMs = new Date(scan.started_at).getTime()
    const update = () => setElapsedSec(Math.max(0, Math.round((Date.now() - startedMs) / 1000)))
    update()
    const id = window.setInterval(update, 1000)
    return () => window.clearInterval(id)
  }, [scan?.status, scan?.started_at])

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const nextIdx = e.key === 'ArrowRight' ? (idx + 1) % SCAN_TABS.length : (idx - 1 + SCAN_TABS.length) % SCAN_TABS.length
    setTab(SCAN_TABS[nextIdx])
    tabRefs.current[nextIdx]?.focus()
  }

  if (loading) {
    return (
      <Shell>
        <div className="container page-container">
          <HostelBuildingLoader
            title="this stay"
            paused={paused}
            onTogglePause={() => setPaused((p) => !p)}
          />
        </div>
      </Shell>
    )
  }

  if (error || !scan) {
    return (
      <Shell>
        <div className="container page-container">
          <div className="empty-state">
            <CircleHelp />
            <h2>Stay details unavailable</h2>
            <p>{error || 'We could not find that hostel or PG record.'}</p>
            <Link className="text-link" to="/explore">
              Back to stays <ArrowRight size={14} />
            </Link>
          </div>
        </div>
      </Shell>
    )
  }

  const sources = scan.sources || []
  const documents = scan.documents || []
  const redditSources = sources.filter((s) => s.source_type === 'reddit')
  const curatedDocs = getCuratedDocuments(scan.analysis, documents)
  const curatedSources = getCuratedSources(scan.analysis, sources)
  const filteredCuratedSources =
    sourceFilter === 'all' ? curatedSources : curatedSources.filter((s) => s.source_type === sourceFilter)
  const totalRecordCount = curatedDocs.length + curatedSources.length
  const images = (scan.analysis?.hostel_images || []).filter(isOfficialHostelPhoto)
  const studentQuotes = scan.analysis?.reddit_summary?.student_quotes || []
  const pg = scan.analysis?.pg_details
  const checks = scan.analysis?.safety_checks || []
  const displayName = scan.analysis?.official_identity?.official_name || scan.search_name
  const redditQuery = encodeURIComponent(`"${scan.search_name}" hostel OR PG`)
  const linkedProperty: Property | null = scan.property_id
    ? {
        id: scan.property_id,
        name: displayName,
        city: scan.search_city || 'Delhi',
        locality: scan.search_locality || 'Delhi',
        college: '',
        rent: pg?.rent_values?.[0] || 0,
        type: pg?.accommodation_type || 'Hostel',
        sharing: (pg?.room_sharing || [])[0] || 'Double',
        image: images[0]?.url || '',
        note: scan.analysis?.overview_summary || '',
        amenities: pg?.amenities || [],
      }
    : null

  return (
    <Shell>
      <div className="container page-container detail-page">
        <Link to="/explore" className="back-link">
          <ArrowLeft size={15} /> All stays
        </Link>

        <div className="detail-heading">
          <div>
            <div className="eyebrow">
              {scan.search_locality ? `${scan.search_locality} · ` : ''}
              {scan.search_city}
            </div>
            <h1>{displayName}</h1>
            <p>
              {pg?.accommodation_type || 'PG / Hostel'} <span>·</span>{' '}
              {pg?.ac_availability || 'Checking room details'} <span>·</span> {curatedSources.length} verified source(s) &amp;{' '}
              {curatedDocs.length} key PDF(s)
            </p>
          </div>
          <div className="scan-header-actions">
            <div className="detail-price">
              <strong>
                {formatShortFee(pg?.rent_display) || 'Ask for fees'}
              </strong>
              <span>{isValidFeeText(pg?.rent_display) ? 'reported fees' : 'confirm on visit'}</span>
            </div>
            <div className="scan-button-row">
              <button type="button" className="button button-outline button-small" onClick={() => setPaused((p) => !p)}>
                {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? 'Resume' : 'Show all'}
              </button>
              <button type="button" className="button button-outline button-small" onClick={() => void toggle()}>
                <Heart size={15} fill={saved ? 'currentColor' : 'none'} /> {saved ? 'Saved' : 'Save stay'}
              </button>
            </div>
          </div>
        </div>

        {images.length > 0 && (
          <div className="detail-image">
            <img src={images[0].url} alt={`${displayName} building or campus`} />
          </div>
        )}

        {scan.status === 'running' && (
          <HostelBuildingLoader
            title={displayName}
            scan={scan}
            elapsedSec={elapsedSec}
            paused={paused}
            onTogglePause={() => setPaused((p) => !p)}
          />
        )}

        <div className="detail-tabs" role="tablist" aria-label="Hostel details sections">
          {SCAN_TABS.map((t, idx) => {
            const active = tab === t
            return (
              <button
                key={t}
                ref={(el) => {
                  tabRefs.current[idx] = el
                }}
                id={`scan-tab-${idx}`}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className={active ? 'active' : ''}
                onClick={() => setTab(t)}
                onKeyDown={(e) => onTabKeyDown(e, idx)}
              >
                {t}
                {t === 'Records' && totalRecordCount > 0 ? ` (${totalRecordCount})` : ''}
                {t === 'Photos' && images.length > 0 ? ` (${images.length})` : ''}
                {t === 'Reddit' && redditSources.length > 0 ? ` (${redditSources.length})` : ''}
              </button>
            )
          })}
        </div>

        <div role="tabpanel" aria-labelledby={`scan-tab-${SCAN_TABS.indexOf(tab)}`}>
          {tab === 'Overview' && (
            <div className="detail-columns">
              <div>
                <AnalysisBreakdown
                  analysis={scan.analysis}
                  paused={paused}
                  name={displayName}
                  locality={scan.search_locality}
                  city={scan.search_city}
                  googleMapsUrl={scan.google_maps_url}
                />
              </div>
              <aside className="evidence-card">
                <div className="evidence-icon">
                  <ClipboardCheck size={20} />
                </div>
                <h3>The context check</h3>
                <p>Available findings, paperwork clues, and student voices are organized across the tabs.</p>
                <ul>
                  {(checks.length > 0
                    ? checks
                    : [
                        { category: 'Fire safety & NOC', status: 'not_found_online' as const },
                        { category: 'Building plan & occupancy', status: 'not_found_online' as const },
                        { category: 'Municipal licence', status: 'not_found_online' as const },
                        { category: 'Court records', status: 'not_found_online' as const },
                        { category: 'Food hygiene', status: 'not_found_online' as const },
                      ]
                  ).map((c) => (
                    <li key={c.category}>
                      <span className={`dot ${c.status === 'records_or_leads_found' ? 'dot-green' : 'dot-amber'}`} />
                      {c.category}{' '}
                      <b>{c.status === 'records_or_leads_found' ? 'Leads found' : 'Needs check'}</b>
                    </li>
                  ))}
                </ul>
                <button type="button" className="button button-dark full-button" onClick={() => setTab('Records')}>
                  Check available records <ArrowRight size={15} />
                </button>
              </aside>
            </div>
          )}

          {tab === 'Records' && (
            <div className="tab-panel">
              <div className="clean-tab-header">
                <div>
                  <span className="eyebrow">Every finding needs a source</span>
                  <h2>Verified records &amp; key sources ({totalRecordCount})</h2>
                </div>
                <small>
                  Filtered to relevant disclosures, compliance records, and key pages verified for this stay.
                  Always confirm dates and validity directly with the issuing authority or operator.
                </small>
              </div>

              {curatedDocs.length > 0 && (
                <section className="analysis-section">
                  <h3>Relevant PDFs &amp; official disclosures ({curatedDocs.length})</h3>
                  <div className="source-document-grid stagger-list">
                    {curatedDocs.map((doc, idx) => {
                      const showPreview = previewDocId === doc.id
                      return (
                        <article
                          className="record-card clean-doc-card stagger-item"
                          key={doc.id}
                          style={{ '--sibling-index': idx + 1 } as CSSProperties}
                        >
                          <div className="record-card-top">
                            <strong>{doc.category}</strong>
                            <span className="record-status status-record_found">
                              <i className="dot" /> Verified PDF
                            </span>
                          </div>
                          <h4>{doc.title}</h4>
                          <p className="excerpt-clamp">{doc.summary}</p>
                          <div className="doc-card-actions">
                            <a className="button button-dark button-small" href={doc.document_url} target="_blank" rel="noreferrer">
                              Open PDF <ArrowUpRight size={13} />
                            </a>
                            <a className="text-link" href={doc.source_url} target="_blank" rel="noreferrer">
                              Source link <ArrowUpRight size={13} />
                            </a>
                            <button
                              type="button"
                              className="text-link-button"
                              onClick={() => setPreviewDocId(showPreview ? null : doc.id)}
                            >
                              {showPreview ? 'Hide preview' : 'Quick preview'}
                            </button>
                          </div>
                          {showPreview && (
                            <iframe
                              title={`${doc.title} PDF`}
                              src={doc.document_url}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                            />
                          )}
                        </article>
                      )
                    })}
                  </div>
                </section>
              )}

              <section className="analysis-section">
                <div className="clean-tab-header">
                  <div>
                    <h3>Verified source links ({filteredCuratedSources.length})</h3>
                  </div>
                  {curatedSources.length > 0 && (
                    <div className="theater-topic-pills" role="group" aria-label="Filter curated sources by type">
                      {[
                        ['all', 'All'],
                        ['official', 'Official'],
                        ['property_site', 'Property'],
                        ['review_platform', 'Reviews'],
                      ].map(([val, label]) => (
                        <button
                          key={val}
                          type="button"
                          className={`theater-pill ${sourceFilter === val ? 'is-selected' : ''}`}
                          onClick={() => setSourceFilter(val)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {filteredCuratedSources.length > 0 ? (
                  <div className="source-card-grid stagger-list">
                    {filteredCuratedSources.map((item, idx) => (
                      <article
                        className="source-card stagger-item"
                        key={item.id}
                        style={{ '--sibling-index': idx + 1 } as CSSProperties}
                      >
                        <small className="source-kind">{item.source_type.replace('_', ' ')} · {item.site_name}</small>
                        <h4>{item.title}</h4>
                        <p className="excerpt-clamp">{item.summary}</p>
                        <a className="text-link" href={item.source_url} target="_blank" rel="noreferrer">
                          Open link <ArrowUpRight size={14} />
                        </a>
                      </article>
                    ))}
                  </div>
                ) : curatedDocs.length === 0 ? (
                  <div className="empty-state compact">
                    <FileText size={22} />
                    <h3>No relevant records or verified sources indexed yet</h3>
                    <p>Check the official municipal, fire safety, registration, and institutional portals directly.</p>
                  </div>
                ) : (
                  <div className="empty-state compact">
                    <FileSearch size={22} />
                    <h3>No sources match this filter</h3>
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === 'Photos' && (
            <div className="tab-panel">
              <div className="clean-tab-header">
                <div>
                  <span className="eyebrow">Official &amp; matched images</span>
                  <h2>Hostel photos ({images.length})</h2>
                </div>
                <div className="scan-button-row">
                  <small>Only verified photos from official portals or confirmed listings are shown here.</small>
                  <Link className="button button-dark button-small" to={`/inspection?scan=${encodeURIComponent(scan.id)}`}>
                    Inspect photos with AI <ArrowRight size={14} />
                  </Link>
                </div>
              </div>
              <HostelGallery images={images} />
            </div>
          )}

          {tab === 'Community' && (
            linkedProperty && CommunityPanel ? (
              <CommunityPanel property={linkedProperty} />
            ) : (
              <div className="tab-panel">
                <span className="eyebrow">Neighbourhood group chat</span>
                <h2>Ask the people who know.</h2>
                <div className="empty-state compact">
                  <MessageCircle size={24} />
                  <h3>Community Q&amp;A is ready once details finish loading</h3>
                  <p>As soon as this stay is saved in the catalogue, students can ask questions and residents can answer directly here.</p>
                  <Link className="text-link" to="/community">
                    Browse all community Q&amp;A <ArrowRight size={14} />
                  </Link>
                </div>
              </div>
            )
          )}

          {tab === 'Reviews' && (
            <ReviewsTabContent
              name={displayName}
              locality={scan.search_locality}
              city={scan.search_city}
              sources={sources}
              analysis={scan.analysis}
              googleMapsUrl={scan.google_maps_url}
              paused={paused}
            />
          )}

          {tab === 'Reddit' && (
            <div className="tab-panel">
              <div className="clean-tab-header">
                <div>
                  <span className="eyebrow">Third-party conversations</span>
                  <h2>What is being said out there ({redditSources.length})</h2>
                </div>
                <small>
                  Reddit discussions are student-generated feedback filtered to match this hostel and college.
                </small>
              </div>

              {scan.analysis?.reddit_summary?.consensus_summary && (
                <div className="summary-box reveal-card">
                  <strong>Reddit takeaway</strong>
                  <p>
                    <SentenceTypewriter
                      text={scan.analysis.reddit_summary.consensus_summary}
                      paused={paused}
                      intervalMs={460}
                    />
                  </p>
                </div>
              )}

              {studentQuotes.length > 0 && (
                <section className="analysis-section reveal-card">
                  <h3>Quoted student feedback &amp; fee notes</h3>
                  <div className="student-quotes-grid stagger-list">
                    {studentQuotes.map((q, idx) => (
                      <blockquote
                        className="student-quote-card stagger-item"
                        key={`${q.quote.slice(0, 32)}-${idx}`}
                        style={{ '--sibling-index': idx + 1 } as CSSProperties}
                      >
                        <div className="quote-card-head">
                          <span className="quote-topic-pill">{q.topic || 'Student note'}</span>
                          <Quote size={14} aria-hidden="true" />
                        </div>
                        <p>“{q.quote}”</p>
                        {q.source_url && (
                          <a className="text-link" href={q.source_url} target="_blank" rel="noreferrer">
                            {q.thread_title || 'Open thread'} <ArrowUpRight size={13} />
                          </a>
                        )}
                      </blockquote>
                    ))}
                  </div>
                </section>
              )}

              {redditSources.length > 0 ? (
                <div className="source-card-grid stagger-list">
                  {redditSources.map((post, idx) => (
                    <article
                      className="reddit-card stagger-item"
                      key={post.id}
                      style={{ '--sibling-index': idx + 1 } as CSSProperties}
                    >
                      <div className="reddit-card-meta">
                        <span>{post.site_name || 'reddit.com'}</span>
                        <span>{new Date(post.retrieved_at).toLocaleDateString()}</span>
                      </div>
                      <h3>{post.title}</h3>
                      {post.excerpt && <p className="excerpt-clamp">{post.excerpt}</p>}
                      <a className="text-link" href={post.source_url} target="_blank" rel="noreferrer">
                        Open original on Reddit <ArrowUpRight size={14} />
                      </a>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="external-note">
                  <span className="reddit-mark">r/</span>
                  <div>
                    <strong>No exact Reddit thread matched this hostel and college</strong>
                    <p>Open Reddit&apos;s public search to browse related conversations directly.</p>
                    <a className="text-link" href={`https://www.reddit.com/search/?q=${redditQuery}`} target="_blank" rel="noreferrer">
                      Search Reddit directly <ArrowUpRight size={14} />
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <p className="disclaimer">{disclaimer}</p>
      </div>
    </Shell>
  )
}

export function UserDashboard({
  listings,
  Shell,
  PageIntro,
  PropertyCard,
}: {
  listings: Property[]
  Shell: ({ children }: { children: React.ReactNode }) => React.ReactElement
  PageIntro: ({ kicker, title, sub }: { kicker: string; title: string; sub: string }) => React.ReactElement
  PropertyCard: ({ p }: { p: Property }) => React.ReactElement
}) {
  const { user } = useAuth()
  const [savedPropIds, setSavedPropIds] = useState<string[]>([])
  const [savedScanIds, setSavedScanIds] = useState<string[]>([])
  const [allScans, setAllScans] = useState<PublicScan[]>([])
  const [counts, setCounts] = useState({ checks: 0, chats: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      setError('')
      try {
        const scansData = await fetchPublicScans(30)
        if (active) setAllScans(scansData)

        if (supabase && user) {
          const [sp, ss, vr, cr] = await Promise.all([
            supabase.from('saved_properties').select('property_id'),
            supabase.from('saved_scans').select('scan_id'),
            supabase.from('verification_reports').select('id'),
            supabase.from('chat_requests').select('id'),
          ])
          if (!active) return
          if (!sp.error) setSavedPropIds((sp.data || []).map((x) => x.property_id))
          if (!ss.error) setSavedScanIds((ss.data || []).map((x) => x.scan_id))
          setCounts({ checks: vr.data?.length || 0, chats: cr.data?.length || 0 })
        } else {
          setSavedPropIds(getLocalIds('safestay:saved'))
          setSavedScanIds(getLocalIds(LOCAL_SAVED_SCANS_KEY))
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Could not load dashboard data.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [user?.id])

  const savedProps = listings.filter((p) => savedPropIds.includes(p.id))
  const savedScans = allScans.filter((s) => savedScanIds.includes(s.id))
  const recentPropIds = getLocalIds('safestay:recent')
  const recentProps = recentPropIds.map((id) => listings.find((p) => p.id === id)).filter((p): p is Property => Boolean(p))
  const recentScanIds = getLocalIds(LOCAL_RECENT_SCANS_KEY)
  const recentScans = recentScanIds.map((id) => allScans.find((s) => s.id === id)).filter((s): s is PublicScan => Boolean(s))
  const totalSaved = savedProps.length + savedScans.length

  return (
    <Shell>
      <div className="container page-container">
        <PageIntro
          kicker="Your SafeStay space"
          title="Your corner of the internet."
          sub="Keep your saved PG scans, shortlist, verification checks, and resident chats in one place."
        />

        <div className="dash-stats stagger-list">
          <div className="stagger-item" style={{ '--sibling-index': 1 } as CSSProperties}>
            <Bookmark />
            <strong>{totalSaved}</strong>
            <span>Saved stays &amp; scans</span>
          </div>
          <div className="stagger-item" style={{ '--sibling-index': 2 } as CSSProperties}>
            <Radar />
            <strong>{allScans.length}</strong>
            <span>Cached Delhi scans</span>
          </div>
          <div className="stagger-item" style={{ '--sibling-index': 3 } as CSSProperties}>
            <FileSearch />
            <strong>{counts.checks}</strong>
            <span>Check requests</span>
          </div>
          <div className="stagger-item" style={{ '--sibling-index': 4 } as CSSProperties}>
            <MessageCircle />
            <strong>{counts.chats}</strong>
            <span>Chat requests</span>
          </div>
        </div>

        {error && <div className="auth-notice">{error}</div>}

        <div className="section-heading compact-heading">
          <h2>Saved PG scans &amp; stays</h2>
          <Link className="text-link" to="/explore">
            Scan or explore more <ArrowRight size={15} />
          </Link>
        </div>

        {loading ? (
          <div className="empty-state compact">
            <Sparkles />
            <p>Loading your saved stays and scans…</p>
          </div>
        ) : totalSaved > 0 ? (
          <div className="property-grid">
            {savedScans.map((s) => (
              <ScanSummaryCard key={s.id} scan={s} />
            ))}
            {savedProps.map((p) => (
              <PropertyCard key={p.id} p={p} />
            ))}
          </div>
        ) : (
          <div className="empty-state compact">
            <Bookmark size={24} />
            <h3>No saved scans or stays yet</h3>
            <p>Search a Delhi PG or tap the heart icon on any scan or stay to keep it here.</p>
            <Link to="/explore" className="text-link">
              Find &amp; scan a stay <ArrowRight size={15} />
            </Link>
          </div>
        )}

        {(recentScans.length > 0 || recentProps.length > 0) && (
          <>
            <div className="section-heading compact-heading">
              <h2>Recently viewed</h2>
            </div>
            <div className="property-grid recent-grid">
              {recentScans.slice(0, 3).map((s) => (
                <ScanSummaryCard key={s.id} scan={s} />
              ))}
              {recentProps.slice(0, 3).map((p) => (
                <PropertyCard key={p.id} p={p} />
              ))}
            </div>
          </>
        )}

        {allScans.length > 0 && (
          <>
            <div className="section-heading compact-heading">
              <h2>Latest saved scans in Supabase</h2>
              <Link className="text-link" to="/explore">
                Run a new scan <ArrowRight size={15} />
              </Link>
            </div>
            <div className="property-grid">
              {allScans.slice(0, 6).map((s) => (
                <ScanSummaryCard key={s.id} scan={s} />
              ))}
            </div>
          </>
        )}

        <div className="dashboard-links">
          <Link to="/explore">
            <Radar /> Scan a PG <ArrowRight size={15} />
          </Link>
          <Link to="/chats">
            <MessageCircle /> My chats <ArrowRight size={15} />
          </Link>
          <Link to="/resident">
            <Users /> Resident corner <ArrowRight size={15} />
          </Link>
          <Link to="/inspection">
            <Image /> Photo inspection <ArrowRight size={15} />
          </Link>
          <Link to="/admin">
            <Shield /> Staff workspace <ArrowRight size={15} />
          </Link>
          <Link to="/privacy">
            <LockKeyhole /> Privacy settings <ArrowRight size={15} />
          </Link>
        </div>

        {!user && isSupabaseConfigured && (
          <div className="demo-note">
            Saved scans on this device use browser storage until you{' '}
            <Link className="text-link" to="/login">
              sign in
            </Link>{' '}
            to sync with your Supabase account.
          </div>
        )}
      </div>
    </Shell>
  )
}

export function DashboardScansSection() {
  const { user } = useAuth()
  const [savedScanIds, setSavedScanIds] = useState<string[]>([])
  const [allScans, setAllScans] = useState<PublicScan[]>([])
  const [loading, setLoading] = useState(isSupabaseConfigured)

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      try {
        const scansData = await fetchPublicScans(24)
        if (active) setAllScans(scansData)
        if (supabase && user) {
          const { data, error } = await supabase.from('saved_scans').select('scan_id')
          if (active && !error) setSavedScanIds((data || []).map((x) => x.scan_id))
        } else {
          setSavedScanIds(getLocalIds(LOCAL_SAVED_SCANS_KEY))
        }
      } catch {
        // Keep empty state gracefully if scan API is unreachable.
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [user?.id])

  const savedScans = allScans.filter((s) => savedScanIds.includes(s.id))
  const recentScans = getLocalIds(LOCAL_RECENT_SCANS_KEY)
    .map((id) => allScans.find((s) => s.id === id))
    .filter((s): s is PublicScan => Boolean(s))

  return (
    <>
      <div className="section-heading compact-heading">
        <h2>Saved &amp; researched stays</h2>
        <Link className="text-link" to="/explore">
          Check a PG <ArrowRight size={15} />
        </Link>
      </div>
      {loading ? (
        <div className="empty-state compact">
          <Sparkles />
          <p>Loading researched stays…</p>
        </div>
      ) : savedScans.length > 0 ? (
        <div className="property-grid">
          {savedScans.map((s) => (
            <ScanSummaryCard key={s.id} scan={s} />
          ))}
        </div>
      ) : allScans.length > 0 ? (
        <div className="property-grid">
          {allScans.slice(0, 6).map((s) => (
            <ScanSummaryCard key={s.id} scan={s} />
          ))}
        </div>
      ) : (
        <div className="empty-state compact">
          <Compass size={22} />
          <h3>No researched stays saved yet</h3>
          <p>Look up any PG or hostel on Explore to keep its fee breakdown, paperwork clues, and student notes here.</p>
          <Link to="/explore" className="text-link">
            Explore stays <ArrowRight size={15} />
          </Link>
        </div>
      )}
      {recentScans.length > 0 && savedScans.length > 0 && (
        <>
          <div className="section-heading compact-heading">
            <h2>Recently checked hostels</h2>
          </div>
          <div className="property-grid recent-grid">
            {recentScans.slice(0, 3).map((s) => (
              <ScanSummaryCard key={s.id} scan={s} />
            ))}
          </div>
        </>
      )}
    </>
  )
}
