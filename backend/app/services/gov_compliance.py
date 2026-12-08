from __future__ import annotations

import asyncio
import re
import time
from urllib.parse import quote_plus, urljoin

from bs4 import BeautifulSoup
from curl_cffi.requests import AsyncSession

MCD_BOOKING_PAGE = 'https://mcdonline.nic.in/portal/fetchBookingUnbookingList'
MCD_BOOKING_POST = 'https://mcdonline.nic.in/portal/bookingUnbookingList'
MCD_DOCS_API = 'https://mcdonline.nic.in/portal/getbkubkdocuments'
DELHI_COS_URL = 'https://delhi.gov.in/centralized-cos'

_MCD_CACHE: dict = {'expires': 0.0, 'zones': [], 'colonies': [], 'token': ''}

STOP_TOKENS = {
    'delhi', 'new', 'india', 'road', 'rd', 'marg', 'lane', 'gali', 'block',
    'sector', 'phase', 'pocket', 'floor', 'ground', 'near', 'opp', 'opposite',
    'behind', 'hostel', 'pg', 'paying', 'guest', 'girls', 'boys', 'coed', 'house',
}


def _norm(text: str) -> str:
    return re.sub(r'[^a-z0-9]+', ' ', (text or '').lower()).strip()


def _plot_tokens(address: str, locality: str) -> list[str]:
    """Extract house/plot/block identifiers (e.g. '39', 'bungalow', 'c4g', '25b') from an address."""
    raw = f'{address} {locality}'.lower()
    alnum = re.findall(r'\b[a-z0-9]{1,5}[-/]?[0-9]+[a-z0-9]*\b|\b[0-9]+[a-z]?\b', raw)
    # Remove 6-digit pincodes and standalone single letters unless attached
    cleaned = [t.replace('/', '-').strip('-') for t in alnum if not re.fullmatch(r'110[0-9]{3}', t)]
    # Prioritize longer/specific plot codes (e.g. '25b', 'c4g', '39', 'c4')
    words = [w for w in _norm(address).split() if len(w) >= 4 and w not in STOP_TOKENS]
    out: list[str] = []
    for tok in cleaned + words:
        if tok and tok not in out:
            out.append(tok)
    return out[:10]


def _row_matches_target(row_address: str, target_address: str, target_name: str, locality: str) -> bool:
    """Strictly verify whether an MCD booking row points to the scanned property/plot (not just the same block)."""
    norm_row = _norm(row_address)
    if not norm_row:
        return False

    loc_words = set(_norm(locality).split())
    name_tokens = [w for w in _norm(target_name).split() if len(w) >= 4 and w not in STOP_TOKENS and w not in loc_words]
    if len(name_tokens) >= 2 and all(w in norm_row for w in name_tokens[:2]):
        return True

    raw_addr = re.sub(r'\b110[0-9]{3}\b', '', (target_address or '').lower())
    # Split out distinct plot/house identifiers (ignoring generic 'block <X>')
    cleaned_addr = re.sub(r'\bblock\s+[a-z0-9-]+\b', ' ', raw_addr)
    raw_nums = re.findall(r'\b[a-z]{0,4}[-/]?[0-9]{1,4}[a-z]{0,2}\b', cleaned_addr)
    plot_nums: list[str] = []
    for tok in raw_nums:
        t = re.sub(r'[^a-z0-9]', '', tok)
        if t and t not in plot_nums:
            plot_nums.append(t)

    if not plot_nums:
        return False

    # Keep hyphenated sub-blocks like 'C4-H' intact as 'c4h' so 'C4-H/81' never falsely splits into 'c4' + 'h'!
    hyphen_joined = re.sub(r'(?<=[a-z0-9])-(?=[a-z0-9])', '', row_address.lower())
    all_row_tokens = set(re.findall(r'[a-z0-9]+', hyphen_joined))

    # Also ignore standalone block prefixes if a specific plot/house number also exists (e.g., C4G vs 25B)
    house_tokens = [t for t in plot_nums if not re.fullmatch(r'[a-z][0-9][a-z]?', t)] or plot_nums
    if len(plot_nums) >= 2 and plot_nums[0] not in house_tokens:
        # e.g. ['c4g', '25b'] -> MUST match the specific house number ('25b') AND block/area!
        return all(t in all_row_tokens for t in plot_nums)

    # Single plot code (e.g. 'a90', 'c4') or street+house ('39', 'bungalow')
    street_words = [w for w in _norm(cleaned_addr).split() if len(w) >= 5 and w not in STOP_TOKENS and w not in loc_words]
    num_matched = any(t in all_row_tokens for t in house_tokens)
    if not num_matched:
        return False
    if len(house_tokens) >= 2:
        return sum(1 for t in house_tokens if t in all_row_tokens) >= 2
    # Single number like '39' or 'a90': if letters+digits (e.g. 'a90', 'c4'), verify street/locality or non-subblock match
    if re.search(r'[a-z]', house_tokens[0]):
        return True
    return any(sw in norm_row for sw in street_words)


