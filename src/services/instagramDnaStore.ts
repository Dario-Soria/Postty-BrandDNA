import { randomUUID } from 'crypto';
import { getPgPool } from './db/pgPool';

export type InstagramDnaJobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export type InstagramConnectionRecord = {
  id: string;
  workspace_id: string;
  ig_user_id: string;
  access_token_encrypted: string;
  expires_at: string | null;
  scopes: string[];
  created_by_uid: string;
  created_at: string;
  updated_at: string;
  // Deprecated legacy columns kept nullable during migration window.
  ig_username?: string | null;
  meta_user_id?: string | null;
};

export type InstagramDnaJobRecord = {
  id: string;
  workspace_id: string;
  ig_user_id: string;
  created_by_uid: string;
  status: InstagramDnaJobStatus;
  progress_json: Record<string, unknown>;
  result_json: Record<string, unknown>;
  error_message: string | null;
  input_json: Record<string, unknown>;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type InstagramDnaProfileRecord = {
  id: string;
  workspace_id: string;
  ig_user_id: string;
  version: number;
  created_by_uid: string;
  sample_size: number;
  dna_json: Record<string, unknown>;
  signals_json: Record<string, unknown>;
  created_at: string;
};

let schemaReady = false;

function mapConnectionRow(row: any): InstagramConnectionRecord {
  const scopes = Array.isArray(row.scopes)
    ? row.scopes.map((item: unknown) => String(item))
    : Array.isArray(row.scopes_json)
      ? row.scopes_json.map((item: unknown) => String(item))
      : [];
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    ig_user_id: String(row.ig_user_id),
    access_token_encrypted: String(row.access_token_encrypted),
    expires_at: row.expires_at
      ? new Date(row.expires_at).toISOString()
      : row.token_expires_at
        ? new Date(row.token_expires_at).toISOString()
        : null,
    scopes,
    created_by_uid: String(row.created_by_uid),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    ig_username: row.ig_username ? String(row.ig_username) : null,
    meta_user_id: row.meta_user_id ? String(row.meta_user_id) : null,
  };
}

function toRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapJobRow(row: any): InstagramDnaJobRecord {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    ig_user_id: String(row.ig_user_id),
    created_by_uid: String(row.created_by_uid),
    status: String(row.status) as InstagramDnaJobStatus,
    progress_json: toRecord(row.progress_json),
    result_json: toRecord(row.result_json),
    error_message: row.error_message ? String(row.error_message) : null,
    input_json: toRecord(row.input_json),
    created_at: new Date(row.created_at).toISOString(),
    started_at: row.started_at ? new Date(row.started_at).toISOString() : null,
    finished_at: row.finished_at ? new Date(row.finished_at).toISOString() : null,
  };
}

function mapProfileRow(row: any): InstagramDnaProfileRecord {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    ig_user_id: String(row.ig_user_id),
    version: Number(row.version),
    created_by_uid: String(row.created_by_uid),
    sample_size: Number(row.sample_size),
    dna_json: toRecord(row.dna_json),
    signals_json: toRecord(row.signals_json),
    created_at: new Date(row.created_at).toISOString(),
  };
}

