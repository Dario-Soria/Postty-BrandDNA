# Instagram DNA — Build Plan (Cursor Phases)

## Phase 0 — Dependencies & config
- Add required deps (Meta OAuth client / fetch / crypto / pg / etc.)
- Add env placeholders (no secrets in repo)
- Add instagramDnaQueue.ts env: POSTTY_IGDNA_MAX_CONCURRENCY

## Phase 1 — Tenancy wiring
- Ensure workspaceStore.verifyMembership() exists and is canonical (single schema; fail-closed)
- Require workspaceId in all endpoints

## Phase 2 — pg store (module-owned pool pattern)
Create src/services/instagramDnaStore.ts:
- getPool() lazy singleton (DATABASE_URL -> NEON_DATABASE_URL -> POSTGRES_URL)
- ensureInstagramDnaSchema()
- createJob(), updateJob()
- upsertConnection()
- insertDnaProfileVersion()
- getLatestDnaProfile()

## Phase 3 — OAuth connect
Create src/modules/instagramDna/metaOauth.ts:
- buildAuthUrl(workspaceId, redirectUrl)
- validate state (signed/expiring)
- exchange code -> token
- fetch ig_user_id mapping
Store in instagram_connections (encrypted tokens)

Routes:
- POST /instagram/dna/connect/start
- GET /instagram/dna/connect/callback

Stop for review.

## Phase 4 — Sync job + queue
Create src/modules/instagramDna/service.ts:
- POST /instagram/dna/sync -> creates job -> async process
- Acquire instagramDnaQueue slot
- Enforce 2 sync/day cap (workspaceId + ig_user_id)
- Fetch last 18 media + thumbnail URLs via IG API client
- Download thumbnails in-memory only (debug=true optionally persists)

## Phase 5 — Deterministic analyzers
Create analyzers:
- palette.ts (sharp + clustering)
- mediaMix.ts
- captionSignals.ts
- ctaPhrases.ts
Return signals_json + base dna_json

## Phase 6 — Gemini classifier (structured)
Create styleClassifierGemini.ts:
- input: aggregated stats + limited caption samples (<=10) + palette
- output: strict JSON (tone/category/composition bias)
- low temperature, max tokens cap
Never pass raw dumps.

Insert dna_profile version:
- dna_json merged deterministic + Gemini fields

## Phase 7 — Read endpoints
- GET job status
- GET latest profile

## Phase 8 — Test plan
- connect flow
- invalid state replay
- non-member workspaceId
- rate limit 2/day enforcement
- queue concurrency behavior
- missing IG professional account handling