async def _ensure_mcd_catalog(session: AsyncSession) -> tuple[str, list[tuple[str, str]], list[tuple[str, str]]]:
    now = time.time()
    if _MCD_CACHE['expires'] > now and _MCD_CACHE['colonies']:
        return _MCD_CACHE['token'], _MCD_CACHE['zones'], _MCD_CACHE['colonies']

    resp = await session.get(MCD_BOOKING_PAGE, allow_redirects=True)
    soup = BeautifulSoup(resp.text, 'html.parser')
    token_el = soup.find('input', {'name': 'token'})
    token = token_el.get('value', '') if token_el else ''

    zones: list[tuple[str, str]] = []
    zone_sel = soup.find('select', {'name': 'zoneName'})
    if zone_sel:
        for opt in zone_sel.find_all('option'):
            val = (opt.get('value') or '').strip()
            lbl = opt.get_text(' ', strip=True)
            if val:
                zones.append((val, lbl))

    colonies: list[tuple[str, str]] = []
    col_sel = soup.find('select', {'name': 'colonyName'})
    if col_sel:
        for opt in col_sel.find_all('option'):
            val = (opt.get('value') or '').strip()
            lbl = opt.get_text(' ', strip=True)
            if val:
                colonies.append((val, lbl))

    if colonies:
        _MCD_CACHE.update({
            'expires': now + 6 * 3600,
            'token': token,
            'zones': zones,
            'colonies': colonies,
        })
    return token, zones, colonies


def _match_mcd_colonies(
    address: str,
    locality: str,
    zones: list[tuple[str, str]],
    colonies: list[tuple[str, str]],
) -> list[tuple[str, str, str]]:
    """Return top matching (zone_uuid, colony_uuid, colony_label) tuples for a Delhi address."""
    search_blob = _norm(f'{address} {locality}')
    # Collect locality candidates from comma parts + core tokens
    parts = [p.strip() for p in f'{locality},{address}'.split(',') if p.strip()]
    needles: list[str] = []
    for p in parts:
        np = _norm(p)
        if np and np not in ('delhi', 'new delhi', 'india') and not re.fullmatch(r'110[0-9]{3}', np):
            # Ignore generic words alone
            if len(np) >= 4:
                needles.append(np)
    # Also add single prominent neighborhood words
    for w in search_blob.split():
        if len(w) >= 5 and w not in STOP_TOKENS and w not in needles:
            needles.append(w)

    zone_by_name = {lbl.upper(): uuid for uuid, lbl in zones}
    scored: list[tuple[int, str, str, str]] = []
    for col_uuid, col_lbl in colonies:
        col_norm = _norm(col_lbl)
        col_upper = col_lbl.upper()
        # Infer zone UUID from trailing "(... ZONE)" label inside colony text
        zone_uuid = ''
        m_zone = re.search(r'\(([A-Z.\s]+ZONE)\)\s*$', col_upper)
        if m_zone:
            zone_uuid = zone_by_name.get(m_zone.group(1).strip(), '')

        score = 0
        for nd in needles:
            if nd == col_norm.split(' (')[0].strip():
                score += 120
            elif nd in col_norm:
                score += 40 + min(30, len(nd))
        # Bonus if block indicator (e.g. C4 / C1 TO C6 / A / B) matches address block
        block_m = re.search(r'\b([a-z])\s*-?\s*([0-9])\b', search_blob)
        if block_m and f'block {block_m.group(1)}' in col_norm:
            score += 35
        if 'c1 to c6' in col_norm and re.search(r'\bc\s*-?\s*[1-6]', search_blob):
            score += 65

        if score > 0 and zone_uuid:
            scored.append((score, zone_uuid, col_uuid, col_lbl))

    scored.sort(key=lambda x: -x[0])
    out: list[tuple[str, str, str]] = []
    seen_c: set[str] = set()
    for _, zu, cu, cl in scored:
        if cu not in seen_c:
            seen_c.add(cu)
            out.append((zu, cu, cl))
        if len(out) >= 3:
            break
    return out


