import { Pool } from 'pg';

let poolSingleton: Pool | null = null;

function normalizeDatabaseUrl(raw: string): string {
  let value = (raw || '').trim();
  if (!value) return '';

  if (value.toLowerCase().startsWith('psql ')) {
    value = value.slice('psql '.length).trim();
  }

  if (
    (value.startsWith("'") && value.endsWith("'") && value.length > 2) ||
    (value.startsWith('"') && value.endsWith('"') && value.length > 2)
  ) {
    value = value.slice(1, -1).trim();
  }

  return value;
}

export function getPgPool(): Pool {
  if (poolSingleton) return poolSingleton;

  const connectionString = normalizeDatabaseUrl(
    process.env.DATABASE_URL || process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL || ''
  );

  if (!connectionString) {
    throw new Error('Missing DATABASE_URL (or NEON_DATABASE_URL/POSTGRES_URL)');
  }

  poolSingleton = new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 60000,
    idleTimeoutMillis: 30000,
  });

  return poolSingleton;
}
