import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireUser } from '../services/auth';
import {
  ensureDefaultWorkspaceForUser,
  requireWorkspaceAccess,
  resolveDefaultWorkspaceIdForUser,
} from '../services/workspaceStore';
import {
  createInstagramDnaJob,
  ensureInstagramDnaSchema,
  getConnectionByWorkspaceAndIgUser,
  getInstagramDnaJobById,
  getLatestInstagramConnection,
  getLatestInstagramDnaProfile,
  upsertInstagramConnection,
} from '../services/instagramDnaStore';
import {
  buildMetaAuthUrl,
  completeMetaOauthAndResolveIdentity,
  encryptTokenAtRest,
  parseAndValidateState,
} from '../modules/instagramDna/metaOauth';
import { kickInstagramDnaJobProcessor } from '../modules/instagramDna/instagramDnaJobProcessor';

type ConnectStartBody = {
  workspaceId?: string;
  redirectUrl?: string;
};

type ConnectCallbackQuery = {
  code?: string;
  state?: string;
};

type SyncBody = {
  workspaceId?: string;
  igUserId?: string;
  sampleSize?: number;
  debug?: boolean;
};

type JobQuery = {
  workspaceId?: string;
};

type ProfileQuery = {
  workspaceId?: string;
  igUserId?: string;
};

function badRequest(reply: FastifyReply, message: string) {
  return reply.status(400).send({ error: message });
}

function normalizeWorkspaceId(
  request: FastifyRequest<{ Body?: { workspaceId?: string }; Querystring?: { workspaceId?: string } }>
): string | null {
  const rawBody = request.body?.workspaceId;
  const rawQuery = request.query?.workspaceId;
  const raw = typeof rawBody === 'string' ? rawBody : rawQuery;
  if (typeof raw !== 'string') return null;
  const workspaceId = raw.trim();
  return workspaceId || null;
}

async function resolveWorkspaceIdForUser(
  request: FastifyRequest<{ Body?: { workspaceId?: string }; Querystring?: { workspaceId?: string } }>,
  uid: string
): Promise<string> {
  const explicitWorkspaceId = normalizeWorkspaceId(request);
  if (explicitWorkspaceId) return explicitWorkspaceId;
  return await resolveDefaultWorkspaceIdForUser(uid);
}

function normalizeRedirectUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const isLocalhost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]';
    const isPrivateIpv4 =
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname);
    const allowHttpForLocalDev = url.protocol === 'http:' && (isLocalhost || isPrivateIpv4);
    if (url.protocol !== 'https:' && !allowHttpForLocalDev) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export default async function instagramDnaRoutes(fastify: FastifyInstance): Promise<void> {
  await ensureInstagramDnaSchema();

  fastify.get(
    '/instagram/dna/workspace/default',
    async (request: FastifyRequest<{ Querystring: { autoProvision?: string } }>, reply) => {
      const autoProvisionRequested =
        typeof request.query.autoProvision === 'string' &&
        ['1', 'true', 'yes', 'on'].includes(request.query.autoProvision.trim().toLowerCase());

      try {
        const user = await requireUser(request);
        const workspaceId = await resolveDefaultWorkspaceIdForUser(user.uid);
        // Explicit defense-in-depth membership gate.
        await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');
        return reply.send({ workspaceId, autoProvisioned: false });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to resolve default workspace';

        if (autoProvisionRequested && /Workspace membership not found/i.test(message)) {
          try {
            const user = await requireUser(request);
            const provisioned = await ensureDefaultWorkspaceForUser({
              uid: user.uid,
              email: user.email,
              name: user.name,
            });
            await requireWorkspaceAccess(user.uid, provisioned.workspaceId, 'viewer');
            return reply.send({
              workspaceId: provisioned.workspaceId,
              autoProvisioned: provisioned.created,
            });
          } catch (provisionError) {
            const provisionMessage =
              provisionError instanceof Error ? provisionError.message : 'Failed to auto-provision workspace';
            const status = /workspace|Authorization|token|membership|role|uid/i.test(provisionMessage) ? 403 : 500;
            return reply.status(status).send({ error: provisionMessage });
          }
        }

        const status = /workspace|Authorization|token|membership|role|uid/i.test(message) ? 403 : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );

  fastify.post(
    '/instagram/dna/connect/start',
    async (request: FastifyRequest<{ Body: ConnectStartBody }>, reply) => {
      try {
        const user = await requireUser(request);
        const workspaceId = await resolveWorkspaceIdForUser(request, user.uid);
        await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');

        const redirectUrl = normalizeRedirectUrl(request.body?.redirectUrl);
        if (!redirectUrl) {
          return badRequest(
            reply,
            'redirectUrl must be a valid URL (https), or local dev http URL (localhost/127.0.0.1/private LAN IP)'
          );
        }

        const { authUrl, state, connectMode, scopes } = await buildMetaAuthUrl({
          workspaceId,
          uid: user.uid,
          redirectUrl,
        });
        console.info(
          JSON.stringify({
            event: 'instagram_dna_oauth_start',
            workspaceId,
            uid: user.uid,
          })
        );

        return reply.send({ authUrl, state, connectMode, scopes });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to initialize OAuth';
        const status = /redirectUrl|valid absolute URL|HTTPS|private-LAN/i.test(message)
          ? 400
          : /workspace|Authorization|token|membership|role/i.test(message)
            ? 403
            : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );

  fastify.get(
    '/instagram/dna/connect/callback',
    async (request: FastifyRequest<{ Querystring: ConnectCallbackQuery }>, reply) => {
      try {
        const code = typeof request.query.code === 'string' ? request.query.code.trim() : '';
        const state = typeof request.query.state === 'string' ? request.query.state.trim() : '';
        if (!code || !state) {
          return badRequest(reply, 'code and state are required');
        }

        const parsedState = await parseAndValidateState(state);
        await requireWorkspaceAccess(parsedState.uid, parsedState.workspaceId, 'viewer');

        const resolved = await completeMetaOauthAndResolveIdentity({
          code,
          redirectUrl: parsedState.redirectUrl,
          connectMode: parsedState.connectMode,
        });

        const encryptedAccessToken = encryptTokenAtRest(resolved.accessToken);
        const connection = await upsertInstagramConnection({
          workspaceId: parsedState.workspaceId,
          createdByUid: parsedState.uid,
          igUserId: resolved.igUserId,
          igUsername: resolved.igUsername,
          metaUserId: resolved.metaUserId,
          encryptedAccessToken,
          expiresAt: resolved.tokenExpiresAt,
          scopes: resolved.scopes,
        });
        console.info(
          JSON.stringify({
            event: 'instagram_dna_oauth_success',
            workspaceId: parsedState.workspaceId,
            uid: parsedState.uid,
            igUserId: connection.ig_user_id,
          })
        );

        return reply.send({
          ok: true,
          workspaceId: connection.workspace_id,
          igUserId: connection.ig_user_id,
          igUsername: connection.ig_username,
          connectedAt: connection.updated_at,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to complete OAuth callback';
        const status = /workspace|Authorization|token|membership|role|state/i.test(message) ? 403 : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );

  fastify.post('/instagram/dna/sync', async (request: FastifyRequest<{ Body: SyncBody }>, reply) => {
    try {
      const user = await requireUser(request);
      const workspaceId = await resolveWorkspaceIdForUser(request, user.uid);
      await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');

      const sampleSize = request.body?.sampleSize;
      if (sampleSize !== undefined && sampleSize !== 18) {
        return badRequest(reply, 'sampleSize must be 18');
      }
      const debug = request.body?.debug === true;

      const rawIgUserId = typeof request.body?.igUserId === 'string' ? request.body.igUserId.trim() : '';
      const resolvedIgUserId =
        rawIgUserId || (await getLatestInstagramConnection(workspaceId))?.ig_user_id || '';
      if (!resolvedIgUserId) {
        return reply.status(404).send({ error: 'No Instagram connection found for this workspace' });
      }
      const connection = await getConnectionByWorkspaceAndIgUser(workspaceId, resolvedIgUserId);
      if (!connection) {
        return reply.status(404).send({ error: 'Instagram connection not found for workspace/account' });
      }

      const job = await createInstagramDnaJob({
        workspaceId,
        igUserId: resolvedIgUserId,
        createdByUid: user.uid,
        inputJson: {
          sampleSize: 18,
          debug,
          requestedAt: new Date().toISOString(),
        },
      });
      console.info(
        JSON.stringify({
          event: 'instagram_dna_sync_start',
          workspaceId,
          uid: user.uid,
          igUserId: resolvedIgUserId,
          jobId: job.id,
        })
      );

      kickInstagramDnaJobProcessor();

      return reply.status(202).send({
        jobId: job.id,
        workspaceId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to enqueue instagram dna sync';
      const status = /workspace|Authorization|token|membership|role|Rate limit/i.test(message) ? 403 : 500;
      return reply.status(status).send({ error: message });
    }
  });

  fastify.get(
    '/instagram/dna/jobs/:jobId',
    async (request: FastifyRequest<{ Params: { jobId: string }; Querystring: JobQuery }>, reply) => {
      try {
        const user = await requireUser(request);
        const workspaceId = await resolveWorkspaceIdForUser(request, user.uid);
        await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');

        const job = await getInstagramDnaJobById({
          workspaceId,
          jobId: request.params.jobId,
        });
        if (!job) {
          return reply.status(404).send({ error: 'Job not found' });
        }

        return reply.send({
          id: job.id,
          status: job.status,
          progress: job.progress_json,
          result: job.result_json,
          error: job.error_message,
          workspaceId: job.workspace_id,
          igUserId: job.ig_user_id,
          createdAt: job.created_at,
          startedAt: job.started_at,
          finishedAt: job.finished_at,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to load instagram dna job';
        const status = /workspace|Authorization|token|membership|role/i.test(message) ? 403 : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );

  fastify.get(
    '/instagram/dna/profile',
    async (request: FastifyRequest<{ Querystring: ProfileQuery }>, reply) => {
      try {
        const user = await requireUser(request);
        const workspaceId = await resolveWorkspaceIdForUser(request, user.uid);
        await requireWorkspaceAccess(user.uid, workspaceId, 'viewer');

        const igUserId =
          typeof request.query.igUserId === 'string' ? request.query.igUserId.trim() : '';
        if (!igUserId) return badRequest(reply, 'igUserId is required');

        const profile = await getLatestInstagramDnaProfile({
          workspaceId,
          igUserId,
        });
        if (!profile) {
          return reply.status(404).send({ error: 'Profile not found' });
        }

        return reply.send({
          id: profile.id,
          workspaceId: profile.workspace_id,
          igUserId: profile.ig_user_id,
          version: profile.version,
          sampleSize: profile.sample_size,
          dna: profile.dna_json,
          signals: profile.signals_json,
          createdAt: profile.created_at,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to load instagram dna profile';
        const status = /workspace|Authorization|token|membership|role/i.test(message) ? 403 : 500;
        return reply.status(status).send({ error: message });
      }
    }
  );
}
