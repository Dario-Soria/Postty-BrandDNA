import { randomUUID } from 'crypto';
import { getPgPool } from './db/pgPool';
import { getPerWorkspaceConcurrencyLimit } from './brandQueue';

export type BrandSourceType = 'website' | 'instagram';
export type BrandJobStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type BrandProfileStatus = 'ready' | 'processing' | 'failed';

export type BrandJobRecord = {
  id: string;
  workspace_id: string;
  created_by_uid: string;
  source_type: BrandSourceType;
  source_value: string;
  status: BrandJobStatus;
  error_message: string | null;
  profile_id: string | null;
  input_json: unknown;
  result_json: unknown;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type BrandProfileRecord = {
  id: string;
  workspace_id: string;
  source_type: BrandSourceType;
  source_value: string;
  status: BrandProfileStatus;
  confidence_score: number | null;
  profile_json: unknown;
  signals_json: unknown;
  created_by_uid: string;
  created_at: string;
  updated_at: string;
};

let schemaReady = false;

function normalizeSourceValue(value: string): string {
  return value.trim().toLowerCase();
}

function mapJobRow(row: any): BrandJobRecord {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    created_by_uid: String(row.created_by_uid),
    source_type: row.source_type as BrandSourceType,
    source_value: String(row.source_value),
    status: row.status as BrandJobStatus,
    error_message: row.error_message ? String(row.error_message) : null,
    profile_id: row.profile_id ? String(row.profile_id) : null,
    input_json: row.input_json ?? null,
    result_json: row.result_json ?? null,
    created_at: new Date(row.created_at).toISOString(),
    started_at: row.started_at ? new Date(row.started_at).toISOString() : null,
    finished_at: row.finished_at ? new Date(row.finished_at).toISOString() : null,
  };
}

