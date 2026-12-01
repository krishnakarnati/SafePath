# Deploying SafePath

Both services deploy to Render from [`render.yaml`](../render.yaml): in Render, choose **New → Blueprint** and pick this repo.

- **API → `safepath-api`** (Python web service). It loads the feature store from Supabase
  (`SAFEPATH_DATA_SOURCE=postgres`). [`.github/workflows/refresh-data.yml`](../.github/workflows/refresh-data.yml)
  refreshes the full dataset weekly (network, roads, POIs, streetlights, and opening hours), rebuilds the
  feature store, loads it into Supabase, and triggers a Render redeploy. Configure the required repository
  secrets `DATABASE_URL` (the Supabase session-pooler connection string) and `RENDER_DEPLOY_HOOK_URL`.
  The workflow can also be started manually from GitHub Actions.
- **Web app → `safepath-web`** (static site built from `frontend/`). It's an installable web app: people add it
  to their home screen from the browser, with no app store.
- **CI**: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs backend lint and tests, then the frontend build.

## Settings to fill in

Render asks for each value marked `sync: false` when the Blueprint is first created. For a Blueprint that
already exists it doesn't ask: add new values on the service's **Environment** page (the web app's build
stops until they're there).

| service | variable | value |
|---------|----------|-------|
| `safepath-api` | `DATABASE_URL` | Supabase session-pooler connection string |
| `safepath-api` | `CORS_ORIGINS` | exactly the web app's origin, e.g. `https://safepath-web.onrender.com`: no path, no trailing slash |
| `safepath-api` | `GEMINI_API_KEY` | turns on spoken requests (the map's microphone); use a paid-tier key, see [`backend/README.md`](../backend/README.md) |
| `safepath-web` | `VITE_GOOGLE_MAPS_API_KEY` | Maps JavaScript API key |
| `safepath-web` | `VITE_GOOGLE_MAP_ID` | a real Map ID, not `DEMO_MAP_ID` |
| `safepath-web` | `VITE_API_URL` | the API's `https://` address, copied from `safepath-api`'s Render page once the Blueprint has created it |
| `safepath-web` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | optional Google sign-in |

`ASK_PER_DAY` in `render.yaml` caps Gemini requests at 500 a day across everyone. The `VITE_` values are
built into the web app, so changing one needs a new deploy. The web app's build on Render stops with a
message if the Maps key, a real Map ID or an `https://` API address is missing, or `VITE_USE_MOCK` is `true`.

## Optional accounts (Google sign-in)

Accounts only keep comfort preferences across devices; everything works signed out. Sign-in uses
Supabase Auth with Google, and the browser can reach only `profiles`, `user_preferences` and `user_zones`,
each limited to its owner by row-level security.

1. Apply every file in [`supabase/migrations/`](../supabase/migrations/), in order, to the Supabase project.
2. Google Cloud OAuth client (Web): JavaScript origin `http://localhost:5173`, redirect URI
   `https://<project-ref>.supabase.co/auth/v1/callback`. Paste its ID and secret into Supabase → Authentication → Providers → Google.
3. Supabase → Authentication → URL Configuration: Site URL `http://localhost:5173`, redirect URL `http://localhost:5173/**`.
4. `frontend/.env.local`: set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (never the secret key).

## The web app's address

Each service's address is on its Render page: `https://<name>.onrender.com`, unless that name was taken.
People open and install SafePath at the web app's address, so it also goes in:

1. Supabase → Authentication → URL Configuration: Site URL `https://safepath-web.onrender.com`, and Redirect
   URLs `https://safepath-web.onrender.com/**`. Keep `http://localhost:5173/**` for development.
2. The Google OAuth client (step 2 under [Optional accounts](#optional-accounts-google-sign-in)): Authorized JavaScript origins, next to
   `http://localhost:5173`.
3. The Google Maps API key: Application restrictions → Websites → `https://safepath-web.onrender.com/*`.
4. `CORS_ORIGINS` on `safepath-api`: exactly that origin.

**A main domain** (e.g. `https://safepathmaps.ca`, added under safepath-web → Settings → Custom Domains): add it to
all four places above *before* setting `VITE_CANONICAL_ORIGIN` on safepath-web, keeping the onrender.com entries.
`CORS_ORIGINS` takes a comma-separated list, e.g. `https://safepath-web.onrender.com,https://safepathmaps.ca`.
Once `VITE_CANONICAL_ORIGIN` is set, visits to the onrender.com address (old links, NFC tags) go to the main domain,
so never delete or rename safepath-web or turn off its onrender.com address.
