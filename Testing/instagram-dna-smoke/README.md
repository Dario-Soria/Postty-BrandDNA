# Instagram DNA Smoke UI

Tiny disposable frontend to test Google auth + Instagram DNA connect/sync/profile flow, plus Brand DNA v2 semantic analysis, with no console token commands.

## What this is

- Local-only mini UI.
- Uses a tiny local Node proxy to avoid browser CORS issues.
- Keeps testing isolated under `Testing/`.
- Supports Google sign-in in the UI (Firebase project configured by env).

## Run

From repo root:

```bash
node "Testing/instagram-dna-smoke/server.mjs"
```

Open:

```text
http://localhost:9090
```

Optional env overrides:

- `TEST_SMOKE_PORT` (default: `9090`)
- `TEST_SMOKE_BACKEND_BASE` (default: `http://localhost:8080`)
- `TEST_SMOKE_REDIRECT_URL` (default: `http://localhost:<port>/oauth/callback`)

Required public Firebase envs (read from repo `.env`):

- `NEXT_PUBLIC_FIREBASE_API_KEY`
- `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`
- `NEXT_PUBLIC_FIREBASE_PROJECT_ID`
- `NEXT_PUBLIC_FIREBASE_APP_ID`
- `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`
- `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`

Important: the Google sign-in token must come from the same Firebase project your backend verifies (currently `postty-580c9`), or backend auth will reject it with an audience mismatch.

## Flow

1. Click `Sign in with Google`.
2. Confirm:
   - `Auth` card shows `Signed in`.
   - `Firebase Bearer Token` is populated.
   - `workspaceId` auto-resolves (and auto-provisions a smoke workspace for brand-new users).
3. Click `Connect Instagram`, complete OAuth, and verify:
   - `Instagram Connection` card shows `Connected: ...`
   - `IG User ID` auto-populates.
4. Click `Start Sync` and verify:
   - `Job` card changes to `Queued` then `running`/`succeeded`.
   - `Job ID` is auto-populated.
5. When job is `succeeded`, `Get Profile` is triggered automatically (or click it manually) and `Brand DNA Result` should render a full `dna` payload.
6. Click `Analyze Brand v2` to run the Gemini semantic interpretation layer using the same workspace and token.

## Deterministic test runbook

1. Start backend on `http://localhost:8080`.
2. Start smoke UI:
   ```bash
   node "Testing/instagram-dna-smoke/server.mjs"
   ```
3. Open `http://localhost:9090`.
4. Execute this sequence only:
   - `Sign in with Google`
   - `Connect Instagram`
   - `Start Sync`
   - Wait for auto-poll to finish
   - Validate `Brand DNA Result`
5. Success criteria:
   - `Connect Result` includes an OAuth callback response with `ok: true`.
   - `Job Progress` ends in `status: "succeeded"`.
   - `Brand DNA Result` contains `dna.profile`, `dna.palette`, and `dna.classification`.
   - `Brand v2 Semantic Result` returns `ok: true` and a `brandDNA.semantic` object.

## Notes

- This is intentionally throwaway and not production-safe.
- The proxy simply forwards requests to your backend endpoints.
- OAuth callback is handled at `http://localhost:<port>/oauth/callback` and forwarded to backend callback automatically.
- Buttons are intentionally gated by prerequisites so the UI guides the correct order of operations.

## Troubleshooting

### Firebase audience/auth mismatch

Symptoms:
- API responses return auth failures after successful Google sign-in.

Checks:
- Confirm frontend token is from the same Firebase project expected by backend verification.
- Confirm backend Firebase Admin credentials are valid and include a real `FIREBASE_PRIVATE_KEY`.

### Workspace auto-resolution fails

Symptoms:
- `workspaceId` remains empty and sync/profile actions are blocked.

Checks:
- Backend now attempts auto-provision for new users when smoke UI asks for default workspace.
- Ensure backend Firebase Admin credentials can read/write Firestore (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`).
- If it still fails, inspect backend response from `workspace-resolve` for permission errors.

### Meta redirect URI mismatch

Symptoms:
- Instagram OAuth fails before callback, or callback returns an OAuth error.

Checks:
- Meta app redirect URI must exactly match the smoke redirect URL:
  - default: `http://localhost:9090/oauth/callback`
  - or your configured `TEST_SMOKE_REDIRECT_URL`
- Ensure the callback URL includes `backendBase` query param during connect flow (the smoke UI appends it automatically).
