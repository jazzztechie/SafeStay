# Hosting SafeStay Live

SafeStay runs as two services connected to your existing **Supabase** project:
1. **Backend (`backend/`)** — FastAPI + Python (`render.yaml`, `backend/Dockerfile`, `backend/Procfile`)
2. **Frontend (`/`)** — Vite + React SPA (`vercel.json`, `netlify.toml`, `public/_redirects`, `render.yaml`)

---

## Step 1 — Push your branch to GitHub
```bash
git push -u origin Palak
```

## Step 2 — Deploy the Backend (Render Free Tier)
1. Go to [render.com](https://render.com) → **New +** → **Web Service** → connect your GitHub repo (`Palak` branch).
2. Set **Root Directory** to `backend`, **Build Command** to `pip install -r requirements.txt`, **Start Command** to `uvicorn app.main:app --host 0.0.0.0 --port $PORT` (or choose **Blueprint** using `render.yaml`).
3. Add these **Environment Variables** from your local `backend/.env`:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `TINYFISH_API_KEY`
   - `VISION_API_URL`
   - `VISION_API_KEY`
   - `VISION_MODEL` (`gemini-3.5-flash-lite`)
   - `FRONTEND_ORIGIN` (comma-separated frontend URLs once deployed, e.g. `https://your-app.vercel.app`)
   - `FRONTEND_ORIGIN_REGEX` (optional, e.g. `https://.*\.vercel\.app`)
4. Confirm `https://<your-backend>.onrender.com/health` returns `{"status": "ok", "mode": "configured"}`.

## Step 3 — Deploy the Frontend (Vercel or Netlify Free Tier)
1. Import the same GitHub repo (`Palak` branch) in [vercel.com](https://vercel.com) or [netlify.com](https://netlify.com) (`vercel.json` and `netlify.toml` handle SPA route rewrites automatically).
2. Set these **Environment Variables** from your local `.env.local`:
   - `VITE_API_URL` = `https://<your-backend>.onrender.com`
   - `VITE_SUPABASE_URL` = your Supabase URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase anon key
3. Copy your live frontend URL back into the backend's `FRONTEND_ORIGIN` env var on Render.

## Step 4 — Supabase Production Auth & Migration `0021`
1. In Supabase Dashboard → **SQL Editor**, run [`supabase/migrations/0021_jasnoor_chat_and_photo_fixes.sql`](supabase/migrations/0021_jasnoor_chat_and_photo_fixes.sql).
2. In Supabase Dashboard → **Authentication → URL Configuration**:
   - Set **Site URL** to `https://<your-frontend-domain>`
   - Add `https://<your-frontend-domain>/**` under **Redirect URLs** (so email confirmations and login redirects work).
