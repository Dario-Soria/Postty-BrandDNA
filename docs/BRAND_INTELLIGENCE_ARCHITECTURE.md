# Brand Intelligence Module — Postty v4.0

## Objective

Build a secure, async backend module that:

- Extracts brand parameters from:
  - Website URL
  - Instagram profile
- Uses Playwright for reliable rendering
- Extracts:
  - Logos (uploaded to S3)
  - Color palette (deterministic)
  - Fonts (best-effort)
  - Layout tendencies
  - CTA style
  - Tone hints (Gemini structured output)
- Persists all data in pg
- Is scoped by workspace_id (multi-tenant)
- Supports manual overrides
- Is hardened against abuse, SSRF, injection

---

# Tenancy Model

WorkspaceId MUST be provided explicitly in every API call.

Brand data is scoped by:
  workspace_id

Uniqueness constraint:
  UNIQUE(workspace_id, source_type, source_value)

All reads/writes must verify:
- requireUser()
- Firestore workspace membership
- workspace_id scoping in SQL queries

---

# Rate Limits

Per workspace:
- 3 jobs per minute
- 25 jobs per day
- 1 concurrent job per workspace

Global:
- POSTTY_BRAND_MAX_CONCURRENCY=2

---

# Database (pg)

Tables:

- brand_jobs
- brand_profiles
- brand_profile_versions
- brand_profile_overrides

All contain:
- workspace_id
- created_by_uid
- timestamps

brand_profiles includes:
- profile_json (final structured data)
- signals_json (raw extracted signals)
- confidence_score
- status

---

# Async Execution Model

POST /brand/intelligence/jobs

1. Create brand_jobs row (status=queued)
2. Acquire brandQueue slot
3. Execute extraction pipeline
4. Upsert brand profile
5. Insert version
6. Release slot
7. Update job status

GET /brand/intelligence/jobs/:jobId
Returns status + profileId

---

# Playwright Security (Cloud Deployment)

Deployment: Cloud Run

Requirements:
- npx playwright install --with-deps
- 1–2GB memory minimum
- Low container concurrency

Playwright Hardening:
- Allow only http/https
- Block private IP ranges
- Max 3 redirects
- Timeout: 10s
- Intercept network requests:
  Allow:
    document
    stylesheet
    image
    font
  Block:
    xhr
    websocket
    fetch
    media

Never persist screenshots.

---

# Extraction Strategy

## Logos
Priority:
1. favicon
2. og:image
3. img/svg containing "logo"
4. header region assets

All uploaded to S3.

## Colors
Deterministic:
- CSS variables
- computed styles
- image clustering
Tools:
- sharp
- node-vibrant
- k-means

## Fonts
Sample:
- body
- h1
- nav
- buttons

Best-effort extraction.

## Style Hints (Gemini)
Only structured JSON classification.
Never pass raw HTML.
Temperature low.
Strict schema enforced.

---

# Security Rules

- Fail safe, never permissive.
- Never trust client IDs.
- Never expose raw scraped content to LLM.
- Never store external URLs without sanitizing.
- All queries scoped by workspace_id.
- Enforce rate limits.
- Cap image size (10MB).
- Max 15 image downloads per job.

---

# Manual Overrides

PATCH /brand/intelligence/profiles/:profileId/override

Creates new version.
Does not mutate history.
Effective profile = base + latest override.

---

# Future Integration

Image generation engine consumes:
  brandProfile.profile_json

No re-scraping required.