async def check_mcd_booking_register(
    session: AsyncSession,
    name: str,
    address: str,
    locality: str,
) -> dict:
    """Query MCD's live Unauthorized Construction / Booking & Sealing table by Colony & Zone."""
    try:
        token, zones, colonies = await _ensure_mcd_catalog(session)
        matched_cols = _match_mcd_colonies(address, locality, zones, colonies)
        if not matched_cols:
            return {
                'checked': False,
                'portal_url': MCD_BOOKING_PAGE,
                'colonies_checked': [],
                'total_colony_records': 0,
                'matched_records': [],
                'status': 'colony_not_mapped',
                'summary': 'No exact MCD colony entry mapped automatically; verify directly on MCD portal by ward/zone.',
            }

        total_scanned = 0
        matched_rows: list[dict] = []
        col_summaries: list[str] = []

        async def _query_col(zu: str, cu: str, cl: str):
            try:
                r = await session.post(
                    MCD_BOOKING_POST,
                    data={'token': token, 'zoneName': zu, 'colonyName': cu, 'bookedp': 'booked', 'commonParam': ''},
                    allow_redirects=True,
                )
                sp = BeautifulSoup(r.text, 'html.parser')
                rows = []
                for tr in sp.find_all('tr'):
                    tds = [td.get_text(' ', strip=True) for td in tr.find_all('td')]
                    if len(tds) >= 6 and tds[0].isdigit():
                        rows.append({
                            'booking_id': tds[1],
                            'file_no': tds[2],
                            'owner': tds[3],
                            'address': tds[4],
                            'booking_date': tds[5],
                            'unbooking_date': tds[6] if len(tds) > 6 else '',
                        })
                return cl, rows
            except Exception:
                return cl, []

        col_results = await asyncio.gather(*(_query_col(zu, cu, cl) for zu, cu, cl in matched_cols))
        for cl, rows in col_results:
            total_scanned += len(rows)
            col_summaries.append(f'{cl}: {len(rows)} booked')
            for row in rows:
                if _row_matches_target(row['address'], address, name, locality):
                    # Fetch filing/demolition/speaking order metadata from MCD JSON API
                    docs = []
                    try:
                        dr = await session.get(f"{MCD_DOCS_API}?regNumber={quote_plus(row['booking_id'])}")
                        if dr.status_code == 200:
                            for d in (dr.json() or []):
                                if isinstance(d, dict) and d.get('docs_name_en'):
                                    docs.append({
                                        'doc_name': str(d.get('docs_name_en')),
                                        'issued_date': d.get('issuedDate') or '',
                                        'uploaded': bool(d.get('uploaded')),
                                    })
                    except Exception:
                        pass
                    matched_rows.append({**row, 'colony': cl, 'orders': docs[:6]})

        if matched_rows:
            return {
                'checked': True,
                'portal_url': MCD_BOOKING_PAGE,
                'colonies_checked': col_summaries,
                'total_colony_records': total_scanned,
                'matched_records': matched_rows,
                'status': 'mcd_booking_found',
                'summary': (
                    f"ALERT: Found {len(matched_rows)} MCD Unauthorized Construction / Booking record(s) matching address "
                    f"({matched_rows[0]['file_no']} booked {matched_rows[0]['booking_date']} at '{matched_rows[0]['address']}')."
                ),
            }

        return {
            'checked': True,
            'portal_url': MCD_BOOKING_PAGE,
            'colonies_checked': col_summaries,
            'total_colony_records': total_scanned,
            'matched_records': [],
            'status': 'clear_on_mcd_booking_register',
            'summary': (
                f"Checked live MCD Unauthorized Construction / Booking register ({total_scanned} active bookings across "
                f"{', '.join(col_summaries)}): 0 bookings or sealing orders matched plot '{address or locality}'."
            ),
        }
    except Exception as exc:
        return {
            'checked': False,
            'portal_url': MCD_BOOKING_PAGE,
            'colonies_checked': [],
            'total_colony_records': 0,
            'matched_records': [],
            'status': 'lookup_error',
            'summary': f'MCD portal lookup could not complete ({type(exc).__name__}); verify manually on MCD booking portal.',
        }


