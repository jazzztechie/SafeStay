from io import BytesIO
from datetime import datetime, timezone
from xml.sax.saxutils import escape
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, KeepTogether
from app.db import get_user_db
from app.models import ReportInput
from supabase import Client

router = APIRouter(prefix='/reports', tags=['transparency reports'])
DISCLAIMER = ('SafeStay provides information and preliminary observations to support informed accommodation decisions. '
              'It does not certify structural safety, legal compliance or property suitability. Users should independently verify important '
              'information and seek qualified professional inspections where necessary.')

def build_property_report(property_id: str, db: Client) -> dict:
    property_result = db.table('properties').select('id,name,address,city,locality,nearby_college,monthly_rent,property_type,sharing_type').eq('id', property_id).eq('published', True).maybe_single().execute()
    if not property_result.data:
        raise HTTPException(404, 'Published property not found')
    checks = db.table('verification_checks').select('id,category,status,description,source_type,record_date,retrieved_at,evidence_sources(source_url,title)').eq('property_id', property_id).in_('source_type', ['official_api','admin_verified']).order('retrieved_at', desc=True).execute().data
    questions = db.table('public_community_questions').select('id,body,created_at').eq('property_id', property_id).execute().data
    question_ids = [q['id'] for q in questions]
    answers = db.table('public_community_answers').select('question_id,body,contributor,verification_status,created_at').in_('question_id', question_ids).execute().data if question_ids else []
    discussions = db.table('reddit_discussions').select('title,excerpt,subreddit,published_at,original_url,retrieved_at').eq('property_id', property_id).order('published_at', desc=True).limit(10).execute().data
    web_sources = db.table('property_sources').select('source_type,site_name,title,source_url,retrieved_at,match_status').eq('property_id', property_id).order('retrieved_at', desc=True).limit(50).execute().data
    public_documents = db.table('property_documents').select('title,document_type,document_url,source_url,retrieved_at,match_status').eq('property_id', property_id).order('retrieved_at', desc=True).limit(50).execute().data
    return {'property': property_result.data, 'generated_at': datetime.now(timezone.utc).isoformat(), 'verification_checks': checks,
            'questions': questions, 'answers': answers, 'reddit_discussions': discussions,
            'web_sources': web_sources, 'public_documents': public_documents,
            'photo_inspections': [], 'limitations': ['No public photo-inspection observations are available in this report endpoint.']}

@router.get('/property/{property_id}')
def property_report(property_id: str, db: Client = Depends(get_user_db)):
    return build_property_report(property_id, db)

