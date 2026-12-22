# Desqoo CAD Studio Lite — Backend API

Node.js + TypeScript + Fastify REST API for **Desqoo CAD Studio Lite**, backed by **MySQL** (`mysql2/promise`), **HS256 JWT authentication** (`jose` + `crypto.scrypt`), and **HMAC-SHA256 signed local file storage**.

---

## Tech Stack

- **Runtime**: Node.js 20+ (ESM, strict TypeScript)
- **Framework**: Fastify (`@fastify/cors`, `@fastify/helmet`, `@fastify/rate-limit`)
- **Database**: MySQL 8+ (`mysql2/promise`)
- **Auth & Security**: `jose` (HS256 JWT), `crypto.scrypt` password hashing, `zod` strict validation, Pino log redaction

---

## Directory Structure

```text
backend/
├── migrations/
│   └── 001_init_mysql.sql      # MySQL schema (users, projects, project_versions)
├── src/
│   ├── app.ts                  # Fastify app factory
│   ├── server.ts               # Server entrypoint & MySQL schema initialization
│   ├── middleware/             # JWT auth middleware & error handler
│   ├── routes/                 # health, auth, profile, projects, versions, storage, cad
│   ├── schemas/                # Zod request/response schemas
│   ├── services/               # db.service, storage.service, projects.service, versions.service
│   ├── types/                  # Database row & Fastify request types
│   └── utils/                  # env, errors, logger, step-validator
├── tests/                      # Vitest unit & app.inject() integration tests
├── dist/                       # Pre-built production JS output
└── .env.example                # Environment variable template
```

---

## Environment Variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

```env
NODE_ENV=development
PORT=3001
HOST=0.0.0.0
CORS_ORIGIN=http://localhost:5173
TRUST_PROXY=false

DB_CONNECTION=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_DATABASE=desqoo_cad_studio_lite
DB_USERNAME=root
DB_PASSWORD=

JWT_SECRET=dev-local-jwt-secret-change-in-production-32chars
JWT_EXPIRES_IN=7d
STORAGE_DIR=./storage/cad-files
MAX_CAD_FILE_BYTES=52428800
SIGNED_URL_TTL_SECONDS=300

LOG_LEVEL=info
RATE_LIMIT_MAX=100
RATE_LIMIT_WINDOW_MS=60000
```

> **Production Guards (`NODE_ENV=production`)**:
> - `JWT_SECRET` must be at least 32 characters and not the development default.
> - `DB_USERNAME` cannot be `root` and `DB_PASSWORD` cannot be empty.
> - `CORS_ORIGIN` cannot be `*`.

---

## Database Setup

On startup, `server.ts` runs `ensureMysqlSchema()`, which automatically creates the `desqoo_cad_studio_lite` database and the `users`, `projects`, and `project_versions` tables if they do not exist.

You can also apply the SQL migration manually:

```bash
mysql -h 127.0.0.1 -u root -p < migrations/001_init_mysql.sql
```

---

## Scripts

```bash
npm install          # Install dependencies
npm run dev          # Start development server with tsx watch (http://localhost:3001)
npm run typecheck    # Run tsc --noEmit
npm test             # Run Vitest suite
npm run build        # Compile TypeScript to dist/
npm start            # Run pre-built production server (node dist/server.js)
```

---

## API Endpoints

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Liveness check |
| `GET` | `/health/ready` | Public | Readiness check (`SELECT 1` on MySQL) |
| `POST` | `/api/v1/auth/signup` | Public | Register user & return JWT |
| `POST` | `/api/v1/auth/signin` | Public | Sign in & return JWT |
| `GET` | `/api/v1/auth/me` | JWT | Get authenticated user & profile |
| `GET` / `PATCH` | `/api/v1/profile` | JWT | Read or update user profile |
| `GET` / `POST` | `/api/v1/projects` | JWT | List projects or create project + signed upload URL |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/:projectId` | JWT | Read, update, or delete project & storage files |
| `GET` | `/api/v1/projects/:projectId/original-download-url` | JWT | Mint signed download URL for original STEP |
| `GET` | `/api/v1/projects/:projectId/versions` | JWT | List project versions |
| `POST` | `/api/v1/projects/:projectId/versions/allocate` | JWT | Allocate next version & signed upload URL |
| `POST` | `/api/v1/projects/:projectId/versions/confirm` | JWT | Verify STEP header, SHA-256, & commit version |
| `GET` | `/api/v1/projects/:projectId/versions/:versionId/download-url` | JWT | Mint signed download URL for version STEP |
| `PUT` | `/api/v1/storage/upload?token=...` | Signed Token | Upload `.step`/`.stp` file to `STORAGE_DIR` |
| `GET` | `/api/v1/storage/download?token=...` | Signed Token | Download `.step`/`.stp` file (`attachment`) |
| `POST` | `/api/v1/cad/validate` | JWT | Server-side CAD stub (`501 SERVER_CAD_UNAVAILABLE`) |