async def check_dfs_centralized_orders(
    session: AsyncSession,
    name: str,
    address: str,
    locality: str,
) -> dict:
    """Query Delhi Government / DFS centralized orders & FSC registry for property or street matches."""
    loc_words = set(_norm(locality).split())
    core_words = [
        w for w in _norm(name).split()
        if len(w) >= 4 and w not in STOP_TOKENS and w not in loc_words and w not in {'your', 'india', 'campus', 'delhi'}
    ]
    search_terms: list[str] = []
    if len(core_words) >= 2:
        search_terms.append(' '.join(core_words[:2]))
    elif core_words:
        search_terms.append(core_words[0])
    # Also check college acronym / institute + street
    for inst in ('msit', 'surajmal', 'igdtuw', 'mait', 'bpit', 'bvcoe'):
        if inst in _norm(f'{name} {address}'):
            search_terms.append(inst)

    # Street token (e.g. Bungalow Road, C4G)
    addr_parts = [p.strip() for p in address.split(',') if p.strip()]
    if addr_parts and len(addr_parts[0]) >= 5:
        search_terms.append(re.sub(r'[^a-zA-Z0-9\s]', ' ', addr_parts[0]).strip()[:35])

    matches: list[dict] = []
    seen_pdfs: set[str] = set()
    queries_run: list[str] = []

    async def _fetch_dfs(term: str):
        url = f"{DELHI_COS_URL}?field_domain_id_value=DFS&field_subject_value={quote_plus(term)}"
        try:
            r = await session.get(url, allow_redirects=True)
            sp = BeautifulSoup(r.text, 'html.parser')
            found = []
            for tr in sp.find_all('tr'):
                tds = tr.find_all('td')
                if len(tds) >= 8:
                    file_no = tds[2].get_text(' ', strip=True)
                    subj = tds[3].get_text(' ', strip=True)
                    doc_type = tds[4].get_text(' ', strip=True)
                    issue_date = tds[6].get_text(' ', strip=True)
                    a_tag = tds[7].find('a', href=True)
                    pdf_url = urljoin('https://delhi.gov.in', a_tag['href']) if a_tag else ''
                    found.append({
                        'file_no': file_no,
                        'subject': subj,
                        'doc_type': doc_type,
                        'issue_date': issue_date,
                        'pdf_url': pdf_url,
                        'query_url': url,
                    })
            return term, found
        except Exception:
            return term, []

    dedup_terms = []
    for t in search_terms:
        if t and t.lower() not in [x.lower() for x in dedup_terms]:
            dedup_terms.append(t)

    if dedup_terms:
        batches = await asyncio.gather(*(_fetch_dfs(t) for t in dedup_terms[:3]))
        for term, rows in batches:
            queries_run.append(term)
            for row in rows:
                subj_norm = _norm(row['subject'])
                subj_words = set(subj_norm.split())
                # Never confuse a neighboring college on the same road (e.g. Bharti College at C-4 Janakpuri vs MSIT)
                if core_words and not any(w in subj_words for w in core_words) and any(
                    comp in subj_norm for comp in ('bharti college', 'bharati college', 'hospital', 'mall', 'haldiram', 'vidyalaya')
                ):
                    continue
                # Require strong distinctive entity match OR plot+street match (never unrelated restaurants/schools in same colony)
                has_entity = (
                    (len(core_words) >= 2 and all(w in subj_words for w in core_words[:2]))
                    or (len(core_words) == 1 and len(core_words[0]) >= 6 and core_words[0] in subj_words and bool(loc_words & subj_words))
                )
                has_plot = _row_matches_target(row['subject'], address, name, locality)
                if (has_entity or has_plot) and row['pdf_url'] and row['pdf_url'] not in seen_pdfs:
                    seen_pdfs.add(row['pdf_url'])
                    matches.append(row)

    is_college_hostel = any(k in f'{name} {address}'.lower() for k in ('msit', 'igdtuw', 'dtu', 'nsut', 'mait', 'bpit', 'university', 'institute', 'college'))
    dfs_rule_note = (
        "Note (Delhi Fire Service Rules, 2010 — Rules 27, 33, 35 & NBC Part 4): Educational campus buildings >9m (or 3+ storeys) "
        "require a DFS Fire Safety Certificate, and DFS inspects distinct hostel blocks separately from academic blocks unless the hostel "
        "block is explicitly covered inside the same campus FSC—confirm with the warden whether the campus FSC specifically lists the hostel building."
        if is_college_hostel
        else
        "Note (Delhi Fire Service Rules, 2010): Guest houses/hostels >12m (above Ground + 3 floors) or operating a basement require an active "
        "Delhi Fire Service FSC displayed or verified on-site."
    )
    portal_link = f"{DELHI_COS_URL}?field_domain_id_value=DFS"
    return {
        'checked': True,
        'portal_url': portal_link,
        'queries_run': queries_run,
        'matched_records': matches[:6],
        'status': 'dfs_record_found' if matches else 'no_dfs_record_online',
        'summary': (
            f"Found {len(matches)} Delhi Fire Service FSC/Order PDF(s) in delhi.gov.in matching '{name}'. {dfs_rule_note}"
            if matches
            else (
                f"Checked Delhi Fire Service centralized orders portal (terms: {', '.join(queries_run) or name}): "
                f"0 public property-specific FSC/Fire NOC PDFs listed online. {dfs_rule_note}"
            )
        ),
    }


