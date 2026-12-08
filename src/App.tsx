import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Bookmark, Building2, Check, ChevronDown, CircleHelp, ClipboardCheck, FileSearch, FileText, Heart, Home, Image, LockKeyhole, Menu, MessageCircle, Quote, Search, Shield, ShieldCheck, SlidersHorizontal, Sparkles, Users, X } from 'lucide-react'
import { disclaimer, type Property } from './data'
import { formatShortFee, invalidatePropertiesCache, isValidFeeText, useProperties } from './lib/useProperties'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import { useAuth } from './lib/AuthContext'
import {
  AnalysisBreakdown,
  DashboardScansSection,
  fetchPublicScans,
  getCuratedDocuments,
  getCuratedSources,
  HostelGallery,
  isOfficialHostelPhoto,
  ReviewsTabContent,
  ScanReportPage,
  ScanSearchPanel,
  ScanSummaryCard,
  SentenceTypewriter,
  type HostelImage,
  type PublicScan,
  type ScanAnalysis,
  type ScanDocument,
  type ScanSource,
} from './components/ScanViews'
import './inspection.css'

const nav = [{to:'/explore',label:'Find a stay'}, {to:'/verify',label:'Check a PG'}, {to:'/community',label:'Ask residents'}, {to:'/dashboard',label:'My corner'}]
const base=(import.meta.env.VITE_API_URL||'http://localhost:8000').replace(/\/$/,'')
const money = (n:number) => `₹${n.toLocaleString('en-IN')}`
const savedIds = () => { try { return JSON.parse(localStorage.getItem('safestay:saved') || '[]') as string[] } catch { return [] } }
type PropertyScanBundle = { analysis?: ScanAnalysis; documents?: ScanDocument[]; sources?: ScanSource[]; google_maps_url?: string }
const propertyBundleCache = new Map<string, PropertyScanBundle>()
const propertyBundleInflight = new Map<string, Promise<PropertyScanBundle | null>>()

function getCachedPropertyBundle(propertyId: string): Promise<PropertyScanBundle | null> {
  if (!isSupabaseConfigured) return Promise.resolve(null)
  const cached = propertyBundleCache.get(propertyId)
  if (cached) return Promise.resolve(cached)
  const existing = propertyBundleInflight.get(propertyId)
  if (existing) return existing
  const req = fetch(base + '/api/sources/property/' + encodeURIComponent(propertyId))
    .then(async (r) => {
      const b = await r.json().catch(() => ({}))
      if (!r.ok) return null
      propertyBundleCache.set(propertyId, b)
      return b as PropertyScanBundle
    })
    .catch(() => null)
    .finally(() => {
      propertyBundleInflight.delete(propertyId)
    })
  propertyBundleInflight.set(propertyId, req)
  return req
}

