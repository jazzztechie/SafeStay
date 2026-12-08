from __future__ import annotations

import asyncio
import io
import re
from urllib.parse import urlparse

import httpx
from pypdf import PdfReader

MAX_PDF_BYTES = 3_500_000
MAX_PAGES_READ = 12
MAX_PDF_CANDIDATES = 10

JUNK_PDF_TOKENS = (
    'holiday', 'holidays', 'timetable', 'time-table', 'date-sheet', 'datesheet',
    'syllabus', 'admit-card', 'waiting-list', 'waitlist', 'selection-list',
    'selected_candidates', 'selected-candidates', 'selected-first', 'students-selected',
    'hostel-selected', 'list-of-students', 'shortlisted', 'first-list',
    'second-list', 'third-list', 'rti_act', 'rti-act', 'vigilance', 'budget_speech',
    'i4c_handbook', 'feedback-system', 'booking-form', 'application-form',
    'admission-form', 'registration-form', 'leave-book', 'ati.pdf', 'question-paper',
    'merit_coll', 'academic-calendar', 'exam-schedule', 'placement-brochure',
    'placement_count', 'placement count', 'placement report', 'placement cell',
    'placement stats', 'placement record', 'placement data', 'placed students',
    'sws.delhi.gov.in', 'swsdelhistoreapi', 'msnh.pdf',
    'magazine', 'moot-court', 'advisory.pdf', 'extension-notice', 'service-rules',
)

KEEP_IF_PRESENT_TOKENS = (
    'fee', 'fees', 'bulletin', 'brochure', 'disclosure', 'aqar', 'fire', 'noc',
    'building', 'sanction', 'occupancy', 'licence', 'license', 'lodging', 'fssai',
    'hostel-rules', 'prospectus',
)

CATEGORY_RULES: list[tuple[str, tuple[str, ...]]] = [
    (
        'Fire safety',
        (
            'fire noc', 'fire safety certificate', 'fire no objection', 'delhi fire service',
            'dfs.delhi', 'f6/dfs', 'firefighting system', 'fire fighting', 'fire safety committee',
            'fire extinguisher', 'fire audit', 'fire hydrant',
        ),
    ),
    (
        'Building approval',
        (
            'sanctioned building plan', 'building plan', 'building approval',
            'occupancy certificate', 'completion certificate', 'dda / mcd',
            'sanctioned plan', 'structural stability', 'built-up area',
        ),
    ),
    (
        'Lodging or trade licence',
        (
            'lodging house', 'boarding establishment', 'health trade licence',
            'health trade license', 'trade licence', 'trade license', 'sarai act',
        ),
    ),
    (
        'Food / hygiene',
        (
            'fssai', 'food safety and standards', 'food safety licence', 'kitchen hygiene',
            'mess hygiene', 'water quality report', 'drinking water test',
        ),
    ),
    (
        'Legal / enforcement',
        (
            'sealing order', 'demolition order', 'show cause notice', 'w.p.(c)',
            'ecourts', 'writ petition', 'municipal tribunal', 'enforcement notice',
        ),
    ),
    (
        'Official brochure / disclosure',
        (
            'mandatory disclosure', 'information bulletin', 'aqar', 'hostel brochure',
            'hostel fee', 'mess fee', 'hostel rules', 'annual fee', 'seat allotment',
            'caution money', 'hostel accommodation',
        ),
    ),
]


def is_junk_pdf_candidate(url: str, link_label: str = '') -> bool:
    blob = f'{url} {link_label}'.lower()
    if any(tok in blob for tok in JUNK_PDF_TOKENS):
        if not any(keep in blob for keep in KEEP_IF_PRESENT_TOKENS):
            return True
        # Reject placement reports & pure student admission roll lists even if college name matches
        if any(hard in blob for hard in (
            'selected_candidates', 'selected-first', 'students-selected', 'hostel-selected',
            'list-of-students', 'waiting-list', 'shortlisted', 'first-list',
            'second-list', 'third-list', 'admission-form', 'registration-form', 'booking-form',
            'holiday', 'budget_speech', 'rti_act', 'rti-act', 'vigilance', 'i4c_handbook',
            'sws.delhi.gov.in', 'msnh.pdf', 'merit_coll', 'placement', 'magazine',
        )):
            return True
    return False


