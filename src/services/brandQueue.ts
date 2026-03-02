export type BrandQueueStats = {
  active: number;
  pending: number;
  maxConcurrency: number;
};

const DEFAULT_BRAND_MAX_CONCURRENCY = 2;
const DEFAULT_PER_WORKSPACE_CONCURRENCY = 1;

let active = 0;
const pendingResolvers: Array<() => void> = [];

function releaseNext(): void {
  const next = pendingResolvers.shift();
  if (next) next();
}

function getMaxConcurrency(): number {
  const raw = parseInt(process.env.POSTTY_BRAND_MAX_CONCURRENCY || '', 10);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return DEFAULT_BRAND_MAX_CONCURRENCY;
}

async function waitForGlobalSlot(): Promise<void> {
  const max = getMaxConcurrency();
  if (active < max) return;
  await new Promise<void>((resolve) => pendingResolvers.push(resolve));
}

export async function acquireBrandSlot(): Promise<{
  queueWaitMs: number;
  release: () => void;
}> {
  const queuedAt = Date.now();
  await waitForGlobalSlot();
  active += 1;
  return {
    queueWaitMs: Date.now() - queuedAt,
    release: () => {
      active = Math.max(0, active - 1);
      releaseNext();
    },
  };
}

export function getBrandQueueStats(): BrandQueueStats {
  return {
    active,
    pending: pendingResolvers.length,
    maxConcurrency: getMaxConcurrency(),
  };
}

export function getPerWorkspaceConcurrencyLimit(): number {
  return DEFAULT_PER_WORKSPACE_CONCURRENCY;
}