function Header() {
  const [open,setOpen]=useState(false)
  const {user,signOut}=useAuth()
  return <header className="topbar"><div className="container nav-wrap"><Link to="/" className="brand"><span className="brand-mark"><Home size={18}/></span> safe<span>stay</span></Link><nav className={open?'main-nav open':'main-nav'}>{nav.map(n=><NavLink key={n.to} to={n.to} onClick={()=>setOpen(false)}>{n.label}</NavLink>)}</nav><div className="nav-actions">{user?<><Link className="nav-login" to="/dashboard">{user.email?.split('@')[0]||'My account'}</Link><button className="button button-dark button-small" onClick={()=>void signOut()}>Log out</button></>:<><Link className="nav-login" to="/login">Log in</Link><Link className="button button-dark button-small" to="/register">Get started <ArrowRight size={15}/></Link></>}</div><button className="icon-button mobile-menu" aria-label="Open menu" onClick={()=>setOpen(!open)}>{open?<X/>:<Menu/>}</button></div></header>
}function Footer(){return <footer className="footer"><div className="container"><div className="footer-top"><div><Link to="/" className="brand"><span className="brand-mark"><Home size={18}/></span> safe<span>stay</span></Link><p>Find your home base. Keep your receipts.</p></div><div className="footer-links"><Link to="/about">About</Link><Link to="/contact">Contact</Link><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link></div></div><div className="footer-bottom"><span>© 2026 SafeStay</span><span>Helpful context, never a safety certification.</span></div></div></footer>}function Shell({children}:{children:ReactNode}){return <><Header/><main>{children}</main><Footer/></>}
function PropertyCard({p}:{p:Property}) {

  const {user}=useAuth()
  const [saved,setSaved]=useState(()=>savedIds().includes(p.id))
  useEffect(()=>{if(!supabase||!user)return;let active=true;supabase.from('saved_properties').select('property_id').eq('property_id',p.id).maybeSingle().then(({data})=>{if(active)setSaved(Boolean(data))});return()=>{active=false}},[p.id,user?.id])
  async function toggle(){
    if(supabase&&user){const result=saved?await supabase.from('saved_properties').delete().eq('property_id',p.id):await supabase.from('saved_properties').insert({property_id:p.id});if(result.error)return}
    else{const ids=savedIds();const next=saved?ids.filter(x=>x!==p.id):[...ids,p.id];localStorage.setItem('safestay:saved',JSON.stringify(next))}
    setSaved(!saved)
  }
  const shortFee=formatShortFee(p.feeSummary)
  return <article className="property-card"><div className="property-image-wrap"><Link to={'/property/'+p.id}>{p.image?<img className="property-image" src={p.image} alt={p.name+' property photo'} loading="lazy"/>:<div className="property-placeholder"><Building2 size={30}/><span>Room photo coming soon</span></div>}</Link><button className={'save-button '+(saved?'is-saved':'')} aria-label={saved?'Remove saved stay':'Save stay'} onClick={()=>void toggle()}><Heart size={17} fill={saved?'currentColor':'none'}/></button><span className="image-tag">{p.type}</span></div><div className="property-content"><div className="property-title-row"><Link to={'/property/'+p.id}><h3>{p.name}</h3></Link><span className="price">{p.rent?money(p.rent):(shortFee||'Ask for fees')}<small>{p.rent?' / mo':''}</small></span></div><p className="location">{p.locality}, {p.city} <span>·</span> near {p.college}</p><p className="property-note">{p.note}</p><div className="amenity-row">{p.amenities.slice(0,3).map(a=><span key={a}>{a}</span>)}</div><div className="card-bottom"><span className="evidence-label"><span className="dot dot-amber"/>{isSupabaseConfigured?'Review available':'Preview listing'}</span><Link className="text-link" to={'/property/'+p.id}>See the details <ArrowRight size={14}/></Link></div></div></article>
}function HomePage(){const [q,setQ]=useState('');const go=useNavigate();const {properties:listings,loading,error,isPreview}=useProperties();const [recentScans,setRecentScans]=useState<PublicScan[]>([]);useEffect(()=>{if(!isSupabaseConfigured)return;let active=true;fetchPublicScans(3).then(d=>{if(active)setRecentScans(d)}).catch(()=>{});return()=>{active=false}},[]);const unlinkedScans=useMemo(()=>recentScans.filter(s=>!s.property_id||!listings.some(p=>p.id===s.property_id)),[recentScans,listings]);return <Shell><section className="hero"><div className="hero-grid container"><div className="hero-copy"><div className="eyebrow"><span className="eyebrow-line"/>PG hunting, with the plot twist removed</div><h1>Your next PG?<br/><em>Let's make it</em><br/>a good one.</h1><p>Find your home base, check the details behind the listing, and hear from people who know the place.</p><form className="search-box" onSubmit={e=>{e.preventDefault();go(`/explore?q=${encodeURIComponent(q)}`)}}><Search size={19}/><input value={q} onChange={e=>setQ(e.target.value)} placeholder="City, college, area or PG name"/><button className="button button-dark" type="submit">Find my stay <ArrowRight size={16}/></button></form><div className="hero-note"><ShieldCheck size={15}/> Real context. Clear sources. Your call.</div></div><div className="hero-visual"><div className="hero-photo"><img src="https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1200&q=90" alt="Sunlit shared accommodation lounge"/><div className="photo-caption"><span className="caption-icon"><Building2 size={17}/></span><span><strong>Your next home base energy</strong><small>Room vibes are one part of the picture.</small></span></div></div><div className="floating-note"><span className="note-icon"><FileSearch size={17}/></span><div><strong>Listing looks cute. Now check it.</strong><small>Records · photos · resident stories</small></div></div><div className="hero-stamp">GOOD<br/>ROOMMATE<br/>ENERGY<br/>STARTS HERE</div></div></div><div className="hero-bottom container"><span>THE SEARCH IS A LITTLE LESS CHAOTIC NOW</span><ArrowDown size={15}/><span className="hero-bottom-rule"/><span>SCROLL FOR THE GOOD STUFF</span></div></section><section className="section container"><div className="section-heading"><div><div className="eyebrow">First up: the shortlist</div><h2>Stays with <em>potential.</em></h2></div><Link className="text-link" to="/explore">See every stay <ArrowRight size={16}/></Link></div>{loading?<div className="empty-state compact"><Sparkles/><p>Finding stays…</p></div>:error?<div className="empty-state compact"><CircleHelp/><h3>Listings aren’t available</h3><p>{error}</p></div>:listings.length?<div className="property-grid">{listings.slice(0,3).map(p=><PropertyCard key={p.id} p={p}/>)}</div>:<div className="empty-state compact"><Building2/><h3>No published stays yet</h3><p>Check back when properties are added.</p><Link className="text-link" to="/explore">Open Explore <ArrowRight size={14}/></Link></div>}<div className="demo-note"><span className="dot dot-amber"/> {isPreview?'Preview listings — details haven’t been independently checked.':'Published listings are supplied by SafeStay and property publishers.'}</div>{unlinkedScans.length>0&&<div className="saved-scans-section"><div className="section-heading"><div><div className="eyebrow">Public clues &amp; fee checks</div><h2>Recently researched stays</h2></div><Link className="text-link" to="/explore">Check another stay <ArrowRight size={16}/></Link></div><div className="property-grid">{unlinkedScans.slice(0,3).map(s=><ScanSummaryCard key={s.id} scan={s}/>)}</div></div>}</section><section className="how-section"><div className="container"><div className="section-heading"><div><div className="eyebrow">Your group chat will thank you</div><h2>Four ways to <em>get the vibe.</em></h2></div><p>Useful clues for your own checks. Never a one-number safety score.</p></div><div className="feature-grid"><Feature icon={<FileSearch/>} n="01" title="Check the paperwork" body="Type any PG or hostel name to inspect official records and public PDF links." to="/explore?mode=paperwork"/><Feature icon={<Image/>} n="02" title="Zoom in on the details" body="Review photos for visible things to follow up on. A photo can’t certify a building." to="/inspection"/><Feature icon={<MessageCircle/>} n="03" title="Ask the people who live there" body="Get practical answers from anonymous contributors, with verification status shown." to="/community"/><Feature icon={<ArrowUpRight/>} n="04" title="Go to the source" body="Check filtered Reddit discussions, quoted student feedback, and public sources for any hostel or PG." to="/explore?mode=reddit"/></div></div></section><section className="closing-cta container"><div><div className="eyebrow">Roommate era loading…</div><h2>Find the place.<br/><em>Ask all the questions.</em></h2></div><Link className="button button-dark" to="/explore">Start exploring <ArrowRight size={16}/></Link></section></Shell>}
function Feature({icon,n,title,body,to}:{icon:ReactNode;n:string;title:string;body:string;to:string}){return <Link to={to} className="feature-card"><div className="feature-top"><span>{icon}</span><small>{n}</small></div><h3>{title}</h3><p>{body}</p><ArrowUpRight className="feature-arrow" size={17}/></Link>}
function PageIntro({kicker,title,sub}:{kicker:string;title:string;sub:string}){return <div className="page-intro"><div className="eyebrow">{kicker}</div><h1>{title}</h1><p>{sub}</p></div>}
function ExplorePage({forcedMode}:{forcedMode?:'default'|'paperwork'|'reddit'}={}) {

  const {properties:listings,loading,error,isPreview}=useProperties()
  const routerLocation=useLocation()
  const params=new URLSearchParams(routerLocation.search)
  const rawMode=forcedMode||params.get('mode')||params.get('view')
  const mode:'default'|'paperwork'|'reddit'=rawMode==='paperwork'?'paperwork':(rawMode==='reddit'||rawMode==='sources')?'reddit':'default'
  const [q,setQ]=useState(params.get('q')||'')
  const [city,setCity]=useState('All cities')
  const [kind,setKind]=useState('All types')
  const [max,setMax]=useState(150000)
  const [showFilters,setShowFilters]=useState(false)
  const filtered=useMemo(()=>listings.filter(p=>(p.name+' '+p.city+' '+p.locality+' '+p.college).toLowerCase().includes(q.toLowerCase())&&(city==='All cities'||p.city===city)&&(kind==='All types'||p.type===kind)&&(!p.rent||p.rent<=max)),[listings,q,city,kind,max])
  const [publicScans,setPublicScans]=useState<PublicScan[]>([])
  const [scansLoading,setScansLoading]=useState(isSupabaseConfigured)
  function loadScans(){
    if(!isSupabaseConfigured){setScansLoading(false);return}
    invalidatePropertiesCache()
    propertyBundleCache.clear()
    setScansLoading(true)
    fetchPublicScans(30).then(d=>{setPublicScans(d)}).catch(()=>{}).finally(()=>setScansLoading(false))
  }
  useEffect(()=>{loadScans()},[])
  const filteredScans=useMemo(()=>publicScans.filter(s=>(s.search_name+' '+s.search_city+' '+s.search_locality).toLowerCase().includes(q.toLowerCase())&&(city==='All cities'||s.search_city.toLowerCase()===city.toLowerCase())),[publicScans,q,city])
  const cities=[...new Set([...listings.map(p=>p.city),...publicScans.map(s=>s.search_city).filter(Boolean)])]
  const defaultTab=mode==='paperwork'?'Records':mode==='reddit'?'Reddit':undefined
  return <Shell><div className="container page-container"><PageIntro kicker={mode==='paperwork'?'Official records & PDFs':mode==='reddit'?'Reddit threads & student buzz':'Your room search era starts here'} title={mode==='paperwork'?'Check the paperwork':mode==='reddit'?'Reddit & student discussions':'Find your stay'} sub={mode==='paperwork'?'Type any PG or hostel name below to check its official records and PDFs, or open a researched hostel below.':mode==='reddit'?'Type any college, hostel, or PG name below to pull filtered Reddit discussions and student quotes, or open a researched stay below.':'Search student accommodation, compare stays, or look up any PG or hostel name.'}/><div className="explore-controls"><label className="input-with-icon"><Search size={18}/><input value={q} onChange={e=>setQ(e.target.value)} placeholder="Area, college or PG name"/></label><button type="button" className="button button-outline filter-toggle" onClick={()=>setShowFilters(!showFilters)}><SlidersHorizontal size={16}/> Filters <ChevronDown size={15}/></button></div>{showFilters&&<div className="filter-panel"><label>City<select value={city} onChange={e=>setCity(e.target.value)}><option>All cities</option>{cities.map(c=><option key={c}>{c}</option>)}</select></label><label>Stay type<select value={kind} onChange={e=>setKind(e.target.value)}><option>All types</option><option>Girls PG</option><option>Boys PG</option><option>Co-living</option><option>Hostel</option></select></label><label>Rent / fee cap <span className="range-value">{money(max)}</span><input type="range" min="2500" max="150000" step="1000" value={max} onChange={e=>setMax(Number(e.target.value))}/></label><button type="button" className="text-link" onClick={()=>{setQ('');setCity('All cities');setKind('All types');setMax(150000)}}>Clear filters</button></div>}<ScanSearchPanel initialQuery={q} mode={mode} onScanStarted={loadScans}/><div className="results-row"><span><strong>{filtered.length}</strong> published stay(s) · <strong>{filteredScans.length}</strong> researched stay(s)</span><span className="demo-note-inline">{isPreview?'Preview data':'Live listings & public clues'}</span></div>{(loading||scansLoading)?<div className="empty-state"><Sparkles/><h3>Finding your shortlist…</h3></div>:error?<div className="empty-state"><CircleHelp/><h3>Couldn’t load stays</h3><p>{error}</p></div>:(filtered.length||filteredScans.length)?<>{filtered.length>0&&<section className="saved-scans-section"><h2>Published stays</h2><div className="property-grid">{filtered.map(p=><PropertyCard key={p.id} p={p}/>)}</div></section>}{filteredScans.length>0&&<section className="saved-scans-section"><h2>Researched hostels &amp; PGs</h2><div className="property-grid">{filteredScans.map(s=><ScanSummaryCard key={s.id} scan={s} defaultTab={defaultTab}/>)}</div></section>}</>:<div className="empty-state"><Search size={24}/><h3>No stays match that search yet</h3><p>Try clearing a filter or use the lookup bar above to check any PG or hostel name.</p></div>}</div></Shell>
}function PropertyPage() {
  const {id}=useParams()
  const {properties:listings,loading,isPreview}=useProperties()
  const p=listings.find(x=>x.id===id)
  const initialTabParam=new URLSearchParams(location.search).get('tab')||'Overview'
  const lowerTabParam=initialTabParam.toLowerCase()
  const [tab,setTab]=useState(lowerTabParam==='sources'?'Records':lowerTabParam==='community'?'Community':initialTabParam)
  const [scanBundle,setScanBundle]=useState<PropertyScanBundle|null>(()=>id?(propertyBundleCache.get(id)||null):null)
  useEffect(()=>{if(!p||!isSupabaseConfigured)return;let active=true;void getCachedPropertyBundle(p.id).then(b=>{if(active&&b)setScanBundle(b)});return()=>{active=false}},[p?.id])
  if (loading && !p) return <Shell><div className="container page-container"><div className="empty-state"><Sparkles/><h3>Loading this stay…</h3></div></div></Shell>
  if (!p) return <Shell><div className="container page-container"><div className="empty-state"><h2>We couldn't find that stay.</h2><Link className="text-link" to="/explore">Back to Find a stay <ArrowRight size={16}/></Link></div></div></Shell>
  const scanAnalysis=scanBundle?.analysis||p.preloadedAnalysis
  const officialImages=(scanAnalysis?.hostel_images||[]).filter(isOfficialHostelPhoto)
  const heroImage=p.image||officialImages[0]?.url||''
  const rawReportedFee=p.feeSummary||(scanAnalysis?.pg_details?.rent_display||'')
  const reportedFee=isValidFeeText(rawReportedFee)?formatShortFee(rawReportedFee):''
  const safetyChecks=scanAnalysis?.safety_checks||[]
  const curatedDocs=getCuratedDocuments(scanAnalysis,scanBundle?.documents||[])
  const curatedSources=getCuratedSources(scanAnalysis,scanBundle?.sources||[])
  const recordCount=curatedDocs.length+curatedSources.length
  const redditCount=(scanBundle?.sources||[]).filter(s=>s.source_type==='reddit').length
  return <Shell><div className="container page-container detail-page"><Link to="/explore" className="back-link"><ArrowLeft size={15}/> All stays</Link><div className="detail-heading"><div><div className="eyebrow">{p.locality} · {p.city}</div><h1>{p.name}</h1><p>{p.type} <span>·</span> {p.sharing} sharing <span>·</span> near {p.college||'Delhi campus'}</p></div><div className="detail-price"><strong>{p.rent?money(p.rent):(reportedFee||'Ask for fees')}</strong><span>{p.rent?'per month':reportedFee?'reported fees':'confirm on visit'}</span></div></div>{heroImage?<div className="detail-image"><img src={heroImage} alt={p.name+' official accommodation photo'} /></div>:<div className="detail-image detail-photo-empty"><Building2/><span>No official or owner photo added yet</span></div>}<div className="detail-tabs">{['Overview','Records','Reviews','Photos','Community','Reddit'].map(t=><button type="button" className={tab===t?'active':''} key={t} onClick={()=>setTab(t)}>{t}{t==='Records'&&recordCount>0?` (${recordCount})`:''}{t==='Reddit'&&redditCount>0?` (${redditCount})`:''}</button>)}</div>{tab==='Overview'?<div className="detail-columns"><div><h2>Your future home base?</h2><p>{p.note} {isPreview?'These listing details are sample preview content.':'Listing details combine publisher notes and verified public records.'}</p><h3>Room perks</h3><div className="amenity-row large">{p.amenities.length?p.amenities.map(a=><span key={a}>{a}</span>):<span>No amenities listed</span>}</div>{scanAnalysis&&<AnalysisBreakdown analysis={scanAnalysis} name={p.name} locality={p.locality} city={p.city} googleMapsUrl={scanBundle?.google_maps_url}/>}<div className="callout"><CircleHelp size={19}/><div><strong>Questions for the tour</strong><p>How are deposits handled? Can you see the room and common areas? What exactly is included in the monthly rent?</p></div></div><Link to={'/inspection?property='+encodeURIComponent(p.id)} className="text-link detail-action">Check out photo inspection <ArrowRight size={15}/></Link><Link to={'/report/'+p.id} className="text-link detail-action">Open transparency report <ArrowRight size={15}/></Link></div><aside className="evidence-card"><div className="evidence-icon"><ClipboardCheck size={20}/></div><h3>The context check</h3><p>{isPreview?'This sample listing has not been independently reviewed.':'Available findings, official disclosures, and community answers are organized across the tabs.'}</p><ul>{safetyChecks.length?safetyChecks.map((c:any)=><li key={c.category}><span className={'dot '+(c.status==='records_or_leads_found'?'dot-green':'dot-amber')}/> {c.category} <b>{c.status==='records_or_leads_found'?'Leads found':'Needs check'}</b></li>):<><li><span className="dot dot-amber"/> Government records <b>Needs review</b></li><li><span className="dot dot-amber"/> Photo observations <b>{officialImages.length?`${officialImages.length} official`:'See Photos tab'}</b></li></>}<li><span className="dot dot-amber"/> Resident voices <b>See community</b></li></ul><button type="button" className="button button-outline full-button" style={{marginBottom:'0.6rem'}} onClick={()=>setTab('Community')}>Ask the residents <MessageCircle size={15}/></button><Link className="button button-dark full-button" to={'/verify?property='+p.id}>Check available records <ArrowRight size={15}/></Link></aside></div>:tab==='Records'?<Records property={p} scanDocuments={scanBundle?.documents||[]} scanSources={scanBundle?.sources||[]} scanAnalysis={scanAnalysis} safetyChecks={safetyChecks}/>:tab==='Reviews'?<PropertyReviews property={p}/>:tab==='Photos'?<PropertyPhotos property={p} officialImages={officialImages}/>:tab==='Community'?<Community property={p}/>:<Reddit property={p}/>}</div></Shell>
}function Records({property,scanDocuments=[],scanSources=[],scanAnalysis,safetyChecks=[]}:{property:Property;scanDocuments?:ScanDocument[];scanSources?:ScanSource[];scanAnalysis?:ScanAnalysis;safetyChecks?:NonNullable<ScanAnalysis['safety_checks']>}) {
  type RecordItem={id:string;category:string;status:string;description:string;source_type:string;record_date:string|null;retrieved_at:string;evidence_sources:{source_url:string|null;title:string|null}[]}
  const [rows,setRows]=useState<RecordItem[]>([])
  const [loading,setLoading]=useState(isSupabaseConfigured)
  const [error,setError]=useState('')
  const [previewDocId,setPreviewDocId]=useState<string|null>(null)
  const [sourceFilter,setSourceFilter]=useState('all')
  useEffect(()=>{if(!supabase){setLoading(false);return}let active=true;supabase.from('verification_checks').select('id,category,status,description,source_type,record_date,retrieved_at,evidence_sources(source_url,title)').eq('property_id',property.id).in('source_type',['official_api','admin_verified']).order('retrieved_at',{ascending:false}).then(({data,error:e})=>{if(!active)return;if(e)setError(e.message);else setRows(data||[]);setLoading(false)});return()=>{active=false}},[property.id])
  const labels:Record<string,string>={record_found:'Record found',not_found:'Not found',could_not_check:'Could not check',needs_verification:'Needs verification'}
  const curatedDocs=getCuratedDocuments(scanAnalysis,scanDocuments)
  const curatedSources=getCuratedSources(scanAnalysis,scanSources)
  const filteredSources=sourceFilter==='all'?curatedSources:curatedSources.filter(s=>s.source_type===sourceFilter)
  return <div className="tab-panel"><span className="eyebrow">Every finding needs a source</span><h2>Verified records &amp; key sources</h2><p>Filtered to verified compliance records, official PDF disclosures, and significant web sources. Always confirm dates directly with the issuing authority.</p>{loading?<div className="empty-state compact"><Sparkles/><p>Checking available notes…</p></div>:error?<div className="auth-notice">{error}</div>:<>{rows.map(row=><article className="record-card" key={row.id}><div className="record-card-top"><strong>{row.category}</strong><span className={'record-status status-'+row.status}><i className="dot"/>{labels[row.status]||row.status}</span></div><p>{row.description}</p><div className="record-meta"><span>{row.source_type==='admin_verified'?'Administrator reviewed':'Official API'} · Retrieved {new Date(row.retrieved_at).toLocaleDateString()}</span>{row.record_date&&<span>Record date: {new Date(row.record_date).toLocaleDateString()}</span>}</div>{row.evidence_sources?.map((e,i)=>e.source_url?<a key={i} className="text-link" href={e.source_url} target="_blank" rel="noreferrer">{e.title||'Open link'} <ArrowUpRight size={14}/></a>:null)}</article>)}{safetyChecks.length>0&&rows.length===0&&<section className="analysis-section"><h3>Fire, building &amp; institutional safety checks</h3><div className="safety-check-grid">{safetyChecks.map(item=><article className="record-card" key={item.category}><div className="record-card-top"><strong>{item.category}</strong><span className={'record-status '+(item.status==='records_or_leads_found'?'status-record_found':'status-not_found')}><i className="dot"/>{item.status==='records_or_leads_found'?'Records / leads found':'Not found online'}</span></div><p>{item.note}</p>{item.documents.map(d=><a key={d.document_url} className="text-link" href={d.document_url} target="_blank" rel="noreferrer">Open PDF ({d.document_type}) <ArrowUpRight size={13}/></a>)}</article>)}</div></section>}{curatedDocs.length>0&&<section className="analysis-section"><h3>Relevant PDFs &amp; official disclosures ({curatedDocs.length})</h3><div className="source-document-grid">{curatedDocs.map(doc=><article className="record-card clean-doc-card" key={doc.id}><div className="record-card-top"><strong>{doc.category}</strong><span className="record-status status-record_found"><i className="dot"/> Verified PDF</span></div><h4>{doc.title}</h4><p className="excerpt-clamp">{doc.summary}</p><div className="doc-card-actions"><a className="button button-dark button-small" href={doc.document_url} target="_blank" rel="noreferrer">Open PDF <ArrowUpRight size={13}/></a><a className="text-link" href={doc.source_url} target="_blank" rel="noreferrer">Source link <ArrowUpRight size={13}/></a><button type="button" className="text-link-button" onClick={()=>setPreviewDocId(previewDocId===doc.id?null:doc.id)}>{previewDocId===doc.id?'Hide preview':'Quick preview'}</button></div>{previewDocId===doc.id&&<iframe title={doc.title+' PDF'} src={doc.document_url} loading="lazy" referrerPolicy="no-referrer"/>}</article>)}</div></section>}{curatedSources.length>0&&<section className="analysis-section"><div className="clean-tab-header"><div><h3>Verified source links ({filteredSources.length})</h3></div><div className="theater-topic-pills" role="group" aria-label="Filter curated sources">{[['all','All'],['official','Official'],['property_site','Property'],['review_platform','Reviews']].map(([val,label])=><button key={val} type="button" className={'theater-pill '+(sourceFilter===val?'is-selected':'')} onClick={()=>setSourceFilter(val)}>{label}</button>)}</div></div><div className="source-card-grid">{filteredSources.map(item=><article className="source-card" key={item.id}><small className="source-kind">{item.source_type.replace('_',' ')} · {item.site_name}</small><h4>{item.title}</h4><p className="excerpt-clamp">{item.summary}</p><a className="text-link" href={item.source_url} target="_blank" rel="noreferrer">Open link <ArrowUpRight size={14}/></a></article>)}</div></section>}{rows.length===0&&curatedDocs.length===0&&curatedSources.length===0&&safetyChecks.length===0&&<div className="empty-state compact"><FileSearch size={24}/><h3>No relevant records saved yet</h3><p>Nothing verified has been published for this place. That does not indicate compliance or non-compliance.</p><Link className="text-link" to={'/verify?property='+property.id}>Request a source-backed check <ArrowRight size={14}/></Link></div>}</>}</div>
}function SourcesDirectoryPage(){
  return <ExplorePage/>





}
function PropertyReviews({property}:{property:Property}) {
  const initial=propertyBundleCache.get(property.id)
  const [sources,setSources]=useState<ScanSource[]>(()=>initial?.sources||[])
  const [analysis,setAnalysis]=useState<ScanAnalysis|undefined>(()=>initial?.analysis||property.preloadedAnalysis)
  const [googleUrl,setGoogleUrl]=useState(()=>initial?.google_maps_url||'')
  const [loading,setLoading]=useState(isSupabaseConfigured&&!initial&&!property.preloadedAnalysis)
  useEffect(()=>{if(!isSupabaseConfigured)return;let active=true;void getCachedPropertyBundle(property.id).then(b=>{if(!active||!b)return;setSources(b.sources||[]);setAnalysis(b.analysis);setGoogleUrl(b.google_maps_url||'')}).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[property.id])
  if(loading)return <div className="tab-panel"><div className="empty-state compact"><Sparkles/><p>Loading online reviews…</p></div></div>
  return <ReviewsTabContent name={property.name} locality={property.locality} city={property.city} sources={sources} analysis={analysis} googleMapsUrl={googleUrl}/>
}
function PropertyPhotos({property,officialImages=[]}:{property:Property;officialImages?:HostelImage[]}) {
  type Photo={id:string;storage_path:string;caption:string|null;photo_source:string}
  const {user,session}=useAuth()
  const [photos,setPhotos]=useState<{row:Photo;url:string}[]>([])
  const [loading,setLoading]=useState(Boolean(supabase))
  const [error,setError]=useState('')
  const [uploadStatus,setUploadStatus]=useState<{can_upload_owner:boolean;can_upload_resident:boolean;claim_status:string|null}>({can_upload_owner:false,can_upload_resident:false,claim_status:null})
  const [claimWebsite,setClaimWebsite]=useState('')
  const [claimNote,setClaimNote]=useState('')
  const [claimEvidence,setClaimEvidence]=useState<File|null>(null)
  const [photoFile,setPhotoFile]=useState<File|null>(null)
  const [photoCaption,setPhotoCaption]=useState('')
  const [photoSource,setPhotoSource]=useState<'owner'|'resident'>('resident')
  const [submitMessage,setSubmitMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [refresh,setRefresh]=useState(0)
  useEffect(()=>{if(!supabase){setLoading(false);return}let active=true;supabase.from('property_photos').select('id,storage_path,caption,photo_source').eq('property_id',property.id).order('created_at',{ascending:false}).then(async({data,error:e})=>{if(!active)return;if(e){setError('Photo labels are unavailable. Apply migrations 0006 and 0007.');setLoading(false);return}const rows=await Promise.all((data||[]).map(async row=>{const{data:signed}=await supabase!.storage.from('property-photos').createSignedUrl(row.storage_path,3600);return{row,url:signed?.signedUrl||''}}));if(active)setPhotos(rows.filter(x=>x.url));setLoading(false)});return()=>{active=false}},[property.id,refresh])
  useEffect(()=>{if(!user||!session)return;let active=true;fetch(base+'/api/properties/'+property.id+'/photo-upload-status',{headers:{Authorization:'Bearer '+session.access_token}}).then(async r=>{const body=await r.json().catch(()=>({}));if(active&&r.ok){setUploadStatus(body);setPhotoSource(body.can_upload_resident?'resident':'owner')}}).catch(()=>{});return()=>{active=false}},[user?.id,session?.access_token,property.id])
  async function submitClaim(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!session||!claimEvidence)return
    const form=new FormData();form.append('official_website_url',claimWebsite);form.append('claim_note',claimNote);form.append('evidence',claimEvidence)
    setBusy(true);setSubmitMessage('')
    try{const response=await fetch(base+'/api/properties/'+property.id+'/claim',{method:'POST',headers:{Authorization:'Bearer '+session.access_token},body:form});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.detail||'Could not submit the claim.');setUploadStatus({...uploadStatus,claim_status:'pending'});setSubmitMessage('Owner claim sent for review. Owner photo uploads unlock after approval.')}
    catch(err){setSubmitMessage(err instanceof Error?err.message:'Could not submit the claim.')}
    finally{setBusy(false)}
  }
  async function submitPhoto(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!session||!photoFile)return
    const form=new FormData();form.append('file',photoFile);form.append('photo_source',photoSource);form.append('caption',photoCaption)
    setBusy(true);setSubmitMessage('')
    try{const response=await fetch(base+'/api/properties/'+property.id+'/photos',{method:'POST',headers:{Authorization:'Bearer '+session.access_token},body:form});const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.detail||'Could not submit the photo.');setSubmitMessage('Photo submitted for review. It will appear in its labeled gallery after approval.');setPhotoFile(null);setPhotoCaption('');setRefresh(x=>x+1)}
    catch(err){setSubmitMessage(err instanceof Error?err.message:'Could not submit the photo.')}
    finally{setBusy(false)}
  }
  const sections:[string,string,string][]=[['owner','Owner supplied','Photos submitted by a claimed owner; they may show how the property is presented.'],['resident','Resident submitted','Photos shared by residents. Each remains separate from owner supplied images.'],['staff','SafeStay staff uploaded','Photos uploaded by SafeStay staff.']]
  return <div className="tab-panel"><span className="eyebrow">Know who shared each photo</span><h2>Property photos</h2><p>Only official website photos, owner-supplied images, and resident-submitted photos are shown here — third-party review sites and social uploads are excluded.</p>{!user?<div className="photo-contribute"><p>Sign in to claim this listing or submit a resident photo.</p><Link className="button button-outline" to="/login">Log in</Link></div>:<div className="photo-contribute"><h3>Contribute a photo</h3>{uploadStatus.can_upload_owner||uploadStatus.can_upload_resident?<form className="photo-submit-form" onSubmit={e=>void submitPhoto(e)}><label>Photo source<select value={photoSource} onChange={e=>setPhotoSource(e.target.value as 'owner'|'resident')}><>{uploadStatus.can_upload_owner&&<option value="owner">Owner supplied</option>}{uploadStatus.can_upload_resident&&<option value="resident">Resident submitted</option>}</></select></label><label>Photo<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>setPhotoFile(e.target.files?.[0]||null)} required/></label><label>Caption (optional)<input value={photoCaption} onChange={e=>setPhotoCaption(e.target.value)} maxLength={200} placeholder="What does this photo show?"/></label><button className="button button-dark" disabled={busy||!photoFile}>{busy?'Submitting…':'Submit photo for review'}</button></form>:<><p>{uploadStatus.claim_status==='pending'?'Your owner claim is waiting for review.':uploadStatus.claim_status==='rejected'?'The owner claim was not approved. You can submit a new claim with supporting evidence.':'Verified residents and approved property owners can add photos.'}</p>{uploadStatus.claim_status!=='pending'&&uploadStatus.claim_status!=='verified'&&<form className="photo-submit-form" onSubmit={e=>void submitClaim(e)}><h4>Claim this property as its owner</h4><label>Official website<input type="url" required value={claimWebsite} onChange={e=>setClaimWebsite(e.target.value)} placeholder="https://your-hostel-site.in"/></label><label>Supporting authorization document<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required onChange={e=>setClaimEvidence(e.target.files?.[0]||null)}/></label><label>Note for the reviewer<textarea value={claimNote} onChange={e=>setClaimNote(e.target.value)} maxLength={2000}/></label><button className="button button-outline" disabled={busy||!claimEvidence}>{busy?'Submitting…':'Submit owner claim'}</button></form>}</>}{submitMessage&&<div className="auth-notice" role="status">{submitMessage}</div>}</div>}{loading?<div className="empty-state compact"><Sparkles/><p>Loading approved photos…</p></div>:error?<div className="auth-notice">{error}</div>:<>{officialImages.length>0&&<section className="photo-source-section"><div><h3>Official website</h3><p>Photos pulled strictly from the hostel or institute&apos;s official website.</p></div><HostelGallery images={officialImages}/></section>}{sections.map(([kind,title,description])=>{const items=photos.filter(x=>x.row.photo_source===kind);return <section className="photo-source-section" key={kind}><div><h3>{title}</h3><p>{description}</p></div>{items.length?<div className="photo-source-grid">{items.map(({row,url})=><figure key={row.id}><img src={url} alt={row.caption||title} loading="lazy"/><figcaption><strong>{title}</strong>{row.caption&&<span>{row.caption}</span>}</figcaption></figure>)}</div>:<div className="empty-state compact"><Image size={20}/><p>No {kind==='staff'?'staff':kind+'-submitted'} photos yet.</p></div>}</section>})}</>}</div>
}
function Community({property}:{property:Property}) {
  type Question={id:string;body:string;created_at:string;answers:{id:string;body:string;contributor:string;verification_status:string;created_at:string}[]}

  const {user}=useAuth()
  const [items,setItems]=useState<Question[]>([])

  const [q,setQ]=useState('')
  const [answer,setAnswer]=useState<Record<string,string>>({})
  const [loading,setLoading]=useState(isSupabaseConfigured)
  const [message,setMessage]=useState('')
  async function load() {
    if (!supabase) {
      try { const rows=JSON.parse(localStorage.getItem('q:'+property.id)||'[]') as {q:string;answer:string}[]; setItems(rows.map((r,i)=>({id:'local-'+i,body:r.q,created_at:new Date().toISOString(),answers:r.answer?[{id:'a-'+i,body:r.answer,contributor:'Preview contributor',verification_status:'unverified',created_at:new Date().toISOString()}]:[]}))) } catch { setItems([]) }
      setLoading(false); return
    }
    const {data,error}=await supabase.from('public_community_questions').select('id,property_id,body,created_at').eq('property_id',property.id).order('created_at',{ascending:false})
    if (error) { setMessage(error.message); setLoading(false); return }
    const ids=(data||[]).map(row=>row.id)
    const response=ids.length?await supabase.from('public_community_answers').select('id,question_id,body,contributor,verification_status,created_at').in('question_id',ids).order('created_at',{ascending:true}):{data:[],error:null}
    if (response.error) setMessage(response.error.message)
    const answers=response.data||[]
    setItems((data||[]).map(row=>({...row,answers:answers.filter(a=>a.question_id===row.id)})))
    setLoading(false)
  }
  useEffect(()=>{void load();if(!supabase)return;const channel=supabase.channel('community-'+property.id).on('postgres_changes',{event:'*',schema:'public',table:'community_questions',filter:'property_id=eq.'+property.id},()=>void load()).on('postgres_changes',{event:'*',schema:'public',table:'community_answers'},()=>void load()).subscribe();return()=>{void supabase?.removeChannel(channel)}},[property.id])
  async function submitQuestion(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); setMessage('')
    if (!q.trim()) return
    if (supabase) {
      if (!user) { setMessage('Log in to post a question. Reading community answers stays open.'); return }
      const {error}=await supabase.from('community_questions').insert({property_id:property.id,body:q.trim()})
      if (error) {setMessage(error.message);return}
      setQ(''); await load(); return
    }
    const rows=JSON.parse(localStorage.getItem('q:'+property.id)||'[]') as {q:string;answer:string}[]
    rows.unshift({q:q.trim(),answer:''}); localStorage.setItem('q:'+property.id,JSON.stringify(rows));setQ('');await load()
  }
  async function submitAnswer(e:FormEvent<HTMLFormElement>,questionId:string) {
    e.preventDefault(); const body=answer[questionId]?.trim();if(!body)return
    if (!supabase||!user) {setMessage(supabase?'Log in to answer as an anonymous community member.':'Answers are stored only after Supabase is connected.');return}
    const {error}=await supabase.from('community_answers').insert({question_id:questionId,body})
    if(error){setMessage(error.message);return}
    setAnswer({...answer,[questionId]:''}); await load()
  }
  return <div className="tab-panel"><div className="community-panel-heading"><div><span className="eyebrow">Neighbourhood group chat</span><h2>Ask the people who know.</h2></div><span className="community-property-chip">{property.name}</span></div><p>Food, water, Wi-Fi, deposit refunds, house rules — ask what matters before the visit.</p><Link className="button button-dark" to={'/chats?property='+encodeURIComponent(property.id)}>Join the conversation with verified residents <ArrowRight size={15}/></Link><p className="small-note">Private chat requests go only to verified residents who opted in. They must accept before a chat opens.</p><form className="question-form" onSubmit={submitQuestion}><input value={q} onChange={e=>setQ(e.target.value)} placeholder="What do you want the real scoop on?"/><button className="button button-dark">Drop a question <ArrowRight size={15}/></button></form>{message&&<div className="auth-notice" role="status">{message}</div>}{loading?<div className="empty-state compact"><Sparkles/><p>Loading the community…</p></div>:items.length?items.map(item=><article className="question-card" key={item.id}><div className="question-meta"><span className="question-avatar">Q</span><span><strong>{item.body}</strong><small>{new Date(item.created_at).toLocaleDateString()}</small></span></div>{item.answers.length?item.answers.map(a=><div className="answer-row" key={a.id}><span className="answer-avatar">↳</span><div><p>{a.body}</p><span className={a.verification_status==='verified'?'resident-badge':'contributor-badge'}>{a.verification_status==='verified'?'✦ Verified resident':'Community member'}</span><span className="answer-name">{a.contributor}</span></div></div>):<p className="no-answer-yet">No answers yet. First-hand context makes the best reply.</p>}{user&&<form className="answer-form" onSubmit={e=>void submitAnswer(e,item.id)}><input value={answer[item.id]||''} onChange={e=>setAnswer({...answer,[item.id]:e.target.value})} placeholder="Add a helpful answer"/><button className="icon-button" aria-label="Send answer"><ArrowRight size={17}/></button></form>}</article>):<div className="empty-state compact"><MessageCircle size={24}/><h3>No questions here yet</h3><p>Be the first to ask about day-to-day life at {property.name}.</p></div>}</div>
}function Reddit({property}:{property:Property}) {
  type Post={id:string;title:string;excerpt:string;subreddit:string;published_at:string|null;original_url:string}
  const initial=propertyBundleCache.get(property.id)
  const initReddit=initial?.analysis?.reddit_summary||property.preloadedAnalysis?.reddit_summary
  const [posts,setPosts]=useState<Post[]>([])
  const [savedPosts,setSavedPosts]=useState<Post[]>(()=>(initial?.sources||[]).filter(s=>s.source_type==='reddit').map(s=>({id:s.id,title:s.title,excerpt:s.excerpt,subreddit:'Public Reddit thread',published_at:s.retrieved_at,original_url:s.source_url})))
  const [consensus,setConsensus]=useState(()=>initReddit?.consensus_summary||'')
  const [quotes,setQuotes]=useState<{quote:string;topic?:string;thread_title?:string;source_url?:string}[]>(()=>Array.isArray(initReddit?.student_quotes)?initReddit.student_quotes:[])
  const [loading,setLoading]=useState(isSupabaseConfigured&&!initial&&!property.preloadedAnalysis)
  const [error,setError]=useState('')
  useEffect(()=>{if(!isSupabaseConfigured){setLoading(false);return}let active=true;Promise.allSettled([fetch(base+'/api/reddit/property/'+encodeURIComponent(property.id)).then(async r=>{const body=await r.json();if(!r.ok)throw new Error(body.detail||'Live Reddit discussions unavailable.');return body}),getCachedPropertyBundle(property.id)]).then(([live,saved])=>{if(!active)return;if(live.status==='fulfilled')setPosts(live.value.items||[]);else setError(live.reason instanceof Error?live.reason.message:'Live Reddit results are unavailable.');if(saved.status==='fulfilled'&&saved.value){const rs=saved.value.analysis?.reddit_summary;if(rs?.consensus_summary)setConsensus(rs.consensus_summary);if(Array.isArray(rs?.student_quotes))setQuotes(rs.student_quotes);setSavedPosts((saved.value.sources||[]).filter((s)=>s.source_type==='reddit').map((s)=>({id:s.id,title:s.title,excerpt:s.excerpt,subreddit:'Public Reddit thread',published_at:s.retrieved_at,original_url:s.source_url})))} }).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[property.id])
  const term=encodeURIComponent('"'+property.name+'" OR "'+property.locality+'" '+property.city+' PG')
  const allPosts=[...savedPosts,...posts.filter(p=>!savedPosts.some(s=>s.original_url===p.original_url))]
  return <div className="tab-panel"><span className="eyebrow">Third-party conversations</span><h2>What is being said out there</h2><p>Reddit discussions are student-generated feedback filtered to match this hostel and college.</p>{loading?<div className="empty-state compact"><Sparkles/><p>Looking for public discussions...</p></div>:<>{consensus&&<div className="summary-box"><strong>Reddit takeaway</strong><p><SentenceTypewriter text={consensus} intervalMs={460}/></p></div>}{quotes.length>0&&<section className="analysis-section"><h3>Quoted student feedback &amp; fee notes</h3><div className="student-quotes-grid">{quotes.map((q,idx)=><blockquote className="student-quote-card" key={q.quote.slice(0,32)+'-'+idx}><div className="quote-card-head"><span className="quote-topic-pill">{q.topic||'Student note'}</span><Quote size={14} aria-hidden="true"/></div><p>“{q.quote}”</p>{q.source_url&&<a className="text-link" href={q.source_url} target="_blank" rel="noreferrer">{q.thread_title||'Open thread'} <ArrowUpRight size={13}/></a>}</blockquote>)}</div></section>}{allPosts.length?<>{savedPosts.length>0&&<p className="source-scan-meta">Saved from public web discussions. Links open the original Reddit threads.</p>}{allPosts.map(post=><article className="reddit-card" key={post.id}><div className="reddit-card-meta"><span>{post.subreddit}</span><span>{post.published_at?new Date(post.published_at).toLocaleDateString():'Date not available'}</span></div><h3>{post.title}</h3>{post.excerpt&&<p>{post.excerpt}</p>}<a className="text-link" href={post.original_url} target="_blank" rel="noreferrer">Open original on Reddit <ArrowUpRight size={14}/></a></article>)}</>:<div className="external-note"><span className="reddit-mark">r/</span><div><strong>No exact Reddit thread matched this stay yet</strong><p>{error||'Search Reddit directly using the link below.'}</p><a className="text-link" href={'https://www.reddit.com/search/?q='+term} target="_blank" rel="noreferrer">Search public Reddit <ArrowUpRight size={14}/></a></div></div>}</>}<p className="small-note">Reddit is a third-party discussion platform. Check every linked source yourself.</p></div>
}function VerifyPage() {
  const {properties:listings,loading}=useProperties()

  const {user}=useAuth()
  const initialId=new URLSearchParams(location.search).get('property')||''
  const [propertyId,setPropertyId]=useState(initialId)
  const [name,setName]=useState('')
  const [address,setAddress]=useState('')
  const [city,setCity]=useState('')
  const [locality,setLocality]=useState('')
  const [owner,setOwner]=useState('')
  const [files,setFiles]=useState<File[]>([])
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [complete,setComplete]=useState(false)
  const chosen=listings.find(p=>p.id===propertyId)
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();setMessage('')
    if (!supabase||!user) {setMessage(!supabase?'Connect Supabase to securely save a verification request.':'Log in to submit a verification request.');return}
    setBusy(true)
    const {data:report,error}=await supabase.from('verification_reports').insert({property_id:propertyId||null,property_name:name||chosen?.name||'',address:address||chosen?.locality||'',city:city||chosen?.city||'',locality:locality||chosen?.locality||'',owner_name:owner||null,source_type:'user_request',summary_status:'further_verification_recommended'}).select('id').single()
    if(error){setMessage(error.message);setBusy(false);return}
    for(const file of files) {
      const safeName=file.name.replace(/[^a-zA-Z0-9._-]/g,'_')
      const path=user.id+'/'+report.id+'/'+crypto.randomUUID()+'-'+safeName
      const uploaded=await supabase.storage.from('submitted-documents').upload(path,file,{upsert:false,contentType:file.type})
      if(uploaded.error){setMessage('Request saved, but document upload failed: '+uploaded.error.message);setBusy(false);return}
      const saved=await supabase.from('submitted_documents').insert({property_id:propertyId||null,verification_report_id:report.id,submitted_by:user.id,storage_path:path,document_type:'supporting_record'})
      if(saved.error){setMessage('Request saved, but the document record failed: '+saved.error.message);setBusy(false);return}
    }
    setBusy(false);setComplete(true)
  }
  return <Shell><div className="container page-container"><PageIntro kicker="Receipts > promises" title="Check a place" sub="Request a source-backed review of public records or submit documents for an authorized reviewer. “Not found” never means “illegal.”"/>{complete?<div className="success-panel"><span className="success-icon"><Check/></span><div><h2>Request received ✨</h2><p>Your request and any uploaded files are saved privately for review.</p><Link className="button button-outline" to="/dashboard">Go to my corner</Link></div></div>:<div className="verify-layout"><form className="form-card" onSubmit={submit}><h2>Tell us which place</h2><p>Choose a listing or enter the building details yourself.</p><label>SafeStay listing<select value={propertyId} onChange={e=>{setPropertyId(e.target.value);const p=listings.find(x=>x.id===e.target.value);if(p){setName(p.name);setCity(p.city);setLocality(p.locality)}}}><option value="">Enter details manually</option>{listings.map(p=><option key={p.id} value={p.id}>{p.name} · {p.locality}, {p.city}</option>)}</select></label><label>PG or hostel name<input required value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. The Olive House"/></label><label>Full address<textarea required rows={3} value={address} onChange={e=>setAddress(e.target.value)} placeholder="Street, building and nearby landmark"/></label><div className="form-two"><label>City<input required value={city} onChange={e=>setCity(e.target.value)} placeholder="City"/></label><label>Area<input required value={locality} onChange={e=>setLocality(e.target.value)} placeholder="Locality"/></label></div><label>Owner name <span className="optional">Optional</span><input value={owner} onChange={e=>setOwner(e.target.value)} placeholder="If known"/></label><label className="upload-field"><FileText size={18}/><span><strong>Add supporting documents</strong><small>PDF, JPG or PNG · max 10 MB each · stored privately</small>{files.length>0&&<small>{files.map(f=>f.name).join(', ')}</small>}</span><input type="file" multiple accept=".pdf,image/jpeg,image/png,image/webp" onChange={e=>setFiles(Array.from(e.target.files||[]))}/></label><button className="button button-dark full-button" disabled={busy}>{busy?'Saving securely…':'Send for review'} <ArrowRight size={16}/></button><p className="form-footnote"><LockKeyhole size={13}/> Keep identity documents and unrelated personal information out of uploads.</p>{message&&<div className="auth-notice" role="status">{message}</div>}</form><aside className="portal-card"><div className="eyebrow">Source check list</div><h2>Receipts, with context.</h2><p>Coverage depends on the authority and available records. These are Delhi examples; use the relevant local authority elsewhere. SafeStay links sources; it never bypasses access controls.</p>{[['Building plan','MCD · Delhi','https://mcdonline.nic.in/portal/mService'],['Notices & orders','MCD · Delhi','https://mcdonline.nic.in/portal/mService'],['Fire safety','Delhi Fire Service','https://dfs.delhi.gov.in/node/13347'],['Property tax','MCD property tax','https://mcdonline.nic.in/ptrmcd/web/citizen/info?moduleCode=PTR'],['Property registration','Delhi Revenue / DORIS','https://revenue.delhi.gov.in/revenue/important-information-regarding-registration-property'],['Court records','eCourts Services','https://services.ecourts.gov.in/ecourtindia_v6/']].map(([a,b,url])=><a className="portal-link" key={a} href={url} target="_blank" rel="noreferrer"><FileSearch size={17}/><span><strong>{a}</strong><small>{b}</small></span><ArrowUpRight size={14}/></a>)}<div className="amber-callout"><span className="dot dot-amber"/>{loading?'Loading listing data…':'No official checks have run for unreviewed listings.'}</div></aside></div>}<div className="status-legend"><h3>What the statuses mean</h3><span><i className="dot dot-green"/> Record found</span><span><i className="dot dot-gray"/> Not found</span><span><i className="dot dot-amber"/> Could not check</span><span><i className="dot dot-blue"/> Needs verification</span></div><p className="disclaimer">{disclaimer}</p></div></Shell>
}function InspectionPage() {
  type HostelPhotoItem={id:string;url:string;caption:string;source_group:'uploaded'|'fetched';source_label:string;site_name?:string;source_url?:string}
  type HostelAnalysis={
    property_name?:string
    observation:string
    building_and_infra?:string
    explanation:string
    inspection_checklist?:string[]
    next_step:string
    confidence:number|null
    photos_analyzed?:{id:string;url:string;preview_data_uri?:string;caption:string;source_label:string;source_group:string}[]
    skipped_photos?:number
  }
  type HostelChoice={key:string;label:string;propertyId?:string;scanId?:string}
  const routerLocation=useLocation()
  const params=new URLSearchParams(routerLocation.search)
  const initialProp=params.get('property')||''
  const initialScan=params.get('scan')||''

  const {properties:listings}=useProperties()
  const {user,session}=useAuth()
  const [scans,setScans]=useState<PublicScan[]>([])
  const [selectedChoiceKey,setSelectedChoiceKey]=useState(()=>(initialProp?`prop:${initialProp}`:initialScan?`scan:${initialScan}`:''))
  const [inspectSource,setInspectSource]=useState<'hostel'|'upload'>('hostel')
  const [hostelPhotos,setHostelPhotos]=useState<HostelPhotoItem[]>([])
  const [photoCounts,setPhotoCounts]=useState<{uploaded:number;fetched:number}>({uploaded:0,fetched:0})
  const [photosLoading,setPhotosLoading]=useState(false)
  const [selectedPhotoUrl,setSelectedPhotoUrl]=useState('')

  const [image,setImage]=useState('')
  const [file,setFile]=useState<File|null>(null)
  const [category,setCategory]=useState('building_overview')
  const [consent,setConsent]=useState(false)
  const [analysis,setAnalysis]=useState<HostelAnalysis|null>(null)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)

  useEffect(()=>{
    if(!isSupabaseConfigured)return
    let active=true
    fetchPublicScans(30).then(rows=>{if(active)setScans(rows)}).catch(()=>{})
    return()=>{active=false}
  },[])

  const hostelChoices=useMemo<HostelChoice[]>(()=>{
    const out:HostelChoice[]=[]
    const seenPropIds=new Set<string>()
    for(const p of listings){
      seenPropIds.add(p.id)
      const linkedScan=scans.find(s=>s.property_id===p.id)
      out.push({key:`prop:${p.id}`,label:`${p.name} · ${p.locality}, ${p.city}`,propertyId:p.id,scanId:linkedScan?.id})
    }
    for(const s of scans){
      if(s.property_id&&seenPropIds.has(s.property_id))continue
      const name=s.analysis?.official_identity?.official_name||s.search_name
      out.push({key:`scan:${s.id}`,label:`${name} · ${s.search_locality||s.search_city} (researched stay)`,scanId:s.id})
    }
    return out
  },[listings,scans])

  useEffect(()=>{
    if(selectedChoiceKey&&hostelChoices.some(c=>c.key===selectedChoiceKey))return
    if(initialProp&&hostelChoices.some(c=>c.key===`prop:${initialProp}`)){setSelectedChoiceKey(`prop:${initialProp}`);return}
    if(initialScan&&hostelChoices.some(c=>c.key===`scan:${initialScan}`)){setSelectedChoiceKey(`scan:${initialScan}`);return}
  },[hostelChoices,selectedChoiceKey,initialProp,initialScan])

  const activeChoice=hostelChoices.find(c=>c.key===selectedChoiceKey)||(
    initialProp?{key:`prop:${initialProp}`,label:'Selected listing',propertyId:initialProp,scanId:initialScan||undefined}:
    initialScan?{key:`scan:${initialScan}`,label:'Selected stay',scanId:initialScan}:undefined
  )

  useEffect(()=>{
    if(!activeChoice?.propertyId&&!activeChoice?.scanId){
      setHostelPhotos([]);setPhotoCounts({uploaded:0,fetched:0});setSelectedPhotoUrl('');return
    }
    let active=true
    setPhotosLoading(true);setMessage('');setAnalysis(null)
    const qs=new URLSearchParams()
    if(activeChoice.propertyId)qs.set('property_id',activeChoice.propertyId)
    if(activeChoice.scanId)qs.set('scan_id',activeChoice.scanId)
    fetch(`${base}/api/inspection/hostel-photos?${qs.toString()}`,{
      headers:session?.access_token?{Authorization:'Bearer '+session.access_token}:undefined,
    })
      .then(async r=>{const body=await r.json().catch(()=>({}));if(!r.ok)throw new Error(body.detail||'Could not load hostel photos.');return body})
      .then(body=>{
        if(!active)return
        const list=(body.photos||[]) as HostelPhotoItem[]
        setHostelPhotos(list)
        setPhotoCounts({uploaded:body.counts?.uploaded||0,fetched:body.counts?.fetched||0})
        setSelectedPhotoUrl(list[0]?.url||'')
      })
      .catch(err=>{
        if(!active)return
        setHostelPhotos([]);setPhotoCounts({uploaded:0,fetched:0});setSelectedPhotoUrl('')
        setMessage(err instanceof Error?err.message:'Could not load hostel photos.')
      })
      .finally(()=>{if(active)setPhotosLoading(false)})
    return()=>{active=false}
  },[activeChoice?.propertyId,activeChoice?.scanId,session?.access_token])

  useEffect(()=>()=>{if(image.startsWith('blob:'))URL.revokeObjectURL(image)},[image])

  function selectPhoto(f?:File) {
    if(!f)return
    setAnalysis(null)
    if(!['image/jpeg','image/png','image/webp'].includes(f.type)){
      setFile(null);setImage('');setMessage('Choose a JPG, PNG or WebP photo so we can review it.')
      return
    }
    if(f.size>10*1024*1024){
      setFile(null);setImage('');setMessage('That photo is over 10 MB. Choose a smaller image to continue.')
      return
    }
    setFile(f);setImage(URL.createObjectURL(f));setMessage('')
  }

  async function analyzeHostel(analyzeAll:boolean) {
    if(!activeChoice?.propertyId&&!activeChoice?.scanId){setMessage('Choose a hostel or PG first.');return}
    if(hostelPhotos.length===0){setMessage('No verified uploaded or online photos were found for this hostel yet. Try uploading your own tour photo.');return}
    if(!consent){setMessage('Please confirm that you understand the photo(s) will be sent to the configured vision provider.');return}
    setBusy(true);setMessage('')
    try {
      const response=await fetch(`${base}/api/inspection/hostel-analyze`,{
        method:'POST',
        headers:{
          'Content-Type':'application/json',
          ...(session?.access_token?{Authorization:'Bearer '+session.access_token}:{}),
        },
        body:JSON.stringify({
          property_id:activeChoice.propertyId||null,
          scan_id:activeChoice.scanId||null,
          category,
          photo_urls:analyzeAll?[]:(selectedPhotoUrl?[selectedPhotoUrl]:[]),
        }),
      })
      const body=await response.json().catch(()=>({}))
      if(!response.ok)throw new Error(body.detail||'Gemini vision analysis could not be completed.')
      setAnalysis(body)
      const analyzedCount=Array.isArray(body.photos_analyzed)?body.photos_analyzed.length:1
      setMessage(`Gemini analyzed ${analyzedCount} hostel photo(s). Review the building & inspection summary below.`)
    } catch(e) {
      setMessage(e instanceof Error?errMessage(e):'Could not complete hostel photo inspection.')
    } finally { setBusy(false) }
  }
  function errMessage(e:unknown){return e instanceof Error?e.message:'Request failed.'}

  async function upload() {
    if(!file)return
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10*1024*1024){setMessage('Choose a JPG, PNG or WebP photo under 10 MB.');return}
    if(!consent){setMessage('Please confirm that you understand the photo may be sent to the configured vision provider.');return}
    if(!supabase||!user){setMessage(!supabase?'Connect Supabase for private photo storage.':'Log in to upload a private inspection photo.');return}
    setBusy(true);setMessage('')
    try {
      const path=user.id+'/'+crypto.randomUUID()+'-'+file.name.replace(/[^a-zA-Z0-9._-]/g,'_')
      const result=await supabase.storage.from('inspection-photos').upload(path,file,{upsert:false,contentType:file.type})
      if(result.error)throw new Error(result.error.message)
      const record=await supabase.from('photo_inspections').insert({property_id:activeChoice?.propertyId||null,storage_path:path,category:category==='building_overview'?'walls':category,submitted_by:user.id,model_status:'unavailable',observation:null,explanation:null,next_step:'Ask a qualified professional to inspect the concern in person.'}).select('id').single()
      if(record.error)throw new Error('Photo stored privately, but the inspection record failed: '+record.error.message)
      const response=await fetch(base+'/api/inspection/'+record.data.id+'/analyze',{method:'POST',headers:session?.access_token?{Authorization:'Bearer '+session.access_token}:{}})
      const body=await response.json().catch(()=>({}))
      if(!response.ok){setMessage('Photo stored privately. AI analysis unavailable: '+(body.detail||'the provider could not complete this request.'));return}
      setAnalysis(body)
      setMessage('Visual observations are ready. They are not a safety assessment.')
    } catch(e) {
      setMessage(e instanceof Error?e.message:'Could not complete the private photo workflow.')
    } finally { setBusy(false) }
  }

  const categories=[['building_overview','Building & infra'],['walls','Walls'],['ceilings','Ceilings'],['cracks','Visible cracks'],['dampness','Dampness & seepage'],['electrical','Electrical wiring'],['staircases','Staircases'],['emergency_exits','Emergency exits'],['basements','Basements'],['fire_equipment','Fire equipment']]
  const selectedHostelPhoto=hostelPhotos.find(p=>p.url===selectedPhotoUrl)||hostelPhotos[0]
  const previewSrc=inspectSource==='hostel'?(selectedHostelPhoto?.url||''):image
  const readyStep2=inspectSource==='hostel'?hostelPhotos.length>0:Boolean(file)

  return <Shell><div className="container page-container inspection-page"><PageIntro kicker="Photo & building check · step by step" title="Zoom in on the details" sub="Choose any hostel or PG to pull photos uploaded on SafeStay and found online, or upload your own tour photo. Gemini summarizes visible building and infra clues for your inspection."/><div className="inspection-steps" aria-label="Photo inspection steps"><span className="is-current"><b>01</b> Choose hostel or photo</span><i/><span className={readyStep2?'is-current':''}><b>02</b> Pick inspection focus</span><i/><span className={analysis?'is-current':''}><b>03</b> Building &amp; infra clues</span></div><div className="inspection-workspace"><section className="inspection-upload-card"><div className="inspection-card-heading"><span className="inspection-step-number">01</span><div><h2>Choose hostel photos or upload</h2><p>Analyze SafeStay uploads + verified online photos together, or upload your own.</p></div></div><div className="inspection-mode-tabs" role="group" aria-label="Photo source mode"><button type="button" className={inspectSource==='hostel'?'selected':''} onClick={()=>{setInspectSource('hostel');setAnalysis(null);setMessage('')}}>Hostel photos (uploaded &amp; online)</button><button type="button" className={inspectSource==='upload'?'selected':''} onClick={()=>{setInspectSource('upload');setAnalysis(null);setMessage('')}}>Upload my own tour photo</button></div>{inspectSource==='hostel'?<><label className="inspection-select">Choose a hostel or PG<select value={selectedChoiceKey} onChange={e=>setSelectedChoiceKey(e.target.value)}><option value="">Select a hostel or PG</option>{hostelChoices.map(c=><option value={c.key} key={c.key}>{c.label}</option>)}</select></label>{activeChoice&&!photosLoading&&<div className="hostel-photo-summary"><span className="hostel-photo-pill uploaded">{photoCounts.uploaded} uploaded (owner / resident / staff)</span><span className="hostel-photo-pill">{photoCounts.fetched} found online</span></div>}{photosLoading?<div className="empty-state compact"><Sparkles/><p>Gathering uploaded &amp; online photos for this stay…</p></div>:selectedHostelPhoto?<><div className="listing-photo-preview"><img src={selectedHostelPhoto.url} alt={selectedHostelPhoto.caption||'Hostel photograph'}/><span>{selectedHostelPhoto.source_label}</span></div>{hostelPhotos.length>1&&<div className="listing-photo-choices" role="group" aria-label="Choose a hostel photo">{hostelPhotos.map((photo,index)=><button type="button" key={photo.id} className={selectedHostelPhoto.url===photo.url?'selected':''} title={photo.source_label+': '+photo.caption} aria-label={'Select hostel photo '+(index+1)} onClick={()=>{setSelectedPhotoUrl(photo.url);setAnalysis(null)}}><img src={photo.url} alt={photo.caption||'Hostel photo '+(index+1)}/></button>)}</div>}</>:activeChoice?<div className="inspection-no-photos">No uploaded or verified online photos are saved for this stay yet. Switch to <strong>Upload my own tour photo</strong> above, or have an owner/resident upload verified photos.</div>:<div className="inspection-no-photos">Select a listed or researched hostel/PG above to view its uploaded and online photos and inspect its building/infrastructure with Gemini.</div>}</>:<label className={'inspection-drop '+(image?'has-photo':'')}><input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{selectPhoto(e.target.files?.[0]);e.currentTarget.value=''}} aria-label="Choose a photo for inspection"/>{image?<><img src={image} alt="Selected property area for visual review"/><span className="photo-change-hint">Choose a different photo</span></>:<><span className="inspection-upload-icon"><Image size={24}/></span><strong>Choose a photo from your tour</strong><small>JPG, PNG or WebP · max 10 MB</small><span className="inspection-browse">Browse photos <ArrowRight size={14}/></span></>}</label>}{inspectSource==='upload'&&file&&<div className="inspection-file-meta"><span><strong>{file.name}</strong><small>{(file.size/1024/1024).toFixed(1)} MB · saved to your private inspection</small></span><span className="inspection-file-ok"><Check size={14}/> Ready</span></div>}<div className="inspection-privacy-note"><LockKeyhole size={15}/><p>Photos show surface conditions only. Hidden wiring, structural load, and fire compliance must be checked in person.</p></div></section><section className="inspection-info"><div className="inspection-card-heading"><span className="inspection-step-number">02</span><div><h2>What should Gemini inspect?</h2><p>Pick overall building &amp; infra or zoom in on one structural/safety area.</p></div></div><div className="inspection-category-grid" role="group" aria-label="Photo inspection category">{categories.map(([value,label])=><button type="button" key={value} className={category===value?'selected':''} aria-pressed={category===value} onClick={()=>{setCategory(value);setAnalysis(null)}}>{label}</button>)}</div><div className="inspection-ai-note"><Sparkles size={17}/><div><strong>Gemini Building &amp; Infra Summary</strong><p>Reviews visible exterior storeys, rooms, corridors, ventilation, lighting, wiring, and fire equipment, and suggests what to check on-site.</p></div></div><label className="inspection-consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> I agree to send the selected hostel photo(s) to SafeStay’s configured Gemini Vision provider for preliminary visual observations.</label>{inspectSource==='hostel'?<div className="inspection-action-pair"><button type="button" className="button button-dark inspection-submit" disabled={!hostelPhotos.length||!consent||busy||photosLoading} onClick={()=>void analyzeHostel(true)}>{busy?'Analyzing hostel photos with Gemini…':`Analyze all hostel photos with Gemini (${Math.min(hostelPhotos.length,5)})`} <ArrowRight size={15}/></button>{hostelPhotos.length>1&&<button type="button" className="button button-outline inspection-submit" disabled={!selectedHostelPhoto||!consent||busy||photosLoading} onClick={()=>void analyzeHostel(false)}>Analyze selected photo only <ArrowRight size={14}/></button>}</div>:<button type="button" className="button button-dark inspection-submit" disabled={!file||!consent||busy} onClick={()=>void upload()}>{busy?'Saving photo & checking…':analysis?'Check another time':'Save tour photo & review clues'} <ArrowRight size={15}/></button>}{message&&<div className={'inspection-feedback '+(analysis?'success':'')} role="status" aria-live="polite">{message}</div>}</section></div>{analysis&&(previewSrc||(analysis.photos_analyzed&&analysis.photos_analyzed.length>0))&&<section className="inspection-results"><div className="inspection-result-heading"><div><span className="eyebrow">03 · Gemini inspection summary{analysis.property_name?` · ${analysis.property_name}`:''}</span><h2>Building, infra &amp; inspection notes</h2></div><span className="inspection-observation-tag"><Check size={14}/> Preliminary observation</span></div><div className="inspection-result-grid"><div><div className="inspection-result-photo"><img src={analysis.photos_analyzed?.[0]?.preview_data_uri||analysis.photos_analyzed?.[0]?.url||previewSrc} alt="Analyzed hostel photo"/><span>{analysis.photos_analyzed?.[0]?.source_label||'Reviewed photo'} · {categories.find(([value])=>value===category)?.[1]}</span></div>{analysis.photos_analyzed&&analysis.photos_analyzed.length>1&&<div className="inspection-analyzed-strip">{analysis.photos_analyzed.map(p=><div className="inspection-analyzed-chip" key={p.id}><img src={p.preview_data_uri||p.url} alt={p.caption}/><span>{p.source_label}</span></div>)}</div>}</div><div className="inspection-result-copy"><h3>{analysis.observation}</h3>{analysis.building_and_infra&&<div className="inspection-infra-box"><strong>Building &amp; infrastructure takeaways</strong><p>{analysis.building_and_infra}</p></div>}<p>{analysis.explanation}</p>{analysis.inspection_checklist&&analysis.inspection_checklist.length>0&&<div className="inspection-checklist"><strong>What to verify during your in-person inspection</strong><ul>{analysis.inspection_checklist.map(item=><li key={item}>{item}</li>)}</ul></div>}<div className="inspection-next-step"><strong>Recommended next step</strong><p>{analysis.next_step}</p></div><small className="inspection-confidence">{analysis.confidence===null?'Confidence isn’t shown: visual models do not provide calibrated structural confidence scores.':`Model-provided score: ${Math.round(analysis.confidence*100)}% (not calibrated).`}</small><p className="inspection-result-limit">This is not a structural or fire safety certification. Ask a qualified professional or inspect the building physically before booking.</p></div></div></section>}<div className="inspection-bottom-note"><CircleHelp size={17}/><p><strong>Keep the bigger picture.</strong> Good lighting or clean paint in photos doesn’t prove building approval or fire safety, and visible wear alone isn’t a structural verdict. Always verify in person.</p></div></div></Shell>
}function ReportPage() {
  const {id=''}=useParams()
  const {properties:listings,isPreview}=useProperties()
  const {session}=useAuth()
  const property=listings.find(x=>x.id===id)
  const [report,setReport]=useState<any|null>(null)
  const [loading,setLoading]=useState(isSupabaseConfigured)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  useEffect(()=>{if(!isSupabaseConfigured||!id){setLoading(false);return}let active=true;fetch(base+'/api/reports/property/'+encodeURIComponent(id),{headers:session?.access_token?{Authorization:'Bearer '+session.access_token}:{}}).then(async r=>{const body=await r.json();if(!r.ok)throw new Error(body.detail||'The report is unavailable.');return body}).then(data=>{if(active)setReport(data)}).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setLoading(false)});return()=>{active=false}},[id,base,session?.access_token])
  async function download(){
    if(!isSupabaseConfigured){window.print();return}
    setBusy(true);setError('')
    try{const response=await fetch(base+'/api/reports/property/'+encodeURIComponent(id)+'/pdf',{headers:session?.access_token?{Authorization:'Bearer '+session.access_token}:{}});if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.detail||'PDF generation failed.')}const blob=await response.blob();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='safestay-'+id+'.pdf';a.click();URL.revokeObjectURL(url)}catch(e){setError(e instanceof Error?e.message:'PDF generation failed.')}finally{setBusy(false)}
  }
  const checks=report?.verification_checks||[]
  const answers=report?.answers||[]
  const discussions=report?.reddit_discussions||[]
  const summary=checks.some((c:any)=>c.status==='record_found')?'Records available':checks.some((c:any)=>c.status==='not_found')?'Further verification recommended':checks.length?'Potential concerns or gaps need follow-up':'Information unavailable'
  if(!property&&isPreview)return <Shell><div className="container page-container"><div className="empty-state"><h2>No preview report for this place.</h2><Link className="text-link" to="/explore">Find a stay <ArrowRight size={14}/></Link></div></div></Shell>
  return <Shell><div className="container page-container"><div className="report-toolbar"><Link to={'/property/'+id} className="back-link"><ArrowLeft size={15}/> {property?.name||'Back to property'}</Link><button className="button button-outline" onClick={()=>void download()} disabled={busy}><FileText size={15}/>{busy?'Preparing PDF…':isSupabaseConfigured?'Download PDF':'Print / save preview'}</button></div>{loading?<div className="empty-state"><Sparkles/><h3>Putting the details together…</h3></div>:error&&isSupabaseConfigured?<div className="empty-state"><FileText/><h3>Report unavailable</h3><p>{error}</p></div>:<div className="report-sheet"><div className="report-top"><div><div className="eyebrow">SafeStay · Property transparency report</div><h1>{property?.name||report?.property?.name||'Property report'}</h1><p>{report?.property?.address||property?.locality+', '+property?.city||'Address not available'} · Generated {report?.generated_at?new Date(report.generated_at).toLocaleDateString('en-IN'):new Date().toLocaleDateString('en-IN')}</p></div><span className="report-mark"><Shield size={22}/> SafeStay</span></div><div className="summary-box"><strong>{summary}</strong><p>{isPreview?'Preview report: this listing has no connected findings.':checks.length?'This summary reflects the available records below; it is not a safety score.':'No public findings are available yet. That is not evidence of compliance or non-compliance.'}</p></div><h2>What’s available</h2><div className="report-section"><h3><FileSearch size={17}/> Government records</h3>{checks.length?checks.map((c:any)=><div className="report-check" key={c.id}><div className="report-row"><span>{c.category}</span><b className={'status-text '+(c.status==='record_found'?'green-text':'amber-text')}>{c.status.replaceAll('_',' ')}</b></div><p>{c.description}</p><small>{c.source_type==='admin_verified'?'Administrator reviewed':'Official API'}{c.record_date?' · Record date '+new Date(c.record_date).toLocaleDateString():''}{c.retrieved_at?' · Checked '+new Date(c.retrieved_at).toLocaleDateString():''}</small>{c.evidence_sources?.map((s:any,i:number)=>s.source_url?<a className="text-link" href={s.source_url} target="_blank" rel="noreferrer" key={i}>{s.title||'Open source'} <ArrowUpRight size={13}/></a>:null)}</div>):<p>No publishable checks have been saved for this listing.</p>}</div><div className="report-section"><h3><Image size={17}/> Photo inspection</h3><p>{report?.photo_inspections?.length?'Private photo submissions exist; public observations are not included in this report yet.':'No public photo observations are available. Automated analysis is not configured.'}</p></div><div className="report-section"><h3><Users size={17}/> Resident experiences</h3><p>{answers.length} published answer(s) across {(report?.questions||[]).length} question(s).</p>{answers.slice(0,10).map((a:any,i:number)=><div className="report-answer" key={i}><strong>{a.contributor}</strong><span>{a.verification_status==='verified'?'Verified resident':'Community member'}</span><p>{a.body}</p></div>)}</div><div className="report-section"><h3><MessageCircle size={17}/> Reddit discussions</h3>{discussions.length?discussions.map((d:any,i:number)=><p key={i}><strong>{d.title}</strong> · {d.subreddit} <a href={d.original_url} target="_blank" rel="noreferrer">Open original</a></p>):<p>No Reddit discussions are linked to this property report.</p>}</div><h2>Good next steps</h2><ol className="next-steps"><li>Check important records with the issuing authority.</li><li>Visit the property and request an in-person inspection for physical concerns.</li><li>Clarify rent, deposit and refund terms in writing before paying.</li></ol><p className="disclaimer">{disclaimer}</p></div>}</div></Shell>
}function CommunityPage() {
  const {properties:listings,loading,isPreview}=useProperties()
  const [selectedId,setSelectedId]=useState('')
  const navigate=useNavigate()
  const selected=listings.find(p=>p.id===selectedId)
  return <Shell><div className="container page-container"><PageIntro kicker="The inside scoop, minus the name reveal" title="Ask the residents" sub="Choose a listed hostel or PG to open its community and see conversations for that place."/><div className="community-intro"><div className="community-icon"><Users/></div><div><h2>Get the answers the listing skipped.</h2><p>Meals, water, curfew, deposits, Wi-Fi and all the little things.</p></div></div><div className="community-picker"><label htmlFor="community-property">Choose a listed hostel or PG</label><select id="community-property" value={selectedId} onChange={e=>setSelectedId(e.target.value)} disabled={loading||!listings.length}><option value="">{loading?'Loading stays…':'Select a hostel or PG'}</option>{listings.map(p=><option value={p.id} key={p.id}>{p.name} · {p.locality}, {p.city}</option>)}</select><div className="community-picker-actions"><button type="button" className="button button-dark" disabled={!selected} onClick={()=>selected&&navigate('/property/'+selected.id+'?tab=community')}>Open this community <ArrowRight size={15}/></button><button type="button" className="button button-outline" disabled={!selected} onClick={()=>selected&&navigate('/chats?property='+encodeURIComponent(selected.id))}>Join the conversation <MessageCircle size={15}/></button></div><p className="small-note">Private chat is available with verified residents who opted in. They must accept your request before you can message.</p></div>{loading?<div className="empty-state compact"><Sparkles/><p>Loading stays…</p></div>:!listings.length?<div className="empty-state"><Users/><h3>No stays to browse yet</h3><Link className="text-link" to="/explore">Find a stay <ArrowRight size={14}/></Link></div>:<><h2 className="subsection-title">Choose from listed places</h2><div className="property-grid">{listings.slice(0,6).map(p=><PropertyCard key={p.id} p={p}/>)}</div></>}<p className="small-note">{isPreview?'Preview questions stay in this browser. Connect Supabase for moderated public Q&A.':'Community answers are anonymous; report anything that shares private contact details.'}</p></div></Shell>
}function Dashboard() {
  const {properties:listings}=useProperties()
  const {user}=useAuth()
  const [ids,setIds]=useState<string[]>([])
  const [counts,setCounts]=useState({checks:0,chats:0})
  useEffect(()=>{let active=true;async function load(){if(supabase&&user){const [s,v,c]=await Promise.all([supabase.from('saved_properties').select('property_id'),supabase.from('verification_reports').select('id'),supabase.from('chat_requests').select('id')]);if(!active)return;if(!s.error)setIds((s.data||[]).map(x=>x.property_id));setCounts({checks:v.data?.length||0,chats:c.data?.length||0})}else{setIds(savedIds())}}void load();return()=>{active=false}},[user?.id])
  const saved=listings.filter(p=>ids.includes(p.id))
  const recentIds=(()=>{try{return JSON.parse(localStorage.getItem('safestay:recent')||'[]') as string[]}catch{return []}})()
  const recent=recentIds.map(id=>listings.find(p=>p.id===id)).filter((p):p is Property=>Boolean(p))
  return <Shell><div className="container page-container"><PageIntro kicker="Your SafeStay space" title="Your corner of the internet." sub="Keep your shortlist close and pick up where you left off."/><div className="dash-stats"><div><Bookmark/><strong>{saved.length}</strong><span>Saved stays</span></div><div><FileSearch/><strong>{counts.checks}</strong><span>Check requests</span></div><div><MessageCircle/><strong>{counts.chats}</strong><span>Chat requests</span></div></div>{recent.length>0&&<><div className="section-heading compact-heading"><h2>Recently viewed</h2></div><div className="property-grid recent-grid">{recent.slice(0,3).map(p=><PropertyCard key={p.id} p={p}/>)}</div></>}<div className="section-heading compact-heading"><h2>Saved stays</h2><Link className="text-link" to="/explore">Find another <ArrowRight size={15}/></Link></div>{saved.length?<div className="property-grid">{saved.map(p=><PropertyCard key={p.id} p={p}/>)}</div>:<div className="empty-state compact"><Bookmark size={24}/><h3>Shortlist loading…</h3><p>Tap the heart on a place you like. Your saved stays will be waiting here.</p><Link to="/explore" className="text-link">Find a stay <ArrowRight size={15}/></Link></div>}<DashboardScansSection /><div className="dashboard-links"><Link to="/chats"><MessageCircle/> My chats <ArrowRight size={15}/></Link><Link to="/resident"><Users/> Resident corner <ArrowRight size={15}/></Link><Link to="/admin"><Shield/> Staff workspace <ArrowRight size={15}/></Link><Link to="/privacy"><LockKeyhole/> Privacy settings <ArrowRight size={15}/></Link></div>{!user&&<div className="demo-note">Preview saves stay on this device. Sign in to sync them across sessions.</div>}</div></Shell>
}function AuthPage({register=false}:{register?:boolean}) {
  const [email,setEmail]=useState('')
  const [password,setPassword]=useState('')
  const [adult,setAdult]=useState(false)
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [confirmationPending,setConfirmationPending]=useState(false)

  const {user}=useAuth()
  const navigate=useNavigate()
  async function resendConfirmation(){
    if(!supabase||!email){setMessage('Enter the account email first.');return}
    setBusy(true)
    const {error}=await supabase.auth.resend({type:'signup',email,options:{emailRedirectTo:window.location.origin+'/login'}})
    setMessage(error?error.message:'A new confirmation email was sent. Use the newest email link.')
    setBusy(false)
  }
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setMessage('')
    if (!supabase) { setMessage('Supabase is not configured yet. Add the project URL and publishable anon key to .env.local.'); return }
    if (register && !adult) { setMessage('You must be 18 or older to create a private messaging account.'); return }
    setBusy(true)
    try {
      const result = register
        ? await supabase.auth.signUp({email,password,options:{data:{role:'student'},emailRedirectTo:window.location.origin+'/login'}})
        : await supabase.auth.signInWithPassword({email,password})
      if (result.error) { setMessage(result.error.message); if(!register&&result.error.message.toLowerCase().includes('email not confirmed'))setConfirmationPending(true); return }
      if (register && !result.data.session) { setConfirmationPending(true); setMessage('Account created. Check your inbox to confirm your email before signing in.') }
      else { const nextPath=new URLSearchParams(location.search).get('next'); navigate(!register&&nextPath?.startsWith('/')?nextPath:'/dashboard') }
    } catch (e) {
      setMessage(e instanceof Error?e.message:'Could not reach Supabase Auth.')
    } finally { setBusy(false) }
  }
  return <Shell><div className="container page-container auth-wrap"><div className="auth-card"><span className="brand-mark large"><Home/></span><div className="eyebrow">Your next place, with more context</div><h1>{register?'Create your account':'Welcome back'}</h1><p>Keep your shortlist and conversations in one place.</p>{user&&<div className="auth-notice">You are already signed in as {user.email}.</div>}<form onSubmit={submit}><label>Email address<input type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com" required/></label><label>Password<input type="password" autoComplete={register?'new-password':'current-password'} minLength={8} value={password} onChange={e=>setPassword(e.target.value)} placeholder="At least 8 characters" required/></label>{register&&<label className="check-label"><input type="checkbox" checked={adult} onChange={e=>setAdult(e.target.checked)}/> I am 18 or older</label>}<button className="button button-dark full-button" type="submit" disabled={busy}>{busy?'One sec…':'Continue'} <ArrowRight size={15}/></button></form>{confirmationPending&&<button className="button button-outline full-button" type="button" onClick={()=>void resendConfirmation()} disabled={busy}>Resend confirmation email</button>}{message&&<div className="auth-notice" role="status">{message}</div>}{!isSupabaseConfigured&&<div className="auth-notice"><LockKeyhole size={15}/> Add Supabase URL and publishable anon key to enable account access.</div>}<p className="auth-switch">{register?'Already have an account?':'New to SafeStay?'} <Link to={register?'/login':'/register'}>{register?'Log in':'Create an account'}</Link></p><p className="auth-switch"><Link to="/resident">Living at a PG? Start resident verification</Link></p></div></div></Shell>
}function AboutPage(){return <Shell><div className="container page-container"><PageIntro kicker="Clarity before commitment" title="Better questions make better decisions." sub="SafeStay brings different kinds of information together so students and families can decide what to check next."/><div className="about-grid"><div className="about-main"><h2>Evidence, not a verdict.</h2><p>Property listings, public records, photos and resident experiences each offer a different view. SafeStay keeps their sources and limitations visible so you can follow up directly.</p><p>A missing record does not mean a property is illegal. A clear photo does not prove a building is safe. An individual experience may not represent everyone.</p><p>Use the information to ask better questions, verify important details with the issuing authority and seek qualified inspections when needed.</p><div className="callout"><ShieldCheck size={20}/><div><strong>Our principle</strong><p>SafeStay does not certify a property as safe.</p></div></div></div><div className="about-aside"><h3>Four perspectives</h3>{[['01','Official records'],['02','Visible photo observations'],['03','Resident experiences'],['04','Public discussions']].map(([n,t])=><div className="about-row" key={n}><small>{n}</small><strong>{t}</strong><ArrowUpRight size={15}/></div>)}</div></div></div></Shell>}
function SignInPrompt({title}:{title:string}) { return <div className="workspace-empty"><span className="workspace-icon"><LockKeyhole/></span><h2>{title}</h2><p>Sign in to keep private workflows tied to your account.</p><Link className="button button-dark" to={location.pathname==='/chats'&&location.search?'/login?next='+encodeURIComponent(location.pathname+location.search):'/login'}>Sign in <ArrowRight size={15}/></Link></div> }

function ResidentWorkspace() {
  const {user}=useAuth()

  const {properties:listings}=useProperties()
  const [propertyId,setPropertyId]=useState('')
  const [file,setFile]=useState<File|null>(null)
  const [verification,setVerification]=useState<{status:string;property_id:string}|null>(null)
  const [profile,setProfile]=useState<{anonymous_id:string;verification_status:string;property_id:string;optional_bio:string|null;available_for_questions:boolean}|null>(null)
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [loading,setLoading]=useState(Boolean(supabase&&user))
  async function load(){
    if(!supabase||!user){setLoading(false);return}
    const [vr,ap]=await Promise.all([
      supabase.from('resident_verifications').select('status,property_id').eq('user_id',user.id).maybeSingle(),
      supabase.from('anonymous_profiles').select('anonymous_id,verification_status,property_id,optional_bio,available_for_questions').eq('user_id',user.id).maybeSingle()
    ])
    if(vr.error)setMessage(vr.error.message);else if(vr.data){setVerification(vr.data);setPropertyId(vr.data.property_id)}
    if(ap.error)setMessage(ap.error.message);else setProfile(ap.data)
    setLoading(false)
  }
  useEffect(()=>{void load()},[user?.id])
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setMessage('')
    if(!supabase||!user||!file||!propertyId){setMessage('Choose a property, attach one association document and sign in.');return}
    setBusy(true)
    const path=user.id+'/'+crypto.randomUUID()+'-'+file.name.replace(/[^a-zA-Z0-9._-]/g,'_')
    const uploaded=await supabase.storage.from('resident-verification').upload(path,file,{upsert:false,contentType:file.type})
    if(uploaded.error){setMessage(uploaded.error.message);setBusy(false);return}
    const inserted=await supabase.from('resident_verifications').insert({user_id:user.id,property_id:propertyId,private_storage_path:path,status:'pending'})
    if(inserted.error){setMessage('File stored privately, but the verification request failed: '+inserted.error.message);setBusy(false);return}
    setMessage('Your evidence is stored privately and waiting for an authorized reviewer.')
    setBusy(false);await load()
  }
  async function updateProfile(patch:Record<string,unknown>){
    if(!supabase||!user)return
    const {error}=await supabase.from('anonymous_profiles').update(patch).eq('user_id',user.id)
    if(error)setMessage(error.message);else await load()
  }
  if(!user)return <Shell><div className="container page-container"><PageIntro kicker="Resident-only tools" title="Your resident corner" sub="Verify your property link and show up anonymously in the community."/><SignInPrompt title="Sign in to start resident verification"/></div></Shell>
  return <Shell><div className="container page-container"><PageIntro kicker="Your resident corner" title="Your name stays yours." sub="Your public profile uses an auto-generated resident ID. Verification files stay in private storage."/><div className="resident-dashboard"><div className="resident-main-card"><div className="resident-card-top"><span className="resident-avatar"><Users/></span><div><strong>{profile?.anonymous_id||'Resident profile pending'}</strong><small>{profile?.verification_status==='verified'?'Verified resident':verification?.status==='pending'?'Waiting for a review':'Not verified yet'}</small></div><span className={'status-pill '+(profile?.verification_status==='verified'?'resident-green':'amber')}>{profile?.verification_status==='verified'?'✦ Verified':'Review pending'}</span></div>{loading?<p>Loading your resident details…</p>:profile?<><p className="resident-home-label">Your PG: <strong>{listings.find(p=>p.id===profile.property_id)?.name||'Linked property'}</strong></p><label className="availability-toggle"><input type="checkbox" checked={profile.available_for_questions} onChange={e=>void updateProfile({available_for_questions:e.target.checked})}/> I’m available for student questions</label><label className="bio-label">Optional intro (no personal contact details)<textarea maxLength={240} value={profile.optional_bio||''} onChange={e=>setProfile({...profile,optional_bio:e.target.value})} onBlur={()=>void updateProfile({optional_bio:profile.optional_bio})} placeholder="Share a little non-identifying context"/></label><Link className="text-link" to="/chats">Check chat requests <ArrowRight size={14}/></Link></>:verification?<div className="resident-status-note">Your verification is {verification.status}. Your property association is not shown publicly until an authorized review is complete.</div>:<form className="resident-verify-form" onSubmit={submit}><h2>Show you know the place</h2><p>Choose your PG and upload appropriate proof of association. Avoid unrelated identity details where possible.</p><label>Property<select required value={propertyId} onChange={e=>setPropertyId(e.target.value)}><option value="">Choose a place</option>{listings.map(p=><option value={p.id} key={p.id}>{p.name} · {p.locality}</option>)}</select></label><label className="upload-field"><FileText/><span><strong>Add proof of resident association</strong><small>PDF or photo · private and visible only to you and the assigned reviewer</small>{file&&<small>{file.name}</small>}</span><input required type="file" accept=".pdf,image/jpeg,image/png,image/webp" onChange={e=>setFile(e.target.files?.[0]||null)}/></label><button className="button button-dark" disabled={busy}>{busy?'Saving securely…':'Request verification'} <ArrowRight size={15}/></button></form>}</div><aside className="resident-side-card"><div className="eyebrow">Your controls</div><h3>Stay in the loop, stay anonymous.</h3><ul><li>Use only your auto-generated Resident ID publicly.</li><li>You can turn question availability off any time.</li><li>Chat starts only after you accept a request.</li><li>Anyone can report harmful content.</li></ul><Link className="text-link" to="/community">Answer a public question <ArrowRight size={14}/></Link></aside></div>{message&&<div className="auth-notice" role="status">{message}</div>}</div></Shell>
}

