# SafeStay

SafeStay helps students and families explore PGs and hostels with more context: public records, visible photo observations, anonymous resident answers and third-party discussions. It does not certify property safety.

## What is implemented

- Responsive React/Vite/TypeScript app with a playful hostel-inspired lilac, coral and cream design.
- Discovery search and filters, property detail pages, real Supabase property reads, signed property-photo URLs, and saved stays.
- Supabase Auth sign-up/sign-in and a student account dashboard. The current private-messaging signup gate is 18+.
- Verification requests and private document uploads, with source-linked admin findings and official portal shortcuts. Government lookups are manual/administrator-assisted; SafeStay does not scrape portals.
- Private photo uploads with OpenCV image preparation and a configurable OpenAI-compatible vision endpoint. It returns neutral visible observations, omits uncalibrated confidence, and explicitly cannot assess structural safety.
- Anonymous resident verification with evidence stored separately, generated resident IDs after approval, and assigned reviewer access.
- Public community Q&A with safe public views that omit auth IDs, anonymous contributor labels and Supabase Realtime refresh for accepted private chats.
- Accepted-only resident messaging, blocking and reporting. Database policies restrict messages to conversation members and stop delivery after a block.
- Official Reddit OAuth search adapter. It displays only API results with source links and has an external search fallback when credentials are absent.
- Data-backed transparency report endpoint and ReportLab PDF generation, with explicit missing-information notes and the required disclaimer.
- Admin workspace for draft listings, property photos, verification findings, resident review and moderation. Important admin actions are audited; admins do not have a private-message inbox.
- PostgreSQL schema, indexes, RLS policies, private Storage buckets and reviewer assignment functions in ordered Supabase migrations.

Without credentials, the frontend uses clearly labeled sample preview listings; saved stays and sample questions stay in browser storage. No government findings, resident answers, AI analysis or Reddit posts are invented.

## Project structure

```text
src/                         React app, screens and design system
  App.tsx                    Routes and SafeStay workflows
  data.ts                    Sample preview listings and shared copy
  lib/                       Supabase client, auth context and listing adapter
  *.css                      Base, responsive and Gen Z visual styles
backend/
  app/main.py                FastAPI app, CORS and health/auth routes
  app/config.py              Environment settings
  app/db.py                  Caller-JWT Supabase client (RLS remains active)
  app/models.py              Validated request models
  app/routers/               Properties, verification, inspection, community,
                             chat, Reddit, reports and admin endpoints
supabase/migrations/         Schema, RLS, storage, resident and chat workflows
```

## Requirements

- Node.js 20+ and npm
- Python 3.11+
- A Supabase project
- Optional: an authorized Reddit OAuth application and an OpenAI-compatible vision endpoint

## Supabase values you need

Frontend `.env.local`:

```dotenv
VITE_API_URL=http://localhost:8000
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PUBLISHABLE_ANON_KEY
```

Backend `backend/.env`:

```dotenv
SUPABASE_URL=https://YOUR_PROJECT.supabase.co
SUPABASE_ANON_KEY=YOUR_PUBLISHABLE_ANON_KEY
FRONTEND_ORIGIN=http://localhost:5173
REDDIT_CLIENT_ID=
REDDIT_CLIENT_SECRET=
REDDIT_USER_AGENT=SafeStay/0.1
VISION_API_URL=
VISION_API_KEY=
VISION_MODEL=gpt-4o-mini
UPLOAD_MAX_MB=10
```

The service-role key is not needed for the current user-scoped workflows. If a future server-only task needs it, keep it only in `backend/.env`; never put it in Vite variables or paste it into chat. For migration setup, either run the Supabase CLI with your project ref/database password locally, or apply each SQL file in `supabase/migrations/` through the Supabase SQL editor. The app needs the URL and publishable anon key; RLS is the security boundary.

## Run locally

### Frontend

```powershell
npm install
Copy-Item .env.local.example .env.local
# Fill in the Supabase URL and publishable anon key in .env.local
npm run dev
```

The frontend runs at `http://localhost:5173`.

### Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
# Fill in Supabase values and any optional provider credentials in .env
uvicorn app.main:app --reload --port 8000
```

API docs are at `http://localhost:8000/docs`; health is at `/health`. API calls use the signed-in user's Supabase JWT plus the publishable anon key so database RLS policies are applied.

### Apply Supabase migrations

Install the Supabase CLI, link your project and push the migrations:

```powershell
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

The migrations create private upload buckets and scoped policies. They do not make identity documents, inspection originals or resident profiles public. Provision the first administrator role manually from a trusted SQL editor after confirming the account UUID:

```sql
update public.users set role='admin' where id='YOUR_AUTH_USER_UUID';
```

Do not expose the admin dashboard before an authorized admin account exists.

## Optional providers and external requirements

- **Reddit:** Set the backend client ID/secret and a descriptive user agent after Reddit approves the use. The adapter uses OAuth and labels posts as third-party content. Review Reddit's current developer/API access rules before deployment.
- **Vision:** Set `VISION_API_URL`, `VISION_API_KEY` and `VISION_MODEL` in `backend/.env`. The endpoint must accept an OpenAI-compatible `/chat/completions` request with image input. A user must explicitly accept that their chosen photo may be sent to this provider. If absent, the photo can still be stored privately and the UI reports that analysis is unavailable.
- **Government records:** Delhi MCD, Delhi Fire Service, Delhi Revenue/DORIS and eCourts links are reference portals, not automated checks. Other cities need their own official source links or authorized APIs.

## Build and deploy

```powershell
npm run build
```

Deploy `dist/` to Vercel. Run FastAPI on Render or an equivalent host with environment secrets configured there. Set `FRONTEND_ORIGIN` and `VITE_API_URL` to deployed origins. Add an edge/gateway rate limit and monitoring before public launch.

## Known limits and next steps

- Preview listings are sample content. Replace them with reviewed, permissioned property listings before launch.
- Government verification is source-link plus document/admin review; no government API has been authorized or configured.
- Reddit API access and the vision provider are optional and remain unavailable until you provide approved credentials.
- Python is required for API, ReportLab and OpenCV checks. In the current workspace, Python was not available as a runnable executable, so backend execution and migration security have not been tested here.
- The current UI/build was checked with `npm run build`; database RLS, authentication callbacks, uploads, realtime delivery, Reddit, vision and PDF downloads still need end-to-end verification against your Supabase project and provider accounts.
- Configure production rate limiting at the trusted edge, operational logging/alerts, backup retention and a security review before taking real resident identity evidence.

## Product disclaimer

> SafeStay provides information and preliminary observations to support informed accommodation decisions. It does not certify structural safety, legal compliance or property suitability. Users should independently verify important information and seek qualified professional inspections where necessary.