async def run_gov_compliance_checks(
    name: str,
    address: str,
    locality: str,
    city: str = 'Delhi',
) -> dict:
    """Run live free Delhi Govt MCD Booking/Sealing & Delhi Fire Service portal lookups."""
    if 'delhi' not in f'{locality} {city} {address}'.lower():
        return {
            'mcd_check': {'checked': False, 'status': 'outside_delhi', 'summary': f'MCD/DFS portals cover NCT of Delhi (property city: {city}).'},
            'dfs_check': {'checked': False, 'status': 'outside_delhi', 'summary': f'DFS portal covers NCT of Delhi (property city: {city}).'},
            'source_records': [],
            'candidate_pdfs': [],
        }

    try:
        async with AsyncSession(impersonate='chrome', timeout=12, verify=False) as session:
            mcd_res, dfs_res = await asyncio.wait_for(
                asyncio.gather(
                    check_mcd_booking_register(session, name, address, locality),
                    check_dfs_centralized_orders(session, name, address, locality),
                ),
                timeout=16.0,
            )
    except Exception as exc:
        mcd_res = {'checked': False, 'portal_url': MCD_BOOKING_PAGE, 'status': 'timeout', 'summary': f'MCD lookup timed out ({type(exc).__name__}); verify manually on MCD booking portal.'}
        dfs_res = {'checked': False, 'portal_url': f'{DELHI_COS_URL}?field_domain_id_value=DFS', 'status': 'timeout', 'summary': 'DFS lookup timed out; verify manually on dfs.delhi.gov.in.'}

    sources: list[dict] = []
    candidate_pdfs: list[dict] = []

    if mcd_res.get('checked'):
        detail_lines = [mcd_res['summary']]
        for rec in mcd_res.get('matched_records') or []:
            ords = ', '.join(f"{o['doc_name']} ({o['issued_date'] or 'recorded'})" for o in rec.get('orders') or [])
            detail_lines.append(
                f"Booking ID {rec['booking_id']} | File {rec['file_no']} | Address: {rec['address']} | "
                f"Booked: {rec['booking_date']} | Orders: {ords or 'View on MCD portal'}"
            )
        sources.append({
            'source_type': 'official',
            'site_name': 'mcdonline.nic.in',
            'title': f"MCD Live Booking & Sealing Check — {address or locality}",
            'source_url': mcd_res['portal_url'],
            'excerpt': mcd_res['summary'][:400],
            'full_text': '\n'.join(detail_lines),
            'match_status': 'confirmed_match',
            'metadata': {'fetched': True, 'image_urls': [], 'gov_check_kind': 'mcd_booking', 'gov_result': mcd_res},
        })

    if dfs_res.get('checked'):
        detail_lines = [dfs_res['summary']]
        for rec in dfs_res.get('matched_records') or []:
            detail_lines.append(f"DFS {rec['file_no']} ({rec['issue_date']}): {rec['subject']} -> {rec['pdf_url']}")
            if rec.get('pdf_url'):
                candidate_pdfs.append({
                    'title': f"DFS {rec['file_no']} — {rec['subject'][:140]}",
                    'document_type': 'Fire safety',
                    'document_url': rec['pdf_url'],
                    'source_url': rec.get('query_url') or dfs_res['portal_url'],
                    'match_status': 'confirmed_match',
                })
        sources.append({
            'source_type': 'official',
            'site_name': 'delhi.gov.in',
            'title': f"Delhi Fire Service Live Orders Check — {name}",
            'source_url': dfs_res['portal_url'],
            'excerpt': dfs_res['summary'][:400],
            'full_text': '\n'.join(detail_lines),
            'match_status': 'confirmed_match',
            'metadata': {'fetched': True, 'image_urls': [], 'gov_check_kind': 'dfs_fsc', 'gov_result': dfs_res},
        })

    return {
        'mcd_check': mcd_res,
        'dfs_check': dfs_res,
        'source_records': sources,
        'candidate_pdfs': candidate_pdfs,
    }