function ChatWorkspace() {
  type Request={id:string;requester_id:string;resident_id:string;property_id:string;status:string;created_at:string}
  type Conversation={id:string;status:string;created_at:string;chat_requests:{requester_id:string;resident_id:string;property_id:string}|{requester_id:string;resident_id:string;property_id:string}[]}
  type Message={id:string;sender_id:string;body:string;created_at:string}
  const requestOf=(c:Conversation)=>Array.isArray(c.chat_requests)?c.chat_requests[0]:c.chat_requests
  const {user}=useAuth()

  const {properties:listings}=useProperties()
  const [requests,setRequests]=useState<Request[]>([])
  const [conversations,setConversations]=useState<Conversation[]>([])
  const [selected,setSelected]=useState('')
  const [messages,setMessages]=useState<Message[]>([])
  const [residents,setResidents]=useState<{id:string;anonymous_id:string;property_id:string}[]>([])
  const [residentsLoading,setResidentsLoading]=useState(false)
  const [propertyId,setPropertyId]=useState(()=>new URLSearchParams(location.search).get('property')||'')
  const [residentProfile,setResidentProfile]=useState('')
  const [draft,setDraft]=useState('')
  const [reason,setReason]=useState('')
  const [message,setMessage]=useState('')
  const [loading,setLoading]=useState(Boolean(supabase&&user))
  async function load(){
    if(!supabase||!user){setLoading(false);return}
    const [r,c]=await Promise.all([
      supabase.from('chat_requests').select('id,requester_id,resident_id,property_id,status,created_at').order('created_at',{ascending:false}),
      supabase.from('conversations').select('id,status,created_at,chat_requests(requester_id,resident_id,property_id)').order('created_at',{ascending:false})
    ])
    if(r.error)setMessage(r.error.message);else setRequests((r.data||[]) as Request[])
    if(c.error)setMessage(c.error.message);else setConversations((c.data||[]) as Conversation[])
    setLoading(false)
  }
  async function loadResidents(pid:string){
    if(!supabase||!pid){setResidents([]);setResidentsLoading(false);return}
    setResidentsLoading(true)
    const {data,error}=await supabase.from('public_resident_directory').select('id,anonymous_id,property_id').eq('property_id',pid)
    if(error){setMessage(error.message);setResidents([])}else setResidents(data||[])
    setResidentsLoading(false)
  }
  async function loadMessages(cid:string){
    if(!supabase||!cid)return
    const {data,error}=await supabase.from('messages').select('id,sender_id,body,created_at').eq('conversation_id',cid).order('created_at')
    if(error)setMessage(error.message);else setMessages(data||[])
  }
  useEffect(()=>{void load()},[user?.id])
  useEffect(()=>{void loadResidents(propertyId)},[propertyId])
  useEffect(()=>{if(!selected||!supabase)return;void loadMessages(selected);const channel=supabase.channel('private-messages-'+selected).on('postgres_changes',{event:'INSERT',schema:'public',table:'messages',filter:'conversation_id=eq.'+selected},()=>void loadMessages(selected)).subscribe();return()=>{void supabase?.removeChannel(channel)}},[selected])
  async function createRequest(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!supabase||!user||!residentProfile||!propertyId)return
    const {error}=await supabase.rpc('request_resident_chat',{target_profile:residentProfile,target_property:propertyId})
    if(error)setMessage(error.message);else{setMessage('Request sent to the resident. A private chat opens only if they accept.');setResidentProfile('');await load()}
  }
  async function decide(id:string,accept:boolean){
    if(!supabase)return
    const {data,error}=await supabase.rpc(accept?'accept_chat_request':'reject_chat_request',{request_id:id})
    if(error)setMessage(error.message);else{setMessage(accept?'Request accepted. Your private chat is ready.':'Request declined.');await load();if(accept&&data)setSelected(data)}
  }
  async function send(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!supabase||!selected||!draft.trim())return
    const {error}=await supabase.from('messages').insert({conversation_id:selected,body:draft.trim()})
    if(error)setMessage(error.message);else{setDraft('');await loadMessages(selected)}
  }
  async function blockOther(c:Conversation){
    if(!supabase||!user)return
    const other=requestOf(c).requester_id===user.id?requestOf(c).resident_id:requestOf(c).requester_id
    const {error}=await supabase.from('user_blocks').insert({blocker_id:user.id,blocked_id:other})
    if(error)setMessage(error.message);else setMessage('User blocked. New requests and messages are prevented.')
  }
  async function reportOther(c:Conversation){
    if(!supabase||!user||!reason.trim())return
    const other=requestOf(c).requester_id===user.id?requestOf(c).resident_id:requestOf(c).requester_id
    const {error}=await supabase.from('moderation_reports').insert({reporter_id:user.id,target_type:'user',target_id:other,reason:reason.trim()})
    if(error)setMessage(error.message);else{setMessage('Report sent to moderation.');setReason('')}
  }
  async function endConversation(){
    if(!supabase||!selected)return
    const {error}=await supabase.from('conversations').update({status:'ended',ended_at:new Date().toISOString()}).eq('id',selected)
    if(error)setMessage(error.message);else{setMessage('Conversation ended.');await load()}
  }
  if(!user)return <Shell><div className="container page-container"><PageIntro kicker="Private, accepted-only chats" title="Your chats" sub="No conversation starts until a resident accepts your request."/><SignInPrompt title="Sign in to manage chat requests"/></div></Shell>
  const current=conversations.find(c=>c.id===selected)
  return <Shell><div className="container page-container"><PageIntro kicker="Private, accepted-only chats" title="Your chats" sub="Resident identities stay hidden. Blocked users cannot send new requests or messages."/><div className="chat-request-box"><div><h2>Ask a verified resident</h2><p>Pick a property and send a one-time request. Their anonymous profile is shown, never their name.</p></div><form onSubmit={createRequest}><select required value={propertyId} onChange={e=>setPropertyId(e.target.value)}><option value="">Choose a property</option>{listings.map(p=><option value={p.id} key={p.id}>{p.name} · {p.locality}</option>)}</select><select required disabled={!propertyId} value={residentProfile} onChange={e=>setResidentProfile(e.target.value)}><option value="">{residentsLoading?'Loading residents…':'Choose a resident'}</option>{residents.map(r=><option value={r.id} key={r.id}>{r.anonymous_id}</option>)}</select>{propertyId&&!residentsLoading&&!residents.length&&<p className="small-note">No verified residents are available yet. A resident must be verified by staff and enable chat availability in Resident corner.</p>}<button className="button button-dark" disabled={!residentProfile||residentsLoading}>Request a chat <ArrowRight size={14}/></button></form></div>{message&&<div className="auth-notice" role="status">{message}</div>}<div className="chat-layout"><section className="chat-list"><h2>Requests & conversations</h2>{loading?<p>Loading your chats…</p>:<>{requests.map(r=><div className="chat-list-item" key={r.id}><div><strong>{listings.find(p=>p.id===r.property_id)?.name||'PG conversation'}</strong><small>{r.status==='pending'?(r.resident_id===user.id?'Incoming request':'Waiting for resident'):'Request '+r.status}</small></div>{r.status==='pending'&&r.resident_id===user.id&&<div className="request-actions"><button onClick={()=>void decide(r.id,true)}>Accept</button><button onClick={()=>void decide(r.id,false)}>Decline</button></div>}</div>)}{conversations.map(c=><button className={'chat-list-item chat-select '+(selected===c.id?'selected':'')} key={c.id} onClick={()=>setSelected(c.id)}><div><strong>{listings.find(p=>p.id===requestOf(c).property_id)?.name||'Resident chat'}</strong><small>{c.status==='active'?'Accepted conversation':'Conversation ended'}</small></div><ArrowRight size={14}/></button>)}</>}</section><section className="chat-room">{current?<><div className="chat-room-top"><div><strong>{listings.find(p=>p.id===requestOf(current).property_id)?.name}</strong><small>Private · SafeStay does not display real names</small></div><button className="text-link" onClick={()=>void endConversation()}>End chat</button></div><div className="message-list">{messages.map(m=><div className={'message-bubble '+(m.sender_id===user.id?'mine':'theirs')} key={m.id}><p>{m.body}</p><small>{new Date(m.created_at).toLocaleString()}</small></div>)}</div>{current.status==='active'&&<form className="message-compose" onSubmit={send}><input value={draft} onChange={e=>setDraft(e.target.value)} placeholder="Keep it kind and useful…" maxLength={4000}/><button className="button button-dark" aria-label="Send message"><ArrowRight size={15}/></button></form>}<div className="chat-safety"><input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Reason to report this user"/><button onClick={()=>void reportOther(current)}>Report</button><button onClick={()=>void blockOther(current)}>Block</button></div></>:<div className="empty-state compact"><MessageCircle/><h3>Your conversation goes here</h3><p>Accept a request or select a conversation to see messages.</p></div>}</section></div></div></Shell>
}

