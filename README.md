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
- Reddit discussion links and an optional OAuth search adapter. Automated collection stays disabled until Reddit grants permission for this app's intended use.
- TinyFish Search/Fetch integration for staff-triggered public web scans, source links and detected PDF links. Scans are saved and throttled to one per candidate per 180 days; users can inspect source dates, matching status and original URLs. A TinyFish API key is required to run scans.
- Property pages group saved public sources, show external PDF links in an embedded viewer, and display uploaded photos in separate owner, resident and staff sections. Owner claims require staff review; only approved owner or verified resident photos can enter the public galleries.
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
- Optional: a Google Places API key with billing enabled, an authorized Reddit OAuth application and an OpenAI-compatible vision endpoint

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
REDDIT_DATA_API_APPROVED=false
TINYFISH_API_KEY=
GOOGLE_MAPS_API_KEY=
VISION_API_URL=
VISION_API_KEY=
VISION_MODEL=gpt-4o-mini
UPLOAD_MAX_MB=10
```

The service-role key is not needed for the current user-scoped workflows. If a future server-only task needs it, keep it only in `backend/.env`; never put it in Vite variables or paste it into chat. The app needs the URL and publishable anon key; RLS is the security boundary.

If you have not created a Supabase project yet: create a project in the Supabase dashboard, open **SQL Editor**, and run the contents of migration files `0001` through `0008` once each, in numeric order. Then open **Project Settings → API Keys** and copy the Project URL and publishable/anon key into the two local env files above. Applying SQL manually does not update the CLI migration history; do not later run `supabase db push` until that history is reconciled. The project database password is only for trusted CLI/database administration; SafeStay does not need it at runtime. Sign up in the app once, copy that account UUID from **Authentication → Users**, then use the trusted SQL editor to grant the first administrator role as shown below. Keep all keys out of Git and chat.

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

For a fresh project, use the SQL Editor instructions above. The local migration files must be reconciled with the remote migration history before moving to CLI-based deployments; do not run `supabase db push` immediately after manually applying them.

The migrations create private upload buckets and scoped policies. They do not make identity documents, inspection originals or resident profiles public. Provision the first administrator role manually from a trusted SQL editor after confirming the account UUID:

```sql
update public.users set role='admin' where id='YOUR_AUTH_USER_UUID';
```

Do not expose the admin dashboard before an authorized admin account exists.

## Optional providers and external requirements

- **Reddit:** Reddit search links work without credentials. Do not collect post content with TinyFish or the Reddit API for this commercial app unless Reddit explicitly approves the use; after approval, configure the OAuth client ID/secret and set `REDDIT_DATA_API_APPROVED=true`. The adapter labels returned posts as third-party content.
- **Vision:** Set `VISION_API_URL`, `VISION_API_KEY` and `VISION_MODEL` in `backend/.env`. The endpoint must accept an OpenAI-compatible `/chat/completions` request with image input. A user must explicitly accept that their chosen photo may be sent to this provider. If absent, the photo can still be stored privately and the UI reports that analysis is unavailable.
- **TinyFish:** Set `TINYFISH_API_KEY` in `backend/.env`. The key stays on the backend and is sent in TinyFish's `X-API-Key` header. Scans use TinySearch and TinyFetch; results are source leads and do not establish legal compliance.
- **Google reviews:** Enable Places API (New) and billing in Google Cloud, then set a server-restricted `GOOGLE_MAPS_API_KEY` in `backend/.env`. SafeStay requests at most five current reviews when a user asks to load them; review text is not stored, attribution is shown, and each review links back to Google Maps. A locality mismatch suppresses review display and directs users to check the candidate listing.
- **Government records:** Delhi MCD, Delhi Fire Service, Delhi Revenue/DORIS and eCourts pages are reference sources. TinyFish can surface public links and PDFs, but users and reviewers must confirm the exact property, document validity and applicability.

### Google Cloud setup for reviews

1. Create or select a project in Google Cloud Console and enable billing for that project.
2. In **APIs & Services → Library**, enable **Places API (New)**.
3. In **APIs & Services → Credentials**, create an API key. Restrict API access to Places API. Once deployed, also restrict the key to the backend server's fixed egress IP where available.
4. Put the key in `GOOGLE_MAPS_API_KEY` in `backend/.env`, restart the backend, and use **Load Google reviews** on a property page.

The app does not need the Maps JavaScript API for this feature. Each manual load makes a Text Search request and a Place Details request. Google bills based on the requested fields; Place Details with reviews is in the Enterprise + Atmosphere tier, and returns at most five reviews. Set a billing budget and API quota in Google Cloud before enabling it publicly.

## Build and deploy

```powershell
npm run build
```

Deploy `dist/` to Vercel. Run FastAPI on Render or an equivalent host with environment secrets configured there. Set `FRONTEND_ORIGIN` and `VITE_API_URL` to deployed origins. Add an edge/gateway rate limit and monitoring before public launch.

## Known limits and next steps

- Preview listings are sample content. Replace them with reviewed, permissioned property listings before launch.
- Government verification is source-link plus document/admin review; no government API has been authorized or configured.
- Web-source scans require migrations `0006_web_sources_and_photo_provenance.sql`, `0007_owner_claims_and_public_photo_uploads.sql` and `0008_scan_first_discovery.sql`, plus a backend `TINYFISH_API_KEY`. Staff scan a candidate by name and Delhi locality first; only a completed or partial scan can be promoted into an unpublished property draft. The scanner stores source links and excerpts, and links to original PDFs without archiving them.
- Owner supplied photos require a reviewed owner claim. Resident photos require verified resident status and staff approval before public display. Claim documents remain private.
- Reddit API access and the vision provider are optional and remain unavailable until you provide approved credentials.
- Frontend production build and Python syntax compilation pass. Backend provider calls, SQL/RLS, authentication callbacks, uploads, PDF viewing and moderation still need end-to-end verification against your Supabase project and provider accounts.
- Configure production rate limiting at the trusted edge, operational logging/alerts, backup retention and a security review before taking real resident identity evidence.

## Product disclaimer

> SafeStay provides information and preliminary observations to support informed accommodation decisions. It does not certify structural safety, legal compliance or property suitability. Users should independently verify important information and seek qualified professional inspections where necessary.