def _pdf_priority_score(doc: dict) -> tuple[int, int]:
    blob = f"{doc.get('document_url', '')} {doc.get('title', '')}".lower()
    high = any(k in blob for k in (
        'fire', 'noc', 'dfs.delhi', 'building', 'sanction', 'mandatory', 'disclosure',
        'aqar', 'hostel', 'fee', 'bulletin', 'brochure', 'lodging', 'fssai',
    ))
    return (0 if high else 1, len(blob))


def _classify_pdf_text(url: str, title: str, text: str) -> str | None:
    url_file = urlparse(url).path.split('/')[-1].lower()
    header = f'{url_file} {title}'.lower()
    full_blob = f'{header}\n{text}'.lower()

    for label, needles in CATEGORY_RULES:
        if any(n in full_blob for n in needles):
            return label
    return None


def _matches_target_property(
    url: str,
    text: str,
    property_name: str,
    address: str,
    locality: str,
    target_insts: set[str],
    inst_aliases: dict[str, tuple[str, ...]],
) -> bool:
    blob = f'{url}\n{text}'.lower()
    if target_insts:
        has_target = any(
            re.search(rf'\b{re.escape(alias)}\b', blob)
            for inst in target_insts
            for alias in inst_aliases.get(inst, (inst,))
        )
        # Reject institutional circulars that are purely placement batches (e.g. IGDTUW placement count PDFs)
        if 'placement count' in blob[:1500] and 'hostel' not in blob[:2000]:
            return False
        if has_target:
            # Exclude circulars belonging to neighboring/different colleges (even on same road like Bharti College on C-4 Janakpuri)
            for other_col in ('bharti college', 'bharati college', 'mait', 'bpit', 'dtu', 'nsut'):
                if other_col in blob[:1200] and not any(re.search(rf'\b{re.escape(a)}\b', blob[:1200]) for inst in target_insts for a in inst_aliases.get(inst, (inst,))):
                    return False
            for other_inst, aliases in inst_aliases.items():
                if other_inst in target_insts:
                    continue
                if any(re.search(rf'\b{re.escape(a)}\b', url.lower()) for a in aliases):
                    return False
            return True
        return False

    stop = {
        'hostel', 'pg', 'paying', 'guest', 'accommodation', 'stay', 'boys', 'girls',
        'co', 'living', 'coliving', 'of', 'in', 'the', 'near', 'at', 'for', 'and', 'delhi', 'new',
    }
    name_tokens = [w for w in re.findall(r'[a-zA-Z0-9]+', property_name.lower()) if len(w) >= 3 and w not in stop]
    area_tokens = [w for w in re.findall(r'[a-zA-Z0-9]+', f'{address} {locality}'.lower()) if len(w) >= 3 and w not in stop]
    name_hits = sum(1 for tok in name_tokens if re.search(rf'\b{re.escape(tok)}\b', blob))
    area_hits = sum(1 for tok in area_tokens if re.search(rf'\b{re.escape(tok)}\b', blob))
    if not name_tokens:
        return area_hits >= 1
    required_name = 1 if len(name_tokens) == 1 else min(2, len(name_tokens))
    return name_hits >= required_name and (not area_tokens or area_hits >= 1)


async def _inspect_single_pdf(
    client: httpx.AsyncClient,
    doc: dict,
    property_name: str,
    address: str,
    locality: str,
    target_insts: set[str],
    inst_aliases: dict[str, tuple[str, ...]],
) -> dict | None:
    pdf_url = doc.get('document_url') or ''
    if not pdf_url or is_junk_pdf_candidate(pdf_url, doc.get('title') or ''):
        return None

    try:
        resp = await client.get(pdf_url, timeout=8.5, follow_redirects=True)
        if resp.status_code >= 400:
            return None
        ctype = (resp.headers.get('content-type') or '').lower()
        raw = resp.content[:MAX_PDF_BYTES]
        if 'pdf' not in ctype and not raw.startswith(b'%PDF'):
            return None
        reader = PdfReader(io.BytesIO(raw))
        pages_text: list[str] = []
        for page in reader.pages[:MAX_PAGES_READ]:
            try:
                txt = (page.extract_text() or '').strip()
            except Exception:
                txt = ''
            if txt:
                pages_text.append(txt)
        extracted = re.sub(r'\s+', ' ', '\n'.join(pages_text)).strip()
    except Exception:
        return None

    if len(extracted) < 40:
        return None

    if not _matches_target_property(
        pdf_url, extracted, property_name, address, locality, target_insts, inst_aliases
    ):
        return None