@router.get('/property/{property_id}/pdf')
def property_report_pdf(property_id: str, db: Client = Depends(get_user_db)):
    report = build_property_report(property_id, db)
    out = BytesIO()
    doc = SimpleDocTemplate(out, pagesize=A4, rightMargin=18*mm, leftMargin=18*mm, topMargin=18*mm, bottomMargin=18*mm, title=f"SafeStay report — {report['property']['name']}")
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(name='BrandTitle', parent=styles['Title'], textColor=colors.HexColor('#29213b'), alignment=TA_CENTER, fontName='Helvetica-Bold', fontSize=21, leading=26, spaceAfter=5))
    styles.add(ParagraphStyle(name='SectionHead', parent=styles['Heading2'], textColor=colors.HexColor('#7752a4'), fontSize=13, leading=17, spaceBefore=15, spaceAfter=7))
    styles.add(ParagraphStyle(name='Small', parent=styles['BodyText'], fontSize=8.5, leading=12, textColor=colors.HexColor('#5f5967')))
    p = report['property']
    story = [Paragraph('SafeStay · Property transparency report', styles['BrandTitle']),
             Paragraph(f"<b>{escape(p['name'])}</b> · {escape(p['address'])}, {escape(p['locality'])}, {escape(p['city'])}", styles['BodyText']),
             Paragraph('Generated '+datetime.now().astimezone().strftime('%d %b %Y, %H:%M %Z'), styles['Small']), Spacer(1, 7*mm),
             Paragraph('Summary', styles['SectionHead'])]
    if not report['verification_checks'] and not report['questions'] and not report['reddit_discussions']:
        story.append(Paragraph('Information unavailable. No public records, resident answers or linked Reddit discussions are currently available for this property.', styles['BodyText']))
    story.append(Paragraph('Government records', styles['SectionHead']))
    if report['verification_checks']:
        rows = [['Check','Status','Details']]
        for item in report['verification_checks']:
            rows.append([Paragraph(escape(item['category']),styles['Small']), Paragraph(escape(item['status'].replace('_',' ').title()),styles['Small']), Paragraph(escape(item['description']),styles['Small'])])
        table=Table(rows,colWidths=[37*mm,34*mm,100*mm],repeatRows=1)
        table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#eee8fa')),('TEXTCOLOR',(0,0),(-1,0),colors.HexColor('#29213b')),('GRID',(0,0),(-1,-1),.35,colors.HexColor('#ddd6e5')),('VALIGN',(0,0),(-1,-1),'TOP'),('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
        story.append(table)
        for item in report['verification_checks']:
            for source in item.get('evidence_sources') or []:
                url=source.get('source_url') or ''
                if url.startswith(('https://','http://')):
                    story.append(Paragraph(f"Source: <link href='{escape(url)}' color='#7752a4'>{escape(source.get('title') or url)}</link>", styles['Small']))
    else:
        story.append(Paragraph('No public official-source checks have been saved for this property. A missing result is not evidence of non-compliance.', styles['BodyText']))
    story.append(Paragraph('Photo inspection',styles['SectionHead']))
    story.append(Paragraph('No public photo-inspection observations are available. Photos do not certify structural safety.',styles['BodyText']))
    story.append(Paragraph('Resident experiences',styles['SectionHead']))
    story.append(Paragraph(f"{len(report['answers'])} published anonymous answer(s) across {len(report['questions'])} question(s).",styles['BodyText']))
    for answer in report['answers'][:10]:
        story.append(Paragraph(f"<b>{escape(answer['contributor'])}</b> ({escape(answer['verification_status'])}) — {escape(answer['body'])}",styles['Small']))
    story.append(Paragraph('Reddit discussions',styles['SectionHead']))
    if report['reddit_discussions']:
        for post in report['reddit_discussions']:
            url=post.get('original_url') or ''
            if url.startswith('https://www.reddit.com/'):
                story.append(KeepTogether([Paragraph(f"<b>{escape(post['title'])}</b> · {escape(post['subreddit'])}",styles['BodyText']),Paragraph(f"<link href='{escape(url)}' color='#7752a4'>Open original source</link>",styles['Small']),Spacer(1,3*mm)]))
    else:
        story.append(Paragraph('No linked Reddit discussions are stored for this property.',styles['BodyText']))
    story.append(Paragraph('Other public web sources',styles['SectionHead']))
    if report['web_sources']:
        for source in report['web_sources']:
            url=source.get('source_url') or ''
            if url.startswith(('https://','http://')):
                story.append(Paragraph(f"<b>{escape(source.get('title') or 'Public source')}</b> · {escape(source.get('site_name') or source.get('source_type') or '')} · match: {escape(source.get('match_status') or 'unreviewed')}",styles['Small']))
                story.append(Paragraph(f"<link href='{escape(url)}' color='#7752a4'>Open original source</link>",styles['Small']))
    else:
        story.append(Paragraph('No saved public web sources are available for this property.',styles['BodyText']))
    story.append(Paragraph('Public document links',styles['SectionHead']))
    if report['public_documents']:
        for paper in report['public_documents']:
            url=paper.get('document_url') or ''
            if url.startswith(('https://','http://')):
                story.append(Paragraph(f"<b>{escape(paper.get('document_type') or 'Public document')}</b> · {escape(paper.get('title') or '')} · match: {escape(paper.get('match_status') or 'unreviewed')}",styles['Small']))
                story.append(Paragraph(f"<link href='{escape(url)}' color='#7752a4'>Open original PDF</link>",styles['Small']))
    else:
        story.append(Paragraph('No public PDF links have been found yet.',styles['BodyText']))
    story += [Paragraph('Recommended next steps',styles['SectionHead']),Paragraph('Check important records directly with the issuing authority. Tour the property, clarify rent and deposit terms in writing, and request a qualified inspection for physical concerns.',styles['BodyText']),Spacer(1,5*mm),Paragraph(DISCLAIMER,styles['Small'])]
    doc.build(story)
    out.seek(0)
    return StreamingResponse(out, media_type='application/pdf', headers={'Content-Disposition':f"attachment; filename=safestay-{property_id}.pdf"})

@router.post('', status_code=201)
def create_report(payload: ReportInput, db: Client = Depends(get_user_db)):
    return build_property_report(payload.property_id, db)

@router.get('/{report_id}')
def get_report(report_id: str, db: Client = Depends(get_user_db)):
    result = db.table('verification_reports').select('*,verification_checks(*,evidence_sources(*))').eq('id', report_id).maybe_single().execute()
    if not result.data:
        raise HTTPException(404, 'Verification report not found')
    return result.data

@router.get('/{report_id}/pdf')
def get_pdf(report_id: str, db: Client = Depends(get_user_db)):
    report = get_report(report_id, db)
    out = BytesIO()
    doc = SimpleDocTemplate(out, pagesize=A4, title='SafeStay verification report')
    styles=getSampleStyleSheet()
    story=[Paragraph(f"SafeStay · {report['property_name']}",styles['Title']),Paragraph(f"{report['address']}, {report['locality']}, {report['city']}",styles['BodyText']),Paragraph(DISCLAIMER,styles['BodyText'])]
    for check in report.get('verification_checks') or []:
        story.append(Paragraph(f"{check['category']} — {check['status'].replace('_',' ').title()}",styles['Heading3']))
        story.append(Paragraph(escape(check['description']),styles['BodyText']))
    doc.build(story);out.seek(0)
    return StreamingResponse(out,media_type='application/pdf',headers={'Content-Disposition':f'attachment; filename=safestay-{report_id}.pdf'})