function mapProfileRow(row: any): BrandProfileRecord {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    source_type: row.source_type as BrandSourceType,
    source_value: String(row.source_value),
    status: row.status as BrandProfileStatus,
    confidence_score: row.confidence_score === null ? null : Number(row.confidence_score),
    profile_json: row.profile_json ?? {},
    signals_json: row.signals_json ?? {},
    created_by_uid: String(row.created_by_uid),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export async function ensureBrandSchema(): Promise<void> {
  if (schemaReady) return;
  const pool = getPgPool();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS brand_jobs (
      id uuid PRIMARY KEY,
      workspace_id text NOT NULL,
      created_by_uid text NOT NULL,
      source_type text NOT NULL CHECK (source_type IN ('website', 'instagram')),
      source_value text NOT NULL,
      status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
      input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      result_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      error_message text NULL,
      profile_id uuid NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz NULL,
      finished_at timestamptz NULL
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS brand_profiles (
      id uuid PRIMARY KEY,
      workspace_id text NOT NULL,
      source_type text NOT NULL CHECK (source_type IN ('website', 'instagram')),
      source_value text NOT NULL,
      status text NOT NULL CHECK (status IN ('ready', 'processing', 'failed')),
      confidence_score numeric(5,4) NULL,
      profile_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      signals_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_by_uid text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (workspace_id, source_type, source_value)
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS brand_profile_versions (
      id uuid PRIMARY KEY,
      workspace_id text NOT NULL,
      profile_id uuid NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
      created_by_uid text NOT NULL,
      source text NOT NULL CHECK (source IN ('job', 'override')),
      version_json jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS brand_profile_overrides (
      id uuid PRIMARY KEY,
      workspace_id text NOT NULL,
      profile_id uuid NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
      created_by_uid text NOT NULL,
      override_json jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_brand_jobs_workspace_created ON brand_jobs(workspace_id, created_at DESC);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_brand_jobs_status_created ON brand_jobs(status, created_at ASC);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_brand_profiles_workspace_updated ON brand_profiles(workspace_id, updated_at DESC);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_brand_profile_versions_profile_created ON brand_profile_versions(profile_id, created_at DESC);`
  );
  await pool.query(
    `CREATE INDEX IF NOT EXISTS idx_brand_profile_overrides_profile_created ON brand_profile_overrides(profile_id, created_at DESC);`
  );

  schemaReady = true;
}

export async function assertWorkspaceRateLimits(workspaceId: string): Promise<void> {
  await ensureBrandSchema();
  const pool = getPgPool();

  const [minuteRes, dayRes, runningRes] = await Promise.all([
    pool.query(
      `SELECT count(*)::int AS total FROM brand_jobs WHERE workspace_id = $1 AND created_at >= now() - interval '1 minute'`,
      [workspaceId]
    ),
    pool.query(
      `SELECT count(*)::int AS total FROM brand_jobs WHERE workspace_id = $1 AND created_at >= now() - interval '24 hour'`,
      [workspaceId]
    ),
    pool.query(
      `SELECT count(*)::int AS total FROM brand_jobs WHERE workspace_id = $1 AND status = 'running'`,
      [workspaceId]
    ),
  ]);

  const minuteCount = Number(minuteRes.rows[0]?.total || 0);
  const dayCount = Number(dayRes.rows[0]?.total || 0);
  const runningCount = Number(runningRes.rows[0]?.total || 0);

  if (minuteCount >= 3) {
    throw new Error('Rate limit exceeded: max 3 brand jobs per minute per workspace');
  }
  if (dayCount >= 25) {
    throw new Error('Rate limit exceeded: max 25 brand jobs per day per workspace');
  }
  if (runningCount >= getPerWorkspaceConcurrencyLimit()) {
    throw new Error('Rate limit exceeded: max 1 concurrent brand job per workspace');
  }
}

export async function createJob(params: {
  workspaceId: string;
  createdByUid: string;
  sourceType: BrandSourceType;
  sourceValue: string;
  inputJson?: unknown;
}): Promise<BrandJobRecord> {
  await ensureBrandSchema();
  await assertWorkspaceRateLimits(params.workspaceId);
  const pool = getPgPool();

  const result = await pool.query(
    `INSERT INTO brand_jobs
      (id, workspace_id, created_by_uid, source_type, source_value, status, input_json, result_json)
     VALUES
      ($1, $2, $3, $4, $5, 'queued', $6::jsonb, '{}'::jsonb)
     RETURNING *`,
    [
      randomUUID(),
      params.workspaceId,
      params.createdByUid,
      params.sourceType,
      normalizeSourceValue(params.sourceValue),
      JSON.stringify(params.inputJson ?? {}),
    ]
  );

  return mapJobRow(result.rows[0]);
}

export async function claimNextQueuedJob(): Promise<BrandJobRecord | null> {
  await ensureBrandSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const candidate = await client.query(
      `
      SELECT j.id
      FROM brand_jobs j
      WHERE j.status = 'queued'
        AND NOT EXISTS (
          SELECT 1
          FROM brand_jobs r
          WHERE r.workspace_id = j.workspace_id
            AND r.status = 'running'
        )
      ORDER BY j.created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
      `
    );

    if (candidate.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    const id = String(candidate.rows[0].id);
    const updated = await client.query(
      `
      UPDATE brand_jobs
      SET status = 'running', started_at = now(), error_message = NULL
      WHERE id = $1
      RETURNING *
      `,
      [id]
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

export async function updateJobStatus(params: {
  jobId: string;
  workspaceId: string;
  status: BrandJobStatus;
  profileId?: string | null;
  resultJson?: unknown;
  errorMessage?: string | null;
}): Promise<void> {
  await ensureBrandSchema();
  const pool = getPgPool();

  const finished = params.status === 'succeeded' || params.status === 'failed';
  await pool.query(
    `
    UPDATE brand_jobs
    SET
      status = $3,
      profile_id = COALESCE($4, profile_id),
      result_json = COALESCE($5::jsonb, result_json),
      error_message = $6,
      finished_at = CASE WHEN $7 THEN now() ELSE finished_at END
    WHERE id = $1 AND workspace_id = $2
    `,
    [
      params.jobId,
      params.workspaceId,
      params.status,
      params.profileId ?? null,
      params.resultJson ? JSON.stringify(params.resultJson) : null,
      params.errorMessage ?? null,
      finished,
    ]
  );
}

export async function getJobById(params: {
  workspaceId: string;
  jobId: string;
}): Promise<BrandJobRecord | null> {
  await ensureBrandSchema();
  const pool = getPgPool();
  const result = await pool.query(
    `SELECT * FROM brand_jobs WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
    [params.jobId, params.workspaceId]
  );
  if (result.rows.length === 0) return null;
  return mapJobRow(result.rows[0]);
}

export async function upsertBrandProfile(params: {
  workspaceId: string;
  sourceType: BrandSourceType;
  sourceValue: string;
  createdByUid: string;
  status: BrandProfileStatus;
  confidenceScore: number | null;
  profileJson: unknown;
  signalsJson: unknown;
}): Promise<BrandProfileRecord> {
  await ensureBrandSchema();
  const pool = getPgPool();

  const result = await pool.query(
    `
    INSERT INTO brand_profiles
      (id, workspace_id, source_type, source_value, status, confidence_score, profile_json, signals_json, created_by_uid)
    VALUES
      ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
    ON CONFLICT (workspace_id, source_type, source_value)
    DO UPDATE SET
      status = EXCLUDED.status,
      confidence_score = EXCLUDED.confidence_score,
      profile_json = EXCLUDED.profile_json,
      signals_json = EXCLUDED.signals_json,
      updated_at = now()
    RETURNING *
    `,
    [
      randomUUID(),
      params.workspaceId,
      params.sourceType,
      normalizeSourceValue(params.sourceValue),
      params.status,
      params.confidenceScore,
      JSON.stringify(params.profileJson ?? {}),
      JSON.stringify(params.signalsJson ?? {}),
      params.createdByUid,
    ]
  );

  return mapProfileRow(result.rows[0]);
}

export async function createVersion(params: {
  workspaceId: string;
  profileId: string;
  createdByUid: string;
  source: 'job' | 'override';
  versionJson: unknown;
}): Promise<void> {
  await ensureBrandSchema();
  const pool = getPgPool();
  await pool.query(
    `
    INSERT INTO brand_profile_versions
      (id, workspace_id, profile_id, created_by_uid, source, version_json)
    VALUES
      ($1, $2, $3, $4, $5, $6::jsonb)
    `,
    [
      randomUUID(),
      params.workspaceId,
      params.profileId,
      params.createdByUid,
      params.source,
      JSON.stringify(params.versionJson ?? {}),
    ]
  );
}

function deepMerge(base: any, patch: any): any {
  if (Array.isArray(base) || Array.isArray(patch)) return patch;
  if (
    base &&
    patch &&
    typeof base === 'object' &&
    typeof patch === 'object' &&
    !Array.isArray(base) &&
    !Array.isArray(patch)
  ) {
    const output: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(patch)) {
      output[k] = deepMerge((base as Record<string, unknown>)[k], v);
    }
    return output;
  }
  return patch;
}

export async function getLatestOverride(params: {
  workspaceId: string;
  profileId: string;
}): Promise<Record<string, unknown> | null> {
  await ensureBrandSchema();
  const pool = getPgPool();
  const result = await pool.query(
    `
    SELECT override_json
    FROM brand_profile_overrides
    WHERE workspace_id = $1 AND profile_id = $2
    ORDER BY created_at DESC
    LIMIT 1
    `,
    [params.workspaceId, params.profileId]
  );
  if (result.rows.length === 0) return null;
  const raw = result.rows[0]?.override_json;
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

export async function applyOverride(params: {
  workspaceId: string;
  profileId: string;
  createdByUid: string;
  overrideJson: Record<string, unknown>;
}): Promise<BrandProfileRecord> {
  await ensureBrandSchema();
  const pool = getPgPool();

  const existing = await pool.query(
    `SELECT * FROM brand_profiles WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
    [params.profileId, params.workspaceId]
  );
  if (existing.rows.length === 0) {
    throw new Error('Profile not found');
  }

  await pool.query(
    `
    INSERT INTO brand_profile_overrides
      (id, workspace_id, profile_id, created_by_uid, override_json)
    VALUES
      ($1, $2, $3, $4, $5::jsonb)
    `,
    [
      randomUUID(),
      params.workspaceId,
      params.profileId,
      params.createdByUid,
      JSON.stringify(params.overrideJson),
    ]
  );

  const baseProfile = existing.rows[0]?.profile_json ?? {};
  const mergedProfile = deepMerge(baseProfile, params.overrideJson);

  const updated = await pool.query(
    `
    UPDATE brand_profiles
    SET profile_json = $3::jsonb, updated_at = now()
    WHERE id = $1 AND workspace_id = $2
    RETURNING *
    `,
    [params.profileId, params.workspaceId, JSON.stringify(mergedProfile)]
  );

  await createVersion({
    workspaceId: params.workspaceId,
    profileId: params.profileId,
    createdByUid: params.createdByUid,
    source: 'override',
    versionJson: mergedProfile,
  });

  return mapProfileRow(updated.rows[0]);
}

export async function getProfileById(params: {
  workspaceId: string;
  profileId: string;
}): Promise<BrandProfileRecord | null> {
  await ensureBrandSchema();
  const pool = getPgPool();

  const result = await pool.query(
    `SELECT * FROM brand_profiles WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
    [params.profileId, params.workspaceId]
  );
  if (result.rows.length === 0) return null;
  return mapProfileRow(result.rows[0]);
}
