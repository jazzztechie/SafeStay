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
}

export type HostelImage = {
  url: string
  source_url: string
  source_type: string
  site_name: string
  caption: string
}

export type ScanAnalysis = {
  stage?: string
  official_identity?: {
    official_name?: string
    address?: string
    management?: string
  }
  overview_summary?: string
  safety_checks?: SafetyCheckItem[]
  pg_details?: {
    accommodation_type?: string
    rent_display?: string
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
    field_sources?: { label: string; source_url: string; site_name: string }[]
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
  const matches = clean.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g)
  return (matches || [clean]).map((s) => s.trim()).filter(Boolean)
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
  const baseTarget = scan.property_id ? `/property/${scan.property_id}` : `/scan/${scan.id}`
  const target = !scan.property_id && defaultTab ? `${baseTarget}?tab=${encodeURIComponent(defaultTab)}` : baseTarget
  const typeLine = [pg?.accommodation_type || 'PG / Hostel', (pg?.room_sharing || []).join(', ')].filter(Boolean).join(' · ')
  const rentLine =
    pg?.rent_display && pg.rent_display !== 'Not published in fetched pages'
      ? pg.rent_display
      : 'Check fee breakdown inside'
  const foodCoolingLine = [
    pg?.ac_availability && pg.ac_availability !== 'Not specified in fetched pages' ? pg.ac_availability : 'Cooling not specified',
    pg?.food_and_meals?.length ? pg.food_and_meals.slice(0, 2).join(', ') : 'Mess info inside',
  ].join(' · ')

  return (
    <article className="scan-summary-card">
      <div className="scan-summary-top">
        <div>
          <span className="scan-chip">
            <Radar size={13} /> Cached scan · {new Date(scan.started_at).toLocaleDateString()}
          </span>
          <h3>
            <Link to={target}>{scan.analysis?.official_identity?.official_name || scan.search_name}</Link>
          </h3>
          <p className="location">
            {scan.search_locality || 'Delhi'}
            {scan.search_city ? `, ${scan.search_city}` : ''}
          </p>
        </div>
        <button
          type="button"
          className={`save-button static-save ${saved ? 'is-saved' : ''}`}
          aria-label={saved ? 'Remove saved scan' : 'Save scan to dashboard'}
          onClick={() => void toggle()}
        >
          <Heart size={16} fill={saved ? 'currentColor' : 'none'} />
        </button>
      </div>

      <dl className="scan-card-facts">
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
          <dt>Verified web trail</dt>
          <dd>
            {scan.documents_found} PDFs · {redditCount} Reddit threads · {scan.sources_found} sources
          </dd>
        </div>
      </dl>

      <div className="card-bottom">
        <span className="evidence-label">
          <span className="dot dot-green" /> 180-day cache
        </span>
        <Link className="button button-dark button-small" to={target}>
          View Full Details <ArrowRight size={14} />
        </Link>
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
    setStatusMessage(`Searching PGs near ${targetLocality}, ${targetCity} via TinyFish…`)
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
          ? `Found ${count} nearby PG/hostel lead(s) in ${targetLocality}. Pick one to run or open its live scan.`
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
      setStatusMessage('Enter the PG or hostel name (at least 2 characters) to run a full scan.')
      return
    }
    setBusy(true)
    setStatusMessage(`Opening live scan & analysis for "${cleanName}"…`)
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
      if (!res.ok) throw new Error(body.detail || 'Could not start TinyFish scan.')
      const scanId = body.scan?.id
      if (!scanId) throw new Error('Scan identifier missing.')
      onScanStarted?.()
      const destTab = mode === 'paperwork' ? '?tab=' + encodeURIComponent('Official PDFs') : mode === 'reddit' ? '?tab=Reddit' : ''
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
        ? 'Check Reddit threads & web sources'
        : 'Scan any PG/hostel or search nearby stays'
  const modeSub =
    mode === 'paperwork'
      ? 'Type any PG, hostel, or college hostel name to check Fire NOC, MCD approvals, disclosures, court checks, and official PDFs.'
      : mode === 'reddit'
        ? 'Type any college, hostel, or PG name to pull filtered Reddit discussions, student fee quotes, and verified web sources.'
        : 'Enter a hostel/PG name to stream official records, fees, food details, reviews, Reddit student quotes, and hostel photos—or detect your location for nearby Delhi PGs.'
  const submitLabel =
    mode === 'paperwork' ? 'Check paperwork' : mode === 'reddit' ? 'Check Reddit & sources' : 'Scan & analyze PG'

  return (
    <section className="tinyfish-search-box" aria-labelledby={formTitleId}>
      <div className="tinyfish-search-header">
        <div>
          <span className="eyebrow">Delhi-first · TinyFish + Gemini live scan · 180-day cache</span>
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
            <label htmlFor={nameId}>PG or hostel name (for full scan)</label>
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
            <label htmlFor={localityId}>Delhi locality / college area</label>
            <input
              id={localityId}
              name="locality"
              type="text"
              value={locality}
              onChange={(e) => setLocality(e.target.value)}
              placeholder="e.g. Janakpuri, North Campus, Laxmi Nagar"
              enterKeyHint="next"
            />
          </div>

          <div className="tinyfish-field">
            <label htmlFor={cityId}>City</label>
            <input id={cityId} name="city" type="text" value={city} onChange={(e) => setCity(e.target.value)} enterKeyHint="done" />
          </div>

          <div className="tinyfish-actions">
            <button className="button button-dark" type="submit" disabled={busy}>
              <Radar size={15} /> {busy ? 'Launching live scan…' : submitLabel}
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
          <h3>Already cached in {locality} (instant load)</h3>
          <div className="property-grid">
            {cachedAreaScans.map((s) => (
              <ScanSummaryCard key={s.id} scan={s} />
            ))}
          </div>
        </div>
      )}

      {nearby.length > 0 && (
        <div className="nearby-results-block">
          <h3>Nearby Delhi PG &amp; hostel leads in {locality}</h3>
          <div className="nearby-grid stagger-list">
            {nearby.map((c, idx) => (
              <article className="nearby-card stagger-item" key={c.source_url} style={{ '--sibling-index': idx + 1 } as CSSProperties}>
                <small>{c.site_name}</small>
                <h4>{c.name}</h4>
                <p>{c.snippet || c.title}</p>
                <div className="nearby-card-actions">
                  {c.cached_scan_id ? (
                    <Link className="button button-dark button-small" to={`/scan/${c.cached_scan_id}`}>
                      Open cached analysis ({c.cached_sources}) <ArrowRight size={14} />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="button button-dark button-small"
                      disabled={busy}
                      onClick={() => void launchFullScan(c.name, c.locality, c.city)}
                    >
                      Run full scan <ArrowRight size={14} />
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

const SCAN_THEATER_SENTENCES: { topic: string; text: string }[] = [
  { topic: 'Official PDFs', text: 'Searching college portals and Delhi agencies for official hostel brochures and safety PDFs…' },
  { topic: 'Fee Hunt', text: 'Checking official fee schedules for annual room rent, caution deposit, and mess charges…' },
  { topic: 'Fee Hunt', text: 'Cross-checking Reddit student discussions in case semester fees aren’t listed on the brochure…' },
  { topic: 'Comparing Stays', text: 'Comparing single, double, and triple room options along with AC and cooler policies…' },
  { topic: 'Reddit Quotes', text: 'Reading full Reddit comment threads to pull real student quotes about daily hostel life…' },
  { topic: 'Campus Filter', text: 'Filtering out similarly named hostels at other colleges so your report stays 100% accurate…' },
  { topic: 'Building & Safety', text: 'Checking leads for Delhi Fire Service NOC, sanctioned building plans, and occupancy records…' },
  { topic: 'Food & Mess', text: 'Scanning mess reviews and dining rules to compare promised meals against student feedback…' },
  { topic: 'Rules & Curfew', text: 'Extracting gate timings, night roll-call rules, biometric security, and warden policies…' },
  { topic: 'Reviews Check', text: 'Comparing student review ratings across Shiksha, Collegedunia, and Justdial…' },
  { topic: 'Real Photos', text: 'Collecting verified campus and building photos from non-Reddit property and college pages…' },
  { topic: 'Final Report', text: 'Organizing verified fees, quoted Reddit takeaways, PDFs, and data gaps into one report…' },
]

const SCAN_TOPICS = ['All', 'Official PDFs', 'Fee Hunt', 'Reddit Quotes', 'Building & Safety', 'Real Photos'] as const

const THEATER_BUILDINGS = [
  { label: 'Official PDFs', sub: 'Brochure & Fire NOC', delay: '0s' },
  { label: 'Hostel Block', sub: 'Rooms & AC check', delay: '0.7s' },
  { label: 'Mess & Hygiene', sub: 'Food & fees check', delay: '1.4s' },
  { label: 'Reddit Threads', sub: 'Student fee quotes', delay: '2.1s' },
  { label: 'Campus Gallery', sub: 'Non-Reddit photos', delay: '2.8s' },
]

function LiveScanTheater({
  scan,
  elapsedSec,
  paused,
  onTogglePause,
}: {
  scan: PublicScan
  elapsedSec: number
  paused: boolean
  onTogglePause: () => void
}) {
  const stage = scan.analysis?.stage || 'searching'
  const [sentenceIdx, setSentenceIdx] = useState(0)
  const [activeTopic, setActiveTopic] = useState<string>('All')
  const [activeBuilding, setActiveBuilding] = useState<number>(0)

  const filteredSentences = useMemo(() => {
    if (activeTopic === 'All') return SCAN_THEATER_SENTENCES
    const matches = SCAN_THEATER_SENTENCES.filter((s) =>
      s.topic.toLowerCase().includes(activeTopic.split(' ')[0].toLowerCase()),
    )
    return matches.length ? matches : SCAN_THEATER_SENTENCES
  }, [activeTopic])

  useEffect(() => {
    setSentenceIdx(0)
  }, [activeTopic])

  useEffect(() => {
    if (paused) return
    const timer = window.setInterval(() => {
      setSentenceIdx((prev) => (prev + 1) % filteredSentences.length)
      setActiveBuilding((prev) => (prev + 1) % THEATER_BUILDINGS.length)
    }, 4500)
    return () => window.clearInterval(timer)
  }, [paused, filteredSentences.length])

  const steps = [
    { id: 'searching', label: 'Searching official PDFs, fees & Reddit', done: scan.sources_found > 0 || stage !== 'searching' },
    { id: 'fetching', label: 'Reading full pages, PDFs & student comments', done: stage === 'analyzing' || stage === 'complete' },
    { id: 'analyzing', label: 'Structuring analysis & quotes with Gemini', done: stage === 'complete' || scan.status !== 'running' },
  ]
  const redditCount = scan.analysis?.reddit_summary?.items?.length || 0
  const photoCount = (scan.analysis?.hostel_images || []).filter(isNonRedditPhoto).length
  const currentSentence = filteredSentences[sentenceIdx % filteredSentences.length] || SCAN_THEATER_SENTENCES[0]

  return (
    <section className={`live-scan-theater ${paused ? 'motion-paused' : ''}`} aria-live="polite">
      <div className="live-scan-top">
        <div className="live-scan-radar">
          <span className="radar-beacon" aria-hidden="true">
            <Radar size={20} />
          </span>
          <div>
            <strong>Scanning {scan.search_name} · {elapsedSec}s elapsed</strong>
            <small>TinyFish checks official sites first, then reads Reddit discussions for student-reported fees and quotes.</small>
          </div>
        </div>
        <div className="theater-top-actions">
          <button
            type="button"
            className="button button-outline button-small"
            onClick={() => {
              setSentenceIdx((prev) => (prev + 1) % filteredSentences.length)
              setActiveBuilding((prev) => (prev + 1) % THEATER_BUILDINGS.length)
            }}
          >
            Next step <ChevronRight size={14} />
          </button>
          <button type="button" className="button button-outline button-small" onClick={onTogglePause}>
            {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? 'Resume' : 'Pause animation'}
          </button>
        </div>
      </div>

      <div className="hostel-skyline-stage" aria-label="Interactive hostel scanning visualizer">
        <div className="skyline-grid">
          {THEATER_BUILDINGS.map((b, idx) => {
            const isHighlighted = idx === activeBuilding
            return (
              <button
                key={b.label}
                type="button"
                className={`skyline-building ${isHighlighted ? 'is-active' : ''}`}
                style={{ '--b-delay': b.delay, '--sibling-index': idx + 1 } as CSSProperties}
                onClick={() => {
                  setActiveBuilding(idx)
                  setActiveTopic(
                    idx === 0
                      ? 'Official PDFs'
                      : idx === 2
                        ? 'Fee Hunt'
                        : idx === 3
                          ? 'Reddit Quotes'
                          : idx === 4
                            ? 'Real Photos'
                            : 'Building & Safety',
                  )
                }}
              >
                <div className="building-silhouette" aria-hidden="true">
                  <Building2 size={22} />
                  <div className="building-windows">
                    <span />
                    <span />
                    <span />
                    <span />
                  </div>
                </div>
                <strong>{b.label}</strong>
                <small>{b.sub}</small>
              </button>
            )
          })}
        </div>

        <div className="theater-sentence-banner" key={currentSentence.text}>
          <span className="theater-topic-badge">{currentSentence.topic}</span>
          <p className="theater-rotating-text">{currentSentence.text}</p>
        </div>
      </div>

      <div className="theater-topic-pills" role="group" aria-label="Filter what to inspect while scanning">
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

      <div className="live-counters">
        <span><strong>{scan.sources_found}</strong> sources queued</span>
        <span><strong>{scan.documents_found}</strong> PDFs spotted</span>
        <span><strong>{redditCount}</strong> Reddit threads</span>
        <span><strong>{photoCount}</strong> real photos</span>
      </div>
    </section>
  )
}

function isNonRedditPhoto(img: HostelImage): boolean {
  if (img.source_type === 'reddit') return false
  const u = (img.url || '').toLowerCase()
  return !u.includes('reddit.com') && !u.includes('redd.it') && !u.includes('redditmedia.com') && !u.includes('imgur.com')
}

export function HostelGallery({ images }: { images?: HostelImage[] }) {
  const cleanImages = (images || []).filter(isNonRedditPhoto)
  if (cleanImages.length === 0) {
    return (
      <div className="empty-state compact">
        <Image size={22} />
        <h3>No verified hostel or campus photos extracted yet</h3>
        <p>Only clean non-Reddit images from official college sites and listing portals appear here.</p>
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
            <img src={img.url} alt={img.caption || 'Hostel photo'} loading="lazy" />
          </a>
          <figcaption>
            <span className="photo-origin-pill">{img.site_name || 'Verified web photo'}</span>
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
}: {
  analysis?: ScanAnalysis
  paused?: boolean
}) {
  if (!analysis || (!analysis.overview_summary && !analysis.pg_details && !analysis.safety_checks?.length)) {
    return (
      <div className="empty-state compact">
        <FileSearch size={24} />
        <h3>No structured analysis saved yet</h3>
        <p>Run a TinyFish scan to generate structured PG details, official record checks, and data gaps.</p>
      </div>
    )
  }

  const identity = analysis.official_identity
  const pg = analysis.pg_details
  const checks = analysis.safety_checks || []
  const gaps = analysis.data_gaps || []
  const images = (analysis.hostel_images || []).filter(isNonRedditPhoto)
  const studentQuotes = analysis.reddit_summary?.student_quotes || []

  return (
    <div className="analysis-stack">
      {identity?.official_name && (
        <div className="identity-banner reveal-card">
          <div>
            <small>Identified official name &amp; address</small>
            <strong>{identity.official_name}</strong>
            {identity.address && <p>{identity.address}</p>}
            {identity.management && <span className="identity-mgmt">Managed by {identity.management}</span>}
          </div>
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
              ['Type', pg.accommodation_type || 'PG / Hostel'],
              ['Rent & fees', pg.rent_display || 'Not published online'],
              ['AC / Cooling', pg.ac_availability || 'Not specified'],
              ['Room sharing', pg.room_sharing?.length ? pg.room_sharing.join(', ') : 'Not specified'],
              ['Building & scale', pg.building_and_scale?.length ? pg.building_and_scale.join(' · ') : 'Not stated online'],
              ['Food & mess', pg.food_and_meals?.length ? pg.food_and_meals.join(', ') : 'Not published online'],
            ].map(([label, val], idx) => (
              <div className="pg-fact stagger-item" key={label} style={{ '--sibling-index': idx + 1 } as CSSProperties}>
                <small>{label}</small>
                <strong>{val}</strong>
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
              <small>Detail sources:</small>
              {pg.field_sources.map((f) => (
                <a key={f.source_url + f.label} className="text-link" href={f.source_url} target="_blank" rel="noreferrer">
                  {f.site_name || f.label} <ArrowUpRight size={13} />
                </a>
              ))}
            </div>
          )}
        </section>
      )}

      {studentQuotes.length > 0 && (
        <section className="analysis-section reveal-card">
          <h3>What students say on Reddit ({studentQuotes.length})</h3>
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

  const reviewItems =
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

  const ratings = analysis?.reviews_summary?.rating_mentions || []
  const consensus = analysis?.reviews_summary?.consensus_summary
  const pros = analysis?.reviews_summary?.pros || []
  const cons = analysis?.reviews_summary?.cons || []

  return (
    <div className="tab-panel">
      <span className="eyebrow">Public ratings &amp; review sites</span>
      <h2>Online reviews</h2>
      <p>
        Synthesized from public student review portals via TinyFish &amp; Gemini. Google reviews open directly on Google
        Maps.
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

const SCAN_TABS = ['Analysis', 'Official PDFs', 'Photos', 'Reviews', 'Reddit', 'All Sources'] as const
export type ScanTab = (typeof SCAN_TABS)[number]

export function ScanReportPage({
  Shell,
}: {
  Shell: ({ children }: { children: React.ReactNode }) => React.ReactElement
}) {
  const { scanId = '' } = useParams()
  const location = useLocation()
  const requestedTab = new URLSearchParams(location.search).get('tab') as ScanTab | null
  const [scan, setScan] = useState<PublicScan | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<ScanTab>(requestedTab && SCAN_TABS.includes(requestedTab) ? requestedTab : 'Analysis')
  const [paused, setPaused] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [sourceFilter, setSourceFilter] = useState<string>('all')
  const [previewDocId, setPreviewDocId] = useState<string | null>(null)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const { saved, toggle } = useSavedScanState(scanId)

  useEffect(() => {
    if (requestedTab && SCAN_TABS.includes(requestedTab)) setTab(requestedTab)
  }, [requestedTab])

  useEffect(() => {
    if (!scanId) return
    rememberRecentScan(scanId)
    let active = true
    let timer: number | undefined

    async function load() {
      try {
        const res = await fetch(`${apiBase}/api/sources/public-scan/${encodeURIComponent(scanId)}`)
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.detail || 'Could not load scan results.')
        if (!active) return
        setScan(body)
        setLoading(false)
        if (body.status === 'running') {
          timer = window.setTimeout(() => void load(), 1500)
        }
      } catch (err) {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Scan unavailable.')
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
          <div className="empty-state">
            <Sparkles />
            <h3>Connecting to TinyFish live scan…</h3>
          </div>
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
            <h2>Scan unavailable</h2>
            <p>{error || 'We could not find that scan.'}</p>
            <Link className="text-link" to="/explore">
              Back to search <ArrowRight size={14} />
            </Link>
          </div>
        </div>
      </Shell>
    )
  }

  const sources = scan.sources || []
  const documents = scan.documents || []
  const redditSources = sources.filter((s) => s.source_type === 'reddit')
  const nonRedditSources = sources.filter((s) => s.source_type !== 'reddit')
  const filteredAllSources =
    sourceFilter === 'all' ? nonRedditSources : nonRedditSources.filter((s) => s.source_type === sourceFilter)
  const images = (scan.analysis?.hostel_images || []).filter(isNonRedditPhoto)
  const studentQuotes = scan.analysis?.reddit_summary?.student_quotes || []
  const pg = scan.analysis?.pg_details
  const displayName = scan.analysis?.official_identity?.official_name || scan.search_name
  const redditQuery = encodeURIComponent(`"${scan.search_name}" hostel OR PG`)

  return (
    <Shell>
      <div className="container page-container detail-page">
        <Link to="/explore" className="back-link">
          <ArrowLeft size={15} /> Back to search &amp; discovery
        </Link>

        <div className="detail-heading">
          <div>
            <div className="eyebrow">
              {scan.search_locality ? `${scan.search_locality} · ` : ''}
              {scan.search_city} · TinyFish + Gemini ({scan.status})
            </div>
            <h1>{displayName}</h1>
            <p>
              {pg?.accommodation_type || 'PG / Hostel'} <span>·</span>{' '}
              {pg?.ac_availability || 'Analyzing room details'} <span>·</span> {scan.sources_found} source(s) &amp;{' '}
              {scan.documents_found} PDF link(s)
            </p>
          </div>
          <div className="scan-header-actions">
            <div className="detail-price">
              <strong>{pg?.rent_display && pg.rent_display !== 'Not published in fetched pages' ? pg.rent_display : 'Checking rent…'}</strong>
              <span>{pg?.rent_values?.length ? 'extracted fees' : 'confirm with operator'}</span>
            </div>
            <div className="scan-button-row">
              <button type="button" className="button button-outline button-small" onClick={() => setPaused((p) => !p)}>
                {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? 'Resume reveal' : 'Show all / Pause'}
              </button>
              <button type="button" className="button button-outline button-small" onClick={() => void toggle()}>
                <Heart size={15} fill={saved ? 'currentColor' : 'none'} /> {saved ? 'Saved' : 'Save scan'}
              </button>
            </div>
          </div>
        </div>

        {scan.status === 'running' && (
          <LiveScanTheater
            scan={scan}
            elapsedSec={elapsedSec}
            paused={paused}
            onTogglePause={() => setPaused((p) => !p)}
          />
        )}

        <div className="detail-tabs scan-tablist" role="tablist" aria-label="Scan report sections">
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
                {t === 'Official PDFs' && documents.length > 0 ? ` (${documents.length})` : ''}
                {t === 'Photos' && images.length > 0 ? ` (${images.length})` : ''}
                {t === 'Reddit' && redditSources.length > 0 ? ` (${redditSources.length})` : ''}
              </button>
            )
          })}
        </div>

        <div role="tabpanel" aria-labelledby={`scan-tab-${SCAN_TABS.indexOf(tab)}`}>
          {tab === 'Analysis' && <AnalysisBreakdown analysis={scan.analysis} paused={paused} />}

          {tab === 'Official PDFs' && (
            <div className="tab-panel">
              <div className="clean-tab-header">
                <div>
                  <span className="eyebrow">Public records &amp; PDFs</span>
                  <h2>Official documents ({documents.length})</h2>
                </div>
                <small>Verified links extracted by TinyFish. Open any PDF in a new tab or toggle a quick inline check.</small>
              </div>
              {documents.length > 0 ? (
                <div className="source-document-grid stagger-list">
                  {documents.map((doc, idx) => {
                    const showPreview = previewDocId === doc.id
                    return (
                      <article
                        className="source-document clean-doc-card stagger-item"
                        key={doc.id}
                        style={{ '--sibling-index': idx + 1 } as CSSProperties}
                      >
                        <div className="doc-card-top">
                          <span className="source-kind">{doc.document_type}</span>
                          <small>{new Date(doc.retrieved_at).toLocaleDateString()}</small>
                        </div>
                        <h4 className="doc-title-clamp">{doc.title}</h4>
                        <div className="doc-card-actions">
                          <a className="button button-dark button-small" href={doc.document_url} target="_blank" rel="noreferrer">
                            Open PDF <ArrowUpRight size={13} />
                          </a>
                          <a className="text-link" href={doc.source_url} target="_blank" rel="noreferrer">
                            Source page <ArrowUpRight size={13} />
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
              ) : (
                <div className="empty-state compact">
                  <FileText size={22} />
                  <h3>No public PDFs indexed for this search</h3>
                  <p>Check the Delhi official portals directly (MCD, Delhi Fire Service, DORIS, eCourts).</p>
                </div>
              )}
            </div>
          )}

          {tab === 'Photos' && (
            <div className="tab-panel">
              <div className="clean-tab-header">
                <div>
                  <span className="eyebrow">Campus &amp; hostel images</span>
                  <h2>Verified hostel photos ({images.length})</h2>
                </div>
                <small>Pulled from college portals and property pages (Reddit images excluded to avoid memes).</small>
              </div>
              <HostelGallery images={images} />
            </div>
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
                  <span className="eyebrow">Filtered campus Reddit discussions</span>
                  <h2>What students say on Reddit ({redditSources.length})</h2>
                </div>
                <small>Cross-checked for exact college identity; comments parsed for real fees and day-to-day reality.</small>
              </div>

              {scan.analysis?.reddit_summary?.consensus_summary && (
                <div className="summary-box reveal-card">
                  <strong>Reddit student takeaway</strong>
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
                  <h3>Direct student quotes &amp; fee notes</h3>
                  <div className="student-quotes-grid stagger-list">
                    {studentQuotes.map((q, idx) => (
                      <blockquote
                        className="student-quote-card stagger-item"
                        key={`${q.quote.slice(0, 32)}-${idx}`}
                        style={{ '--sibling-index': idx + 1 } as CSSProperties}
                      >
                        <div className="quote-card-head">
                          <span className="quote-topic-pill">{q.topic || 'Student quote'}</span>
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
                      className="source-card clean-reddit-card stagger-item"
                      key={post.id}
                      style={{ '--sibling-index': idx + 1 } as CSSProperties}
                    >
                      <div className="reddit-card-meta">
                        <span className="source-kind">{post.site_name || 'reddit.com'}</span>
                        <span>{new Date(post.retrieved_at).toLocaleDateString()}</span>
                      </div>
                      <h4>{post.title}</h4>
                      {post.excerpt && <p className="excerpt-clamp">{post.excerpt}</p>}
                      <a className="text-link" href={post.source_url} target="_blank" rel="noreferrer">
                        Open Reddit discussion <ArrowUpRight size={14} />
                      </a>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="external-note">
                  <span className="reddit-mark">r/</span>
                  <div>
                    <strong>No exact Reddit thread matched this hostel and institute</strong>
                    <p>Open Reddit&apos;s public search to check broader threads manually.</p>
                    <a className="text-link" href={`https://www.reddit.com/search/?q=${redditQuery}`} target="_blank" rel="noreferrer">
                      Search Reddit directly <ArrowUpRight size={14} />
                    </a>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'All Sources' && (
            <div className="tab-panel">
              <div className="clean-tab-header">
                <div>
                  <span className="eyebrow">Saved in Supabase (180-day cache)</span>
                  <h2>Verified web sources ({filteredAllSources.length})</h2>
                </div>
                <div className="theater-topic-pills" role="group" aria-label="Filter web sources by type">
                  {[
                    ['all', 'All'],
                    ['official', 'Official'],
                    ['property_site', 'Property'],
                    ['review_platform', 'Reviews'],
                    ['other', 'Other'],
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
              </div>
              {filteredAllSources.length > 0 ? (
                <div className="source-card-grid stagger-list">
                  {filteredAllSources.map((item, idx) => (
                    <article
                      className="source-card stagger-item"
                      key={item.id}
                      style={{ '--sibling-index': idx + 1 } as CSSProperties}
                    >
                      <small className="source-kind">{item.source_type.replace('_', ' ')}</small>
                      <h4>{item.title}</h4>
                      <span className="source-domain">
                        {item.site_name} · {new Date(item.retrieved_at).toLocaleDateString()}
                      </span>
                      <p className="excerpt-clamp">{item.excerpt || 'Open the original web page for full details.'}</p>
                      <a className="text-link" href={item.source_url} target="_blank" rel="noreferrer">
                        Open original source <ArrowUpRight size={14} />
                      </a>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="empty-state compact">
                  <FileSearch size={22} />
                  <h3>No web pages match this source filter</h3>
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
        <h2>Saved &amp; cached PG web scans</h2>
        <Link className="text-link" to="/explore">
          Scan a PG <ArrowRight size={15} />
        </Link>
      </div>
      {loading ? (
        <div className="empty-state compact">
          <Sparkles />
          <p>Loading TinyFish web scans…</p>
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
          <Radar size={22} />
          <h3>No PG web scans cached yet</h3>
          <p>Run a TinyFish scan on Explore to save official PDFs, fee breakdowns, and Reddit threads in Supabase.</p>
          <Link to="/explore" className="text-link">
            Open Explore &amp; Scan <ArrowRight size={15} />
          </Link>
        </div>
      )}
      {recentScans.length > 0 && savedScans.length > 0 && (
        <>
          <div className="section-heading compact-heading">
            <h2>Recently viewed web scans</h2>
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