function DiscoveryWorkspace(){
  type Scan={id:string;property_id:string|null;status:string;started_at:string;completed_at:string|null;sources_found:number;documents_found:number;search_failures:number;error_summary:string|null;search_name:string;search_address:string|null;search_locality:string;search_city:string;sources:any[];documents:any[]}
  const {session}=useAuth()
  const [scans,setScans]=useState<Scan[]>([])
  const [form,setForm]=useState({name:'',address:'',locality:'',city:'Delhi'})
  const [loading,setLoading]=useState(true)
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  async function api(path:string,init:RequestInit={}){
    const response=await fetch(base+path,{...init,headers:{Authorization:'Bearer '+(session?.access_token||''),'Content-Type':'application/json',...(init.headers||{})}})
    const body=await response.json().catch(()=>({}))
    if(!response.ok)throw new Error(body.detail||'The discovery request failed.')
    return body
  }
  async function load(){
    if(!session){setLoading(false);return}
    try{setScans(await api('/api/sources/discoveries'))}
    catch(e){setMessage(e instanceof Error?e.message:'Could not load discovery scans.')}
    finally{setLoading(false)}
  }
  useEffect(()=>{void load()},[session?.access_token])
  function upsert(scan:Scan){setScans(current=>[scan,...current.filter(item=>item.id!==scan.id)])}
  async function startScan(e:FormEvent<HTMLFormElement>){
    e.preventDefault();setBusy(true);setMessage('Starting the source scan...')
    try{
      const started=await api('/api/sources/discover',{method:'POST',body:JSON.stringify(form)})
      const scanId=started.scan.id
      if(started.cached){const existing=await api('/api/sources/discovery/'+scanId);upsert(existing);setMessage(started.message);return}
      for(let attempt=0;attempt<70;attempt++){
        await new Promise(resolve=>window.setTimeout(resolve,2000))
        const current=await api('/api/sources/discovery/'+scanId)
        upsert(current)
        if(current.status==='completed'||current.status==='partial'){
          setMessage('Scan complete. Review the source and PDF links below, then add the candidate as a draft listing.')
          return
        }
        if(current.status==='failed'){setMessage(current.error_summary||'The scan failed. Check TinyFish configuration and try again.');return}
      }
      setMessage('The scan is still running. Use Refresh results to check its progress.')
    }catch(e){setMessage(e instanceof Error?e.message:'Could not start the source scan.')}
    finally{setBusy(false)}
  }
  async function refreshScan(id:string){
    try{upsert(await api('/api/sources/discovery/'+id));setMessage('Discovery results refreshed.')}
    catch(e){setMessage(e instanceof Error?e.message:'Could not refresh this scan.')}
  }
  async function promote(id:string){
    setBusy(true)
    try{const result=await api('/api/sources/discovery/'+id+'/promote',{method:'POST'});await load();setMessage('Added '+(result.name||'the scanned property')+' to SafeStay as an unpublished draft. Complete and review its listing details before publishing.')}
    catch(e){setMessage(e instanceof Error?e.message:'Could not add the scanned property.')}
    finally{setBusy(false)}
  }
  const mapsUrl=(scan:Scan)=>'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent([scan.search_name,scan.search_address,scan.search_locality,scan.search_city].filter(Boolean).join(' '))
  return <div className="container page-container"><PageIntro kicker="Scan first, list after review" title="Discover a Delhi PG or hostel" sub="Search public sources with TinyFish. Nothing is added to the property listings until you review the scan and promote it."/><form className="discovery-form" onSubmit={e=>void startScan(e)}><label>PG or hostel name<input required minLength={2} maxLength={160} value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Name shown online"/></label><label>Locality<input required minLength={2} maxLength={100} value={form.locality} onChange={e=>setForm({...form,locality:e.target.value})} placeholder="Area in Delhi"/></label><label>City<input required value={form.city} onChange={e=>setForm({...form,city:e.target.value})}/></label><label>Address, if known<input value={form.address} onChange={e=>setForm({...form,address:e.target.value})} placeholder="Street or landmark"/></label><button className="button button-dark" disabled={busy}>{busy?'Scanning public sources...':'Search and scan with TinyFish'} <ArrowRight size={14}/></button></form>{message&&<div className="auth-notice" role="status">{message}</div>}<div className="discovery-results-heading"><h2>Scanned candidates</h2><button className="button button-outline" onClick={()=>void load()}>Refresh results</button></div>{loading?<div className="empty-state compact"><Sparkles/><p>Loading saved discovery scans...</p></div>:scans.length?scans.map(scan=><article className="discovery-scan-card" key={scan.id}><div className="discovery-scan-heading"><div><small>{scan.search_locality} · {scan.search_city}</small><h3>{scan.search_name}</h3><p>{scan.search_address||'No street address supplied'}</p></div><span className={'scan-status scan-'+scan.status}>{scan.status}</span></div><p className="source-scan-meta">Started {new Date(scan.started_at).toLocaleString()} · {scan.sources_found} source(s) · {scan.documents_found} PDF link(s){scan.search_failures?` · ${scan.search_failures} fetch/search issue(s)`:''}</p><div className="discovery-result-actions"><a className="text-link" href={mapsUrl(scan)} target="_blank" rel="noreferrer">Check name and location on Google Maps <ArrowUpRight size={14}/></a>{scan.status==='running'&&<button className="button button-outline" onClick={()=>void refreshScan(scan.id)}>Refresh results</button>}{scan.property_id?<span>Added as an unpublished draft</span>:<button className="button button-dark" disabled={busy||!['completed','partial'].includes(scan.status)} onClick={()=>void promote(scan.id)}>Add scanned candidate as draft <ArrowRight size={14}/></button>}</div>{scan.error_summary&&<p className="auth-notice">{scan.error_summary}</p>}{scan.documents?.length>0&&<section className="discovery-evidence"><h4>Public documents and PDFs</h4>{scan.documents.map((doc:any)=><p key={doc.id}><strong>{doc.document_type}</strong> · <a href={doc.document_url} target="_blank" rel="noreferrer">{doc.title||'Open original PDF'} <ArrowUpRight size={13}/></a> · match {doc.match_status}</p>)}</section>}{scan.sources?.length>0&&<section className="discovery-evidence"><h4>Source pages</h4><div className="discovery-source-grid">{scan.sources.map((source:any)=><article key={source.id}><small>{source.source_type} · {source.site_name}</small><a href={source.source_url} target="_blank" rel="noreferrer">{source.title} <ArrowUpRight size={13}/></a><p>{source.excerpt||'Open the original page to inspect the source.'}</p></article>)}</div></section>}</article>):<div className="empty-state compact"><FileSearch/><h3>No candidates scanned yet</h3><p>Search for a property above. The public listings stay empty until a staff member promotes a completed scan.</p></div>}</div>
}