export async function ensureInstagramDnaSchema(): Promise<void> {
  if (schemaReady) return;
  const pool = getPgPool();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS instagram_connections (
      id uuid PRIMARY KEY,
      workspace_id text NOT NULL,
      ig_user_id text NOT NULL,
      access_token_encrypted text NOT NULL,
      expires_at timestamptz NULL,
      scopes text[] NULL,
      created_by_uid text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`
    ALTER TABLE instagram_connections
      ADD COLUMN IF NOT EXISTS expires_at timestamptz NULL,
      ADD COLUMN IF NOT EXISTS scopes text[] NULL,
      ADD COLUMN IF NOT EXISTS ig_username text NULL,
      ADD COLUMN IF NOT EXISTS meta_user_id text NULL,
      ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
  `);
  // Deprecated legacy columns (ex: page_id/fb_user_id/meta_user_id/ig_username/token_expires_at/scopes_json)
  // are intentionally preserved for backward compatibility and will be removed in a later migration.
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'instagram_connections_workspace_ig_user_key'
      ) THEN
        ALTER TABLE instagram_connections
        ADD CONSTRAINT instagram_connections_workspace_ig_user_key UNIQUE (workspace_id, ig_user_id);
      END IF;
    END $$;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS instagram_dna_jobs (
      id uuid PRIMARY KEY,
      workspace_id text NOT NULL,
      ig_user_id text NOT NULL,
      created_by_uid text NOT NULL,
      status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')) DEFAULT 'queued',
      progress_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      result_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      error_message text NULL,
      input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz NULL,
      finished_at timestamptz NULL
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS instagram_dna_profiles (
      id uuid PRIMARY KEY,
      workspace_id text NOT NULL,
      ig_user_id text NOT NULL,
      version int NOT NULL,
      created_by_uid text NOT NULL,
      sample_size int NOT NULL,
      dna_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      signals_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (workspace_id, ig_user_id, version)
    );
  `);

  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_instagram_connections_workspace ON instagram_connections(workspace_id);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_instagram_dna_jobs_workspace ON instagram_dna_jobs(workspace_id, created_at DESC);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_instagram_dna_profiles_workspace ON instagram_dna_profiles(workspace_id, created_at DESC);`
  );
  await pool.query(`
    CREATE TABLE IF NOT EXISTS instagram_oauth_states (
      nonce text PRIMARY KEY,
      workspace_id text NOT NULL,
      uid text NOT NULL,
      expires_at timestamptz NOT NULL,
      used_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_instagram_oauth_states_expires ON instagram_oauth_states(expires_at);`
  );
  await pool.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_instagram_oauth_states_nonce_unique ON instagram_oauth_states(nonce);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_instagram_dna_jobs_workspace_ig_user ON instagram_dna_jobs(workspace_id, ig_user_id);`
  );

  schemaReady = true;
}

export async function createInstagramOauthState(params: {
  nonce: string;
  workspaceId: string;
  uid: string;
  expiresAt: string;
}): Promise<void> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  await pool.query(
    `
    DELETE FROM instagram_oauth_states
    WHERE expires_at < now() OR (used_at IS NOT NULL AND used_at < now() - interval '1 day')
    `
  );
  await pool.query(
    `
    INSERT INTO instagram_oauth_states
      (nonce, workspace_id, uid, expires_at, used_at)
    VALUES
      ($1, $2, $3, $4, NULL)
    ON CONFLICT (nonce)
    DO UPDATE SET
      workspace_id = EXCLUDED.workspace_id,
      uid = EXCLUDED.uid,
      expires_at = EXCLUDED.expires_at,
      used_at = NULL
    `,
    [params.nonce, params.workspaceId, params.uid, params.expiresAt]
  );
}

export async function consumeInstagramOauthState(params: {
  nonce: string;
  workspaceId: string;
  uid: string;
}): Promise<boolean> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const result = await pool.query(
    `
    UPDATE instagram_oauth_states
    SET used_at = now()
    WHERE nonce = $1
      AND workspace_id = $2
      AND uid = $3
      AND used_at IS NULL
      AND expires_at > now()
    RETURNING nonce
    `,
    [params.nonce, params.workspaceId, params.uid]
  );
  return result.rows.length > 0;
}

export async function upsertInstagramConnection(params: {
  workspaceId: string;
  createdByUid: string;
  igUserId: string;
  igUsername: string | null;
  metaUserId: string;
  encryptedAccessToken: string;
  expiresAt: string | null;
  scopes: string[];
}): Promise<InstagramConnectionRecord> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();

  const result = await pool.query(
    `
    INSERT INTO instagram_connections
      (
        id,
        workspace_id,
        ig_user_id,
        ig_username,
        meta_user_id,
        access_token_encrypted,
        expires_at,
        scopes,
        created_by_uid
      )
    VALUES
      ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9)
    ON CONFLICT (workspace_id, ig_user_id)
    DO UPDATE SET
      ig_username = EXCLUDED.ig_username,
      meta_user_id = EXCLUDED.meta_user_id,
      access_token_encrypted = EXCLUDED.access_token_encrypted,
      expires_at = EXCLUDED.expires_at,
      scopes = EXCLUDED.scopes,
      updated_at = now()
    RETURNING *
    `,
    [
      randomUUID(),
      params.workspaceId,
      params.igUserId,
      params.igUsername,
      params.metaUserId,
      params.encryptedAccessToken,
      params.expiresAt,
      params.scopes,
      params.createdByUid,
    ]
  );

  return mapConnectionRow(result.rows[0]);
}

export async function getInstagramConnection(params: {
  workspaceId: string;
  igUserId: string;
}): Promise<InstagramConnectionRecord | null> {
  return getConnectionByWorkspaceAndIgUser(params.workspaceId, params.igUserId);
}

export async function getConnectionByWorkspaceAndIgUser(
  workspaceId: string,
  igUserId: string
): Promise<InstagramConnectionRecord | null> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const result = await pool.query(
    `
    SELECT *
    FROM instagram_connections
    WHERE workspace_id = $1 AND ig_user_id = $2
    LIMIT 1
    `,
    [workspaceId, igUserId]
  );
  if (result.rows.length === 0) return null;
  return mapConnectionRow(result.rows[0]);
}

export async function getLatestInstagramConnection(workspaceId: string): Promise<InstagramConnectionRecord | null> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const result = await pool.query(
    `
    SELECT *
    FROM instagram_connections
    WHERE workspace_id = $1
    ORDER BY updated_at DESC
    LIMIT 1
    `,
    [workspaceId]
  );
  if (result.rows.length === 0) return null;
  return mapConnectionRow(result.rows[0]);
}

async function assertSyncRateLimit(workspaceId: string, igUserId: string): Promise<void> {
  const pool = getPgPool();
  const result = await pool.query(
    `
    SELECT count(*)::int AS total
    FROM instagram_dna_jobs
    WHERE workspace_id = $1
      AND ig_user_id = $2
      AND status IN ('queued', 'running', 'succeeded')
      AND created_at >= now() - interval '24 hour'
    `,
    [workspaceId, igUserId]
  );
  const total = Number(result.rows[0]?.total || 0);
  if (total >= 2) {
    throw new Error('Rate limit exceeded: max 2 instagram dna syncs per day per workspace/account');
  }
}

export async function createInstagramDnaJob(params: {
  workspaceId: string;
  igUserId: string;
  createdByUid: string;
  inputJson: Record<string, unknown>;
}): Promise<InstagramDnaJobRecord> {
  await ensureInstagramDnaSchema();
  await assertSyncRateLimit(params.workspaceId, params.igUserId);
  const pool = getPgPool();
  const result = await pool.query(
    `
    INSERT INTO instagram_dna_jobs
      (id, workspace_id, ig_user_id, created_by_uid, status, progress_json, result_json, input_json)
    VALUES
      ($1, $2, $3, $4, 'queued', '{}'::jsonb, '{}'::jsonb, $5::jsonb)
    RETURNING *
    `,
    [randomUUID(), params.workspaceId, params.igUserId, params.createdByUid, JSON.stringify(params.inputJson)]
  );
  return mapJobRow(result.rows[0]);
}

export async function claimNextInstagramDnaJob(): Promise<InstagramDnaJobRecord | null> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const candidate = await client.query(
      `
      SELECT id, workspace_id
      FROM instagram_dna_jobs
      WHERE status = 'queued'
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
      `
    );
    if (candidate.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }
    const id = String(candidate.rows[0].id);
    const workspaceId = String(candidate.rows[0].workspace_id);
    const updated = await client.query(
      `
      UPDATE instagram_dna_jobs
      SET status = 'running', started_at = now(), error_message = NULL
      WHERE id = $1 AND workspace_id = $2
      RETURNING *
      `,
      [id, workspaceId]
    );
    await client.query('COMMIT');
    return mapJobRow(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function failStaleRunningInstagramDnaJobs(maxAgeMinutes = 10): Promise<number> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const safeAgeMinutes = Math.max(1, Math.round(maxAgeMinutes));
  const result = await pool.query(
    `
    UPDATE instagram_dna_jobs
    SET
      status = 'failed',
      error_message = 'Job timed out while running',
      finished_at = now()
    WHERE status = 'running'
      AND started_at IS NOT NULL
      AND started_at < now() - ($1::text || ' minutes')::interval
    `,
    [String(safeAgeMinutes)]
  );
  return Number(result.rowCount || 0);
}

export async function updateInstagramDnaJob(params: {
  workspaceId: string;
  jobId: string;
  status?: InstagramDnaJobStatus;
  progressJson?: Record<string, unknown>;
  resultJson?: Record<string, unknown>;
  errorMessage?: string | null;
}): Promise<void> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const nextStatus = params.status ?? null;
  const finished = nextStatus === 'succeeded' || nextStatus === 'failed';
  const hasErrorMessage = params.errorMessage !== undefined;

  await pool.query(
    `
    UPDATE instagram_dna_jobs
    SET
      status = COALESCE($3, status),
      progress_json = COALESCE($4::jsonb, progress_json),
      result_json = COALESCE($5::jsonb, result_json),
      error_message = CASE WHEN $7 THEN $6 ELSE error_message END,
      finished_at = CASE WHEN $8 THEN now() ELSE finished_at END
    WHERE id = $1 AND workspace_id = $2
    `,
    [
      params.jobId,
      params.workspaceId,
      nextStatus,
      params.progressJson ? JSON.stringify(params.progressJson) : null,
      params.resultJson ? JSON.stringify(params.resultJson) : null,
      params.errorMessage ?? null,
      hasErrorMessage,
      finished,
    ]
  );
}

export async function getInstagramDnaJobById(params: {
  workspaceId: string;
  jobId: string;
}): Promise<InstagramDnaJobRecord | null> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const result = await pool.query(
    `
    SELECT *
    FROM instagram_dna_jobs
    WHERE id = $1 AND workspace_id = $2
    LIMIT 1
    `,
    [params.jobId, params.workspaceId]
  );
  if (result.rows.length === 0) return null;
  return mapJobRow(result.rows[0]);
}

export async function insertInstagramDnaProfileVersion(params: {
  workspaceId: string;
  igUserId: string;
  createdByUid: string;
  sampleSize: number;
  dnaJson: Record<string, unknown>;
  signalsJson: Record<string, unknown>;
}): Promise<InstagramDnaProfileRecord> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const versionRes = await client.query(
      `
      SELECT COALESCE(MAX(version), 0)::int AS max_version
      FROM instagram_dna_profiles
      WHERE workspace_id = $1 AND ig_user_id = $2
      `,
      [params.workspaceId, params.igUserId]
    );
    const nextVersion = Number(versionRes.rows[0]?.max_version || 0) + 1;
    const inserted = await client.query(
      `
      INSERT INTO instagram_dna_profiles
        (id, workspace_id, ig_user_id, version, created_by_uid, sample_size, dna_json, signals_json)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
      RETURNING *
      `,
      [
        randomUUID(),
        params.workspaceId,
        params.igUserId,
        nextVersion,
        params.createdByUid,
        params.sampleSize,
        JSON.stringify(params.dnaJson),
        JSON.stringify(params.signalsJson),
      ]
    );
    await client.query('COMMIT');
    return mapProfileRow(inserted.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function completeInstagramDnaJobWithProfile(params: {
  workspaceId: string;
  igUserId: string;
  createdByUid: string;
  sampleSize: number;
  dnaJson: Record<string, unknown>;
  signalsJson: Record<string, unknown>;
  jobId: string;
}): Promise<InstagramDnaProfileRecord> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const versionRes = await client.query(
      `
      SELECT COALESCE(MAX(version), 0)::int AS max_version
      FROM instagram_dna_profiles
      WHERE workspace_id = $1 AND ig_user_id = $2
      `,
      [params.workspaceId, params.igUserId]
    );
    const nextVersion = Number(versionRes.rows[0]?.max_version || 0) + 1;
    const inserted = await client.query(
      `
      INSERT INTO instagram_dna_profiles
        (id, workspace_id, ig_user_id, version, created_by_uid, sample_size, dna_json, signals_json)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
      RETURNING *
      `,
      [
        randomUUID(),
        params.workspaceId,
        params.igUserId,
        nextVersion,
        params.createdByUid,
        params.sampleSize,
        JSON.stringify(params.dnaJson),
        JSON.stringify(params.signalsJson),
      ]
    );
    await client.query(
      `
      UPDATE instagram_dna_jobs
      SET
        status = 'succeeded',
        progress_json = $3::jsonb,
        result_json = $4::jsonb,
        error_message = NULL,
        finished_at = now()
      WHERE id = $1 AND workspace_id = $2
      `,
      [
        params.jobId,
        params.workspaceId,
        JSON.stringify({
          phase: 'completed',
          version: nextVersion,
        }),
        JSON.stringify({
          dnaProfileId: String(inserted.rows[0].id),
          version: nextVersion,
        }),
      ]
    );
    await client.query('COMMIT');
    return mapProfileRow(inserted.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function getLatestInstagramDnaProfile(params: {
  workspaceId: string;
  igUserId: string;
}): Promise<InstagramDnaProfileRecord | null> {
  await ensureInstagramDnaSchema();
  const pool = getPgPool();
  const result = await pool.query(
    `
    SELECT *
    FROM instagram_dna_profiles
    WHERE workspace_id = $1 AND ig_user_id = $2
    ORDER BY version DESC
    LIMIT 1
    `,
    [params.workspaceId, params.igUserId]
  );
  if (result.rows.length === 0) return null;
  return mapProfileRow(result.rows[0]);
}
