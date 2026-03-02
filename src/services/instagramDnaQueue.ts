export type InstagramDnaQueueStats = {
  active: number;
  pending: number;
  maxConcurrency: number;
};

const DEFAULT_IGDNA_MAX_CONCURRENCY = 2;

let active = 0;
const pendingResolvers: Array<() => void> = [];

function releaseNext(): void {
  const next = pendingResolvers.shift();
  if (next) next();
}

function getMaxConcurrency(): number {
  const raw = parseInt(process.env.POSTTY_IGDNA_MAX_CONCURRENCY || '', 10);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return DEFAULT_IGDNA_MAX_CONCURRENCY;
}

async function waitForSlot(): Promise<void> {
  const max = getMaxConcurrency();
  if (active < max) return;
  await new Promise<void>((resolve) => pendingResolvers.push(resolve));
}

export async function acquireInstagramDnaSlot(): Promise<{
  queueWaitMs: number;
  release: () => void;
}> {
  const queuedAt = Date.now();
  await waitForSlot();
  active += 1;
  return {
    queueWaitMs: Date.now() - queuedAt,
    release: () => {
      active = Math.max(0, active - 1);
      releaseNext();
    },
  };
}

export function getInstagramDnaQueueStats(): InstagramDnaQueueStats {
  return {
    active,
    pending: pendingResolvers.length,
    maxConcurrency: getMaxConcurrency(),
  };
}
