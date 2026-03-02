# Instagram DNA Module — Postty v5

## Objective
Build a secure, async backend-only module that extracts “Instagram DNA” from an authenticated Instagram Professional account (Business/Creator) using official Meta/Instagram Platform APIs (no scraping), then computes derived brand signals for later creative generation.

Key constraints:
- Professional accounts only.
- N=18 most recent media.
- Thumbnails only.
- Derived signals only (no raw media persistence by default).
- Manual sync only (no scheduler).
- Rate limit: max 2 sync/day per workspace per IG account.
- Workspace-scoped tenancy (shared within a company/workspace).
- Gemini is used only for structured classification (tone/style/vertical), never for palette extraction.

## Tenancy / Ownership
Every request must include `workspaceId`.
Access control:
1) requireUser()
2) verify Firestore workspace membership (fail-closed)
3) all SQL queries scoped by workspace_id

## Endpoints
1) POST /instagram/dna/connect/start
   - input: { workspaceId, redirectUrl }
   - output: { authUrl, state }

2) GET /instagram/dna/connect/callback
   - input: { code, state }
   - behavior: exchange code -> store encrypted token(s) + ig_user_id
   - output: redirect or JSON for local dev

3) POST /instagram/dna/sync
   - input: { workspaceId, igUserId?, sampleSize?:18, debug?:false }
   - output: { jobId }

4) GET /instagram/dna/jobs/:jobId?workspaceId=...
   - output: { status, progress, dnaProfileId?, error? }

5) GET /instagram/dna/profile?workspaceId=...&igUserId=...
   - output: latest dna profile (effective)

## Persistence (pg)
Tables:
- instagram_connections
- instagram_dna_profiles
- instagram_dna_jobs
- instagram_dna_overrides (optional v1; can be added later)

All tables include:
- workspace_id
- created_by_uid
- timestamps

Uniqueness:
- instagram_connections: UNIQUE(workspace_id, ig_user_id)
- instagram_dna_profiles: UNIQUE(workspace_id, ig_user_id, version)

## DNA Outputs (derived signals)
Identity:
- username, name/display_name (if available), profile_picture_url (S3 if debug)
- bio, website, category if available

Visual system (deterministic):
- palette: primary/secondary/accent/neutrals
- brightness tendency, saturation tendency
- media mix ratio (reels/images/carousels)

Content strategy:
- caption length stats
- emoji density stats
- hashtag density stats
- CTA phrase patterns

Typography proxies (NOT font families):
- text overlay frequency (low/med/high)
- text density (low/med/high)
- approximate text placement zone (top/mid/bottom) if feasible

Gemini classification (structured only):
- tone (minimal/bold/playful/luxury/etc.)
- vertical/category inference
- composition bias (product/lifestyle/infographic)

## Security
- Tokens encrypted at rest; never logged.
- No raw HTML ever sent to Gemini.
- Captions sanitized before Gemini:
  - strip URLs
  - truncate
  - remove control chars
- Abuse controls:
  - instagramDnaQueue concurrency gate
  - rate limit: 2 sync/day/workspace/ig_user_id
- Thumbnails not persisted unless debug=true (internal only).

## Cloud notes
OAuth callback and token exchange must be server-side.
Keep OAuth code isolated in metaOauth.ts for future changes.