def _humanize_pdf_title(raw_title: str, pdf_url: str, extracted: str, category: str) -> str:
    """Turn raw URLs or numeric PDF names (e.g. '1791648713.pdf', 'msit.in/media/...') into clear headings."""
    candidate = (raw_title or '').strip()
    is_url_like = bool(
        not candidate
        or '/' in candidate
        or candidate.lower().endswith('.pdf')
        or re.fullmatch(r'[0-9_-]+(?:\.pdf)?', candidate.lower())
        or len(candidate) < 8
    )
    if is_url_like:
        # Look for the cleanest meaningful line in the first 350 chars of the PDF
        first_chunk = re.sub(r'\s+', ' ', extracted[:450]).strip()
        filename = urlparse(pdf_url).path.split('/')[-1].rsplit('.', 1)[0]
        readable_fn = re.sub(r'[-_]+', ' ', filename).strip()
        if readable_fn and not re.fullmatch(r'[0-9\s]+', readable_fn) and len(readable_fn) >= 6:
            return f'{readable_fn[:110].title()} ({category})'
        if len(first_chunk) >= 18:
            return f'{first_chunk[:110].rstrip(" ,:-")} ({category})'
        return f'Verified {category} Document'
    return candidate[:160]


async def _inspect_single_pdf(
    client: httpx.AsyncClient,
    doc: dict,
    property_name: str,
    address: str,
    locality: str,
    target_insts: set[str],
    inst_aliases: dict[str, tuple[str, ...]],
) -> dict | None:
    pdf_url = doc.get('document_url') or ''
    if not pdf_url or is_junk_pdf_candidate(pdf_url, doc.get('title') or ''):
        return None

    try:
        resp = await client.get(pdf_url, timeout=8.5, follow_redirects=True)
        if resp.status_code >= 400:
            return None
        ctype = (resp.headers.get('content-type') or '').lower()
        raw = resp.content[:MAX_PDF_BYTES]
        if 'pdf' not in ctype and not raw.startswith(b'%PDF'):
            return None
        reader = PdfReader(io.BytesIO(raw))
        pages_text: list[str] = []
        for page in reader.pages[:MAX_PAGES_READ]:
            try:
                txt = (page.extract_text() or '').strip()
            except Exception:
                txt = ''
            if txt:
                pages_text.append(txt)
        extracted = re.sub(r'\s+', ' ', '\n'.join(pages_text)).strip()
    except Exception:
        return None

    if len(extracted) < 40:
        return None

    if not _matches_target_property(
        pdf_url, extracted, property_name, address, locality, target_insts, inst_aliases
    ):
        return None

    raw_title = (doc.get('title') or '')[:240]
    category = _classify_pdf_text(pdf_url, raw_title, extracted[:18000])
    if not category:
        return None

    clean_title = _humanize_pdf_title(raw_title, pdf_url, extracted, category)
    return {
        **doc,
        'title': clean_title,
        'document_type': category,
        'match_status': 'confirmed_match',
        'extracted_text': extracted[:3200],
    }


async def verify_candidate_pdfs(
    candidates: list[dict],
    property_name: str,
    address: str,
    locality: str,
    target_insts: set[str],
    inst_aliases: dict[str, tuple[str, ...]],
) -> list[dict]:
    """Filter, download, and verify candidate PDFs in pure Python via pypdf before saving or calling Gemini."""
    deduped: list[dict] = []
    seen_urls: set[str] = set()
    for doc in candidates:
        u = doc.get('document_url') or ''
        if not u or u in seen_urls or is_junk_pdf_candidate(u, doc.get('title') or ''):
            continue
        seen_urls.add(u)
        deduped.append(doc)

    deduped.sort(key=_pdf_priority_score)
    to_check = deduped[:MAX_PDF_CANDIDATES]
    if not to_check:
        return []

    limits = httpx.Limits(max_keepalive_connections=6, max_connections=10)
    async with httpx.AsyncClient(
        limits=limits,
        headers={'User-Agent': 'SafeStay/0.2 (+student-housing-verification)'},
    ) as client:
        results = await asyncio.gather(
            *(
                _inspect_single_pdf(
                    client, doc, property_name, address, locality, target_insts, inst_aliases
                )
                for doc in to_check
            ),
            return_exceptions=True,
        )

    verified: list[dict] = []
    for res in results:
        if isinstance(res, dict):
            verified.append(res)
    return verified
