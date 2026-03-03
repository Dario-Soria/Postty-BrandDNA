import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireUser } from '../services/auth';
import {
  applyOverride,
  createJob,
  ensureBrandSchema,
  getJobById,
  getProfileById,
  type BrandSourceType,
} from '../services/brandProfileStore';
import { requireWorkspaceAccess } from '../services/workspaceStore';
import { kickBrandJobProcessor } from '../modules/brandIntelligence/brandJobProcessor';

type CreateJobBody = {
  workspaceId?: string;
  sourceType?: BrandSourceType;
  sourceValue?: string;
};

type ProfileOverrideBody = {
  workspaceId?: string;
  override?: Record<string, unknown>;
};

function badRequest(reply: FastifyReply, message: string) {
  return reply.status(400).send({ error: message });
}

function getWorkspaceId(
  request: FastifyRequest<{ Body?: { workspaceId?: string }; Querystring?: { workspaceId?: string } }>
): string | null {
  const fromBody = request.body?.workspaceId;
  const fromQuery = request.query?.workspaceId;
  const workspaceId = typeof fromBody === 'string' ? fromBody : typeof fromQuery === 'string' ? fromQuery : '';
  return workspaceId.trim() || null;
}

export default async function brandIntelligenceRoutes(fastify: FastifyInstance): Promise<void> {
  await ensureBrandSchema();

  fastify.post('/brand/intelligence/jobs', async (request: FastifyRequest<{ Body: CreateJobBody }>, reply) => {
    try {
      const user = await requireUser(request);
      const workspaceId = getWorkspaceId(request);
      if (!workspaceId) return badRequest(reply, 'workspaceId is required');
      await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');

      const sourceType = request.body?.sourceType;
      const sourceValue = request.body?.sourceValue?.trim();
      if (sourceType !== 'website' && sourceType !== 'instagram') {
        return badRequest(reply, 'sourceType must be website or instagram');
      }
      if (!sourceValue) {
        return badRequest(reply, 'sourceValue is required');
      }

      const job = await createJob({
        workspaceId,
        createdByUid: user.uid,
        sourceType,
        sourceValue,
        inputJson: {
          requestedAt: new Date().toISOString(),
        },
      });

      kickBrandJobProcessor();

      return reply.status(202).send({
        jobId: job.id,
        status: job.status,
        workspaceId: job.workspace_id,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create job';
      const status = /Rate limit|workspace|Authorization|token|membership/i.test(message) ? 403 : 500;
      return reply.status(status).send({ error: message });
    }
  });

  fastify.get(
    '/brand/intelligence/jobs/:jobId',
    async (request: FastifyRequest<{ Params: { jobId: string }; Querystring: { workspaceId?: string } }>, reply) => {
      try {
        const user = await requireUser(request);
        const workspaceId = getWorkspaceId(request);
        if (!workspaceId) return badRequest(reply, 'workspaceId is required');
        await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');

        const job = await getJobById({
          workspaceId,
          jobId: request.params.jobId,
        });
        if (!job) {
          return reply.status(404).send({ error: 'Job not found' });
        }
        return reply.send(job);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to load job';
        const status = /workspace|Authorization|token|membership/i.test(message) ? 403 : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );

  fastify.get(
    '/brand/intelligence/profiles/:profileId',
    async (
      request: FastifyRequest<{ Params: { profileId: string }; Querystring: { workspaceId?: string } }>,
      reply
    ) => {
      try {
        const user = await requireUser(request);
        const workspaceId = getWorkspaceId(request);
        if (!workspaceId) return badRequest(reply, 'workspaceId is required');
        await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');

        const profile = await getProfileById({
          workspaceId,
          profileId: request.params.profileId,
        });
        if (!profile) {
          return reply.status(404).send({ error: 'Profile not found' });
        }
        const profileJson =
          profile.profile_json && typeof profile.profile_json === 'object'
            ? (profile.profile_json as Record<string, unknown>)
            : {};
        const meta =
          profileJson.meta && typeof profileJson.meta === 'object'
            ? (profileJson.meta as Record<string, unknown>)
            : {};
        const normalizedMeta = {
          finalUrl: typeof meta.finalUrl === 'string' ? meta.finalUrl : '',
          elapsedMs: typeof meta.elapsedMs === 'number' ? meta.elapsedMs : 0,
          fetchMode: meta.fetchMode === 'http_fallback' ? 'http_fallback' : 'playwright',
          errors: Array.isArray(meta.errors) ? meta.errors : [],
        };
        return reply.send({
          ...profile,
          profile_json: {
            ...profileJson,
            meta: normalizedMeta,
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to load profile';
        const status = /workspace|Authorization|token|membership/i.test(message) ? 403 : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );

  fastify.patch(
    '/brand/intelligence/profiles/:profileId/override',
    async (
      request: FastifyRequest<{ Params: { profileId: string }; Body: ProfileOverrideBody }>,
      reply
    ) => {
      try {
        const user = await requireUser(request);
        const workspaceId = getWorkspaceId(request);
        if (!workspaceId) return badRequest(reply, 'workspaceId is required');
        await requireWorkspaceAccess(user.uid, workspaceId, 'editor');

        const overrideJson = request.body?.override;
        if (!overrideJson || typeof overrideJson !== 'object' || Array.isArray(overrideJson)) {
          return badRequest(reply, 'override must be an object');
        }

        const profile = await applyOverride({
          workspaceId,
          profileId: request.params.profileId,
          createdByUid: user.uid,
          overrideJson,
        });

        return reply.send({
          profileId: profile.id,
          workspaceId: profile.workspace_id,
          status: profile.status,
          updatedAt: profile.updated_at,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to apply override';
        const status = /workspace|Authorization|token|membership|role/i.test(message) ? 403 : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );

  fastify.get('/brand/intelligence/health', async () => ({
    module: 'brand-intelligence',
    status: 'ok',
    timestamp: new Date().toISOString(),
  }));
}
