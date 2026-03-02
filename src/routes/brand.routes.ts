import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireUser } from '../services/auth';
import { requireWorkspaceAccess } from '../services/workspaceStore';
import { extractBrandSemanticProfile } from '../services/brandSemanticService';
import { getBrandDNA, saveBrandDNA } from '../services/brandStore';
import { BrandDNA, parseBrandAnalyzeRequest } from '../services/brandSchema';

type AnalyzeBody = {
  workspaceId?: string;
  structural?: unknown;
  captionSamples?: unknown;
  mediaTypes?: unknown;
  sampleSize?: unknown;
};

type BrandProfileQuery = {
  workspaceId?: string;
};

const BRAND_ANALYZE_LIMIT_PER_MINUTE = 6;
const brandAnalyzeWindow = new Map<string, number[]>();

function badRequest(reply: FastifyReply, message: string) {
  return reply.status(400).send({ error: message });
}

function assertAnalyzeRateLimit(workspaceId: string): void {
  const now = Date.now();
  const windowStart = now - 60_000;
  const previousHits = brandAnalyzeWindow.get(workspaceId) ?? [];
  const activeHits = previousHits.filter((hit) => hit >= windowStart);

  if (activeHits.length >= BRAND_ANALYZE_LIMIT_PER_MINUTE) {
    throw new Error('Rate limit exceeded: max 6 brand analyze requests per minute per workspace');
  }

  activeHits.push(now);
  brandAnalyzeWindow.set(workspaceId, activeHits);
}

export async function brandRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.post('/brand/analyze', async (request: FastifyRequest<{ Body: AnalyzeBody }>, reply) => {
    try {
      const user = await requireUser(request);
      const payload = parseBrandAnalyzeRequest(request.body);

      await requireWorkspaceAccess(user.uid, payload.workspaceId, 'editor');
      assertAnalyzeRateLimit(payload.workspaceId);

      const semantic = await extractBrandSemanticProfile({
        captionSamples: payload.captionSamples,
        mediaTypes: payload.mediaTypes,
      });

      const brandDNA: BrandDNA = {
        version: 2,
        structural: payload.structural,
        semantic,
        sampleSize: payload.sampleSize,
        createdByUid: user.uid,
        createdAt: new Date().toISOString(),
      };

      const saved = await saveBrandDNA({
        workspaceId: payload.workspaceId,
        uid: user.uid,
        brandDNA,
      });

      return reply.send({
        ok: true,
        workspaceId: saved.workspaceId,
        currentVersion: saved.currentVersion,
        brandDNA,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to analyze brand profile';
      const status = /Rate limit/i.test(message)
        ? 429
        : /workspace|Authorization|token|membership|role|owner/i.test(message)
          ? 403
          : /required|invalid|must be|length/i.test(message)
            ? 400
            : 500;
      return reply.status(status).send({ error: message });
    }
  });

  fastify.get('/brand/profile', async (request: FastifyRequest<{ Querystring: BrandProfileQuery }>, reply) => {
    try {
      const user = await requireUser(request);
      const workspaceId = typeof request.query.workspaceId === 'string' ? request.query.workspaceId.trim() : '';
      if (!workspaceId) return badRequest(reply, 'workspaceId is required');

      await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');
      const profile = await getBrandDNA(workspaceId, user.uid);
      if (!profile) {
        return reply.status(404).send({ error: 'Brand profile not found' });
      }

      return reply.send({ ok: true, profile });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load brand profile';
      const status = /workspace|Authorization|token|membership|role|owner/i.test(message) ? 403 : 500;
      return reply.status(status).send({ error: message });
    }
  });
}