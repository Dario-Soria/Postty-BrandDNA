# Brand Intelligence — Implementation Plan

## Phase 1 — Workspace Support (Firestore)

Create:
src/services/workspaceStore.ts

Implement:
- verifyMembership(uid, workspaceId)
- ensure workspace exists
- role validation

All brand endpoints require workspaceId.

---

## Phase 2 — pg Store

Create:
src/services/brandProfileStore.ts

Implement:
- getPool() (same pattern as referenceLibrarySqlite.ts)
- ensureBrandSchema()
- createJob()
- updateJobStatus()
- upsertBrandProfile()
- createVersion()
- applyOverride()
- getProfileById()

Add UNIQUE(workspace_id, source_type, source_value)

---

## Phase 3 — brandQueue

Create:
src/services/brandQueue.ts

Same pattern as pipelineQueue.ts

Env:
POSTTY_BRAND_MAX_CONCURRENCY=2

---

## Phase 4 — Routes

Create:
src/routes/brand-intelligence.ts

Endpoints:
POST /brand/intelligence/jobs
GET /brand/intelligence/jobs/:jobId
GET /brand/intelligence/profiles/:profileId
PATCH override

All:
- requireUser()
- verifyMembership()
- workspace scoping

---

## Phase 5 — Collectors (Playwright)

Create:
- websiteCollector.ts
- instagramCollector.ts

Add:
- URL validation
- request interception
- timeout control
- private IP blocking

---

## Phase 6 — Extractors

Create:
- logoExtractor.ts
- colorExtractor.ts
- fontExtractor.ts
- confidenceScorer.ts

Deterministic first.
Gemini only for style classification.

---

## Phase 7 — S3 Upload

Use imageUploader.ts
Never store external URLs.

---

## Phase 8 — Testing

Test:
- JS-heavy website
- Static website
- Shopify site
- Instagram profile
- Invalid domain
- Private IP attempt
- Large image site
- Timeout case

Validate:
- workspace scoping
- job lifecycle
- rate limiting
- concurrency gate
- override persistence