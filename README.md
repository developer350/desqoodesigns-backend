# Desqoo CAD Studio Lite — Backend API

Fastify + TypeScript REST API backed by **Supabase** (PostgreSQL with Row Level Security, Supabase Auth JWKS verification, and Supabase Storage signed URLs) with **Vercel Serverless** deployment support.

## Architecture

- **Authentication**: Verifies Supabase JWTs via `jose` (`createRemoteJWKSet` using `ES256`/`RS256`, with an optional `hs256` dev-only fallback) and attaches a user-scoped `SupabaseClient<Database>` (`Authorization: Bearer <token>`) to `request.supabase`. Never uses a Supabase service role key.
- **Database**: Uses Supabase PostgreSQL tables (`profiles`, `projects`, `project_versions`) and the atomic `allocate_project_version` RPC defined in `../supabase/migrations/20260101000001_init_schema.sql`.
- **Storage**: Uses private Supabase Storage bucket (`cad-files` by default) with signed upload/download URLs and streaming byte-range verification (`ISO-10303-21;` magic header + authoritative `content-range` / `content-length` size check).
- **CAD Processing**: Client Web Worker performs B-Rep validation and scaling; `/api/v1/cad/validate` delegates to `CadProcessingProvider` (`NoopCadProcessingProvider` returns `501 SERVER_CAD_UNAVAILABLE` by default).

## Environment Variables

Copy `.env.example` to `.env` and configure:

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `3001` | HTTP listen port for local server |
| `HOST` | `0.0.0.0` | HTTP listen host for local server |
| `CORS_ORIGIN` | `http://localhost:5173` | Comma-separated allowed origins (`*` rejected in `production`) |
| `TRUST_PROXY` | `false` | `false`, `true`, or positive integer hop count |
| `SUPABASE_URL` | — | Supabase project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_ANON_KEY` | — | Supabase anonymous/public key |
| `SUPABASE_STORAGE_BUCKET` | `cad-files` | Private Supabase Storage bucket for STEP files |
| `JWT_VERIFY_MODE` | `jwks` | `jwks` (`ES256`/`RS256`) or `hs256` (`hs256` rejected in `production`) |
| `SUPABASE_JWKS_URL` | `${SUPABASE_URL}/auth/v1/.well-known/jwks.json` | Optional override for JWKS endpoint |
| `SUPABASE_JWT_ISSUER` | `${SUPABASE_URL}/auth/v1` | Optional override for JWT `iss` claim |
| `SUPABASE_JWT_AUDIENCE` | `authenticated` | Expected JWT `aud` claim |
| `SUPABASE_JWT_SECRET` | — | Required (`>= 32` chars) only when `JWT_VERIFY_MODE=hs256` |
| `MAX_CAD_FILE_BYTES` | `52428800` | Max STEP file size in bytes (50 MiB) |
| `SIGNED_URL_TTL_SECONDS` | `300` | Signed URL TTL in seconds |
| `LOG_LEVEL` | `info` | Pino log level |
| `RATE_LIMIT_MAX` | `100` | Max requests per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window in milliseconds |

## Local Development

```bash
npm install
npm run typecheck
npm run test
npm run dev
```

## Production Build

```bash
npm run build
npm start
```

## Vercel Serverless Deployment

`vercel.json` rewrites all incoming paths to `api/index.js`, which lazily initializes the compiled Fastify app (`dist/app.js`) once per container and forwards Node `(req, res)` requests to `app.server`.

1. Ensure `npm run build` runs during Vercel's build step so `dist/` is generated.
2. Set `NODE_ENV=production`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CORS_ORIGIN`, `JWT_VERIFY_MODE=jwks`, and `TRUST_PROXY=true` in Vercel Project Environment Variables.

## API Endpoints

- `GET /health` — Liveness probe
- `GET /health/ready` — Readiness probe (checks Supabase Auth health)
- `GET /api/v1/profile` — Fetch authenticated user's profile
- `PATCH /api/v1/profile` — Update authenticated user's profile
- `GET /api/v1/projects` — List user's projects (`limit`, `offset`)
- `POST /api/v1/projects` — Create project & return signed upload URL
- `GET /api/v1/projects/:projectId` — Get project details
- `PATCH /api/v1/projects/:projectId` — Update project metadata/bbox
- `DELETE /api/v1/projects/:projectId` — Storage-first delete of project & versions
- `GET /api/v1/projects/:projectId/original-download-url` — Signed download URL for original STEP
- `GET /api/v1/projects/:projectId/versions` — List project versions
- `POST /api/v1/projects/:projectId/versions/allocate` — Atomically allocate next version & signed upload URL
- `POST /api/v1/projects/:projectId/versions/confirm` — Verify STEP header/size and commit version
- `GET /api/v1/projects/:projectId/versions/:versionId/download-url` — Signed download URL for version STEP
- `POST /api/v1/cad/validate` — Server-side CAD validation hook (`501` when noop provider is active)
