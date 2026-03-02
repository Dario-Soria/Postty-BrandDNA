import type { FastifyRequest } from 'fastify';
import { getFirebaseAdmin } from './firebaseAdmin';

export type AuthedUser = {
  uid: string;
  email?: string;
  name?: string;
};

export async function requireUser(request: FastifyRequest): Promise<AuthedUser> {
  const authHeader = request.headers.authorization;
  const raw =
    typeof authHeader === 'string'
      ? authHeader
      : Array.isArray(authHeader)
        ? authHeader[0]
        : '';

  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new Error('Missing Authorization Bearer token');
  }

  const token = match[1]?.trim();
  if (!token) {
    throw new Error('Missing Authorization Bearer token');
  }

  const decoded = await getFirebaseAdmin().auth().verifyIdToken(token);
  return {
    uid: decoded.uid,
    email: decoded.email,
    name: decoded.name,
  };
}