function AdminWorkspace() {
  const {user,session}=useAuth()
  const [section,setSection]=useState('reviews')
  const [verifications,setVerifications]=useState<any[]>([])
  const [residents,setResidents]=useState<any[]>([])
  const [moderation,setModeration]=useState<any[]>([])
  const [propertyClaims,setPropertyClaims]=useState<any[]>([])
  const [pendingPhotos,setPendingPhotos]=useState<any[]>([])
  const [propertiesList,setPropertiesList]=useState<any[]>([])
  const [documentUrl,setDocumentUrl]=useState('')
  const [message,setMessage]=useState('Loading the staff workspace…')
  async function api(path:string,init:RequestInit={}) {
    const headers:Record<string,string>={Authorization:'Bearer '+(session?.access_token||''),...(init.headers as Record<string,string>||{})}
    if(!(init.body instanceof FormData))headers['Content-Type']='application/json'
    const response=await fetch(base+path,{...init,headers})
    const body=await response.json().catch(()=>({}))
    if(!response.ok)throw new Error(body.detail||'The staff request failed.')
    return body
  }
  async function load(){
    if(!session){setMessage('Sign in with an authorized SafeStay admin account.');return}
    try{const [v,r,m,p,c,ph]=await Promise.all([api('/api/admin/verifications'),api('/api/admin/residents'),api('/api/admin/moderation'),api('/api/admin/properties'),api('/api/admin/property-claims'),api('/api/admin/property-photos')]);setVerifications(v);setResidents(r);setModeration(m);setPropertiesList(p);setPropertyClaims(c);setPendingPhotos(ph);setMessage('')}
    catch(e){setMessage(e instanceof Error?e.message:'Staff workspace unavailable.')}
  }
  useEffect(()=>{void load()},[session?.access_token])
  async function claim(id:string){
    try{const result=await api('/api/admin/residents/'+id+'/claim',{method:'POST'});setDocumentUrl(result.document_url||'');setMessage(result.document_url?'Case claimed. Evidence access expires in three minutes.':'Case claimed; no document was attached.');await load()}
    catch(e){setMessage(e instanceof Error?e.message:'Could not claim this case.')}
  }
  async function decide(id:string,status:string){
    try{await api('/api/admin/residents/'+id,{method:'PATCH',body:JSON.stringify({status})});setMessage('Resident status updated.');setDocumentUrl('');await load()}
    catch(e){setMessage(e instanceof Error?e.message:'Could not update status.')}
  }
  async function moderate(id:string,status:string){
    try{await api('/api/admin/moderation/'+id,{method:'PATCH',body:JSON.stringify({status})});setMessage('Moderation case updated.');await load()}
    catch(e){setMessage(e instanceof Error?e.message:'Could not update report.')}
  }
  async function reviewOwnerClaim(id:string,status:string){
    try{await api('/api/admin/property-claims/'+id,{method:'PATCH',body:JSON.stringify({status})});setMessage('Owner claim '+status+'.');await load()}
    catch(e){setMessage(e instanceof Error?e.message:'Could not review owner claim.')}
  }
  async function reviewPhoto(id:string,status:string){
    try{await api('/api/admin/property-photos/'+id,{method:'PATCH',body:JSON.stringify({status})});setMessage('Photo '+status+'.');await load()}
    catch(e){setMessage(e instanceof Error?e.message:'Could not review photo.')}
  }
  async function addCheck(e:FormEvent<HTMLFormElement>,reportId:string){
    e.preventDefault();const form=new FormData(e.currentTarget)
    const body={category:String(form.get('category')||''),status:String(form.get('status')||'needs_verification'),description:String(form.get('description')||''),source_url:String(form.get('source_url')||'')||null}
    try{await api('/api/admin/verifications/'+reportId+'/checks',{method:'POST',body:JSON.stringify(body)});setMessage('Source-backed check added.');await load()}
    catch(err){setMessage(err instanceof Error?err.message:'Could not save finding.')}
  }
  async function togglePublished(p:any){
    const body={name:p.name,address:p.address,city:p.city,locality:p.locality,nearby_college:p.nearby_college,monthly_rent:p.monthly_rent,property_type:p.property_type,sharing_type:p.sharing_type,amenities:p.amenities||[],published:!p.published}
    try{await api('/api/admin/properties/'+p.id,{method:'PATCH',body:JSON.stringify(body)});setMessage('Listing visibility updated.');await load()}
    catch(err){setMessage(err instanceof Error?err.message:'Could not update listing.')}
  }
  async function uploadPhoto(p:any,file?:File){
    if(!file)return
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)){setMessage('Choose a JPG, PNG or WebP photo.');return}
    if(file.size>15*1024*1024){setMessage('This photo is over the 15 MB limit. Choose a smaller image.');return}
    const body=new FormData();body.append('file',file)
    try{await api('/api/admin/properties/'+p.id+'/photos',{method:'POST',body});setMessage('Property photo uploaded.');await load()}
    catch(err){setMessage(err instanceof Error?err.message:'Could not upload property photo.')}
  }
  async function scanWebSources(p:any){
    setMessage('Starting a source scan for '+p.name+'…')
    try{
      const started=await api('/api/sources/property/'+p.id+'/scan',{method:'POST'})
      if(started.cached){setMessage(started.message);return}
      const scanId=started.scan.id
      for(let attempt=0;attempt<30;attempt++){
        await new Promise(resolve=>window.setTimeout(resolve,2000))
        const current=await api('/api/sources/scan/'+scanId)
        if(current.status==='completed'||current.status==='partial'){
          setMessage('Scan complete for '+p.name+': '+current.sources_found+' source(s), '+current.documents_found+' PDF link(s). Open the property Sources tab to review them.')
          return
        }
        if(current.status==='failed'){
          setMessage(current.error_summary||'The source scan failed. Check source scan configuration and try again.')
          return
        }
      }
      setMessage('The scan is still running. Check the property Sources tab shortly.')
    }catch(err){setMessage(err instanceof Error?err.message:'Could not start the source scan.')}
  }
  if(!user)return <Shell><div className="container page-container"><PageIntro kicker="Restricted tools" title="Staff workspace" sub="Admin and moderator accounts only. Identity evidence is assigned to one reviewer; private messages are not available here."/><SignInPrompt title="Sign in with an authorized staff account"/></div></Shell>
  if(section==='discover')return <Shell><div className="admin-tabs"><button onClick={()=>setSection('reviews')}>Back to staff workspace</button></div><DiscoveryWorkspace/></Shell>
  return <Shell><div className="container page-container"><PageIntro kicker="Restricted tools" title="Staff workspace" sub="Manage listing details and evidence, resident review and reports. Private conversations stay private."/><div className="admin-tabs">{[['discover','Discover'],['reviews','Verification'],['residents','Residents'],['claims','Owner claims'],['photos','Photo review'],['moderation','Moderation'],['properties','Properties']].map(([v,l])=><button className={section===v?'active':''} key={v} onClick={()=>setSection(v)}>{l}</button>)}</div>{message&&<div className="auth-notice" role="status">{message}</div>}{documentUrl&&<a className="review-document-link" href={documentUrl} target="_blank" rel="noreferrer"><LockKeyhole size={15}/> Open assigned resident evidence (expires shortly) <ArrowUpRight size={14}/></a>}<div className="admin-list">{section==='reviews'?verifications.map(v=><article className="admin-row" key={v.id}><div><strong>{v.property_name}</strong><small>{v.city} · {v.summary_status} · submitted {new Date(v.created_at).toLocaleDateString()}</small><p>{v.address}</p>{(v.verification_checks||[]).map((c:any)=><span className="admin-check" key={c.id}>{c.category}: {c.status}</span>)}<form className="admin-check-form" onSubmit={e=>void addCheck(e,v.id)}><input name="category" placeholder="Check category" required/><select name="status" defaultValue="needs_verification"><option value="record_found">Record found</option><option value="not_found">Not found</option><option value="could_not_check">Could not check</option><option value="needs_verification">Needs verification</option></select><textarea name="description" placeholder="Finding and what was checked" required/><input name="source_url" type="url" placeholder="https://official-source.gov.in"/><button className="button button-outline">Add dated finding <ArrowRight size={13}/></button></form></div></article>):section==='residents'?residents.map(r=><article className="admin-row" key={r.id}><div><strong>Resident verification · {r.status}</strong><small>Property ID {r.property_id} · submitted {new Date(r.created_at).toLocaleDateString()}</small></div><div className="admin-actions"><button onClick={()=>void claim(r.id)}>Claim case</button>{r.assigned_to===user.id&&<><button onClick={()=>void decide(r.id,'verified')}>Verify</button><button onClick={()=>void decide(r.id,'rejected')}>Reject</button></>}</div></article>):section==='claims'?propertyClaims.map(c=><article className="admin-row" key={c.id}><div><strong>Owner claim · {c.property?.name}</strong><small>{c.property?.city} · {c.property?.locality} · submitted {new Date(c.created_at).toLocaleDateString()}</small><p>{c.claim_note||'No note provided.'}</p><a className="text-link" href={c.official_website_url} target="_blank" rel="noreferrer">Review claimed website <ArrowUpRight size={13}/></a>{c.evidence_url&&<a className="text-link" href={c.evidence_url} target="_blank" rel="noreferrer">Open private claim evidence <ArrowUpRight size={13}/></a>}</div><div className="admin-actions"><button onClick={()=>void reviewOwnerClaim(c.id,'verified')}>Verify claim</button><button onClick={()=>void reviewOwnerClaim(c.id,'rejected')}>Reject</button></div></article>):section==='photos'?pendingPhotos.map(photo=><article className="admin-row" key={photo.id}><div>{photo.photo_url&&<img className="pending-photo-preview" src={photo.photo_url} alt={photo.caption||'Submitted property photo'}/>}<strong>{photo.photo_source==='owner'?'Owner supplied photo':'Resident submitted photo'} · {photo.property?.name}</strong><small>{photo.property?.city} · {photo.property?.locality} · submitted {new Date(photo.created_at).toLocaleDateString()}</small>{photo.caption&&<p>{photo.caption}</p>}</div><div className="admin-actions"><button onClick={()=>void reviewPhoto(photo.id,'approved')}>Approve</button><button onClick={()=>void reviewPhoto(photo.id,'rejected')}>Reject</button></div></article>):section==='moderation'?moderation.map(r=><article className="admin-row" key={r.id}><div><strong>Reported {r.target_type}</strong><small>{r.status} · {new Date(r.created_at).toLocaleDateString()}</small><p>{r.reason}</p></div><div className="admin-actions"><button onClick={()=>void moderate(r.id,'reviewing')}>Review</button><button onClick={()=>void moderate(r.id,'resolved')}>Resolve</button><button onClick={()=>void moderate(r.id,'dismissed')}>Dismiss</button></div></article>):<>{propertiesList.map(p=><article className="admin-row" key={p.id}><div><strong>{p.name}</strong><small>{p.city} · {p.locality} · {p.published?'Published':'Draft'}</small><p>{p.address}</p></div><div className="admin-actions"><button className="button button-outline" onClick={()=>void scanWebSources(p)}>Scan public sources</button><label className="admin-photo-upload">Add photo<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>void uploadPhoto(p,e.target.files?.[0])}/></label><button onClick={()=>void togglePublished(p)}>{p.published?'Unpublish':'Publish'}</button></div></article>)}</>}{!message&&!((section==='reviews'&&verifications.length)||(section==='residents'&&residents.length)||(section==='moderation'&&moderation.length)||(section==='claims'&&propertyClaims.length)||(section==='photos'&&pendingPhotos.length)||(section==='properties'&&propertiesList.length))&&<div className="empty-state compact"><Check/><h3>All caught up</h3><p>There are no items in this queue.</p></div>}</div></div></Shell>
}function TermsPage(){return <Shell><div className="container page-container"><PageIntro kicker="The fine print" title="Use SafeStay as a starting point." sub="Listings, records, photos and community posts have different sources and limits."/><div className="about-main"><h2>Use information thoughtfully</h2><p>SafeStay provides information and preliminary observations to support informed accommodation decisions. It does not certify structural safety, legal compliance or property suitability. Users should independently verify important information and seek qualified professional inspections where necessary.</p><p>Third-party content belongs to its original publishers. Check official sources and property terms directly before making payments or commitments.</p><p>Google Maps opens directly in a new tab for reviews. SafeStay does not call Google Places API or store Google review content.</p></div></div></Shell>}
function ContactPage(){return <Shell><div className="container page-container"><PageIntro kicker="Say hi" title="Need a hand?" sub="For product feedback, corrections or support, reach the SafeStay team."/><div className="about-main"><h2>Contact</h2><p>Email <a className="text-link" href="mailto:hello@safestay.app">hello@safestay.app</a></p><p>For a property correction, include its SafeStay listing link and a source so we can review the request.</p></div></div></Shell>}function GuardedWorkspace({kind}:{kind:'chats'|'resident'|'admin'}) {
  if(kind==='chats')return <ChatWorkspace/>
  if(kind==='resident')return <ResidentWorkspace/>
  return <AdminWorkspace/>
}function App(){return <Routes><Route path="/" element={<HomePage/>}/><Route path="/explore" element={<ExplorePage/>}/><Route path="/sources" element={<SourcesDirectoryPage/>}/><Route path="/scan/:scanId" element={<ScanReportPage Shell={Shell} CommunityPanel={Community}/>}/><Route path="/property/:id" element={<PropertyPage/>}/><Route path="/verify" element={<VerifyPage/>}/><Route path="/inspection" element={<InspectionPage/>}/><Route path="/report/:id" element={<ReportPage/>}/><Route path="/community" element={<CommunityPage/>}/><Route path="/reddit" element={<ExplorePage forcedMode="reddit"/>}/><Route path="/dashboard" element={<Dashboard/>}/><Route path="/chats" element={<GuardedWorkspace kind="chats"/>}/><Route path="/resident" element={<GuardedWorkspace kind="resident"/>}/><Route path="/admin" element={<GuardedWorkspace kind="admin"/>}/><Route path="/login" element={<AuthPage/>}/><Route path="/register" element={<AuthPage register/>}/><Route path="/about" element={<AboutPage/>}/><Route path="/privacy" element={<Shell><div className="container page-container"><PageIntro kicker="Your information matters" title="Privacy at SafeStay" sub="SafeStay separates resident verification details, user uploads and public source links. Provider data handling is described below."/><p className="disclaimer">When Supabase is configured, sensitive verification details should be stored separately behind Row Level Security policies, with public anonymous profiles containing no names or contact details.</p><p className="disclaimer">For Google reviews, SafeStay links directly to Google Maps search in a new tab without collecting or storing Google review content.</p></div></Shell>}/><Route path="/terms" element={<TermsPage/>}/><Route path="/contact" element={<ContactPage/>}/><Route path="*" element={<HomePage/>}/></Routes>}
export default App
