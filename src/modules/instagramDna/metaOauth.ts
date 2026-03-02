import crypto from 'crypto';
import { consumeInstagramOauthState, createInstagramOauthState } from '../../services/instagramDnaStore';

type OAuthStatePayload = {
  workspaceId: string;
  uid: string;
  redirectUrl: string;
  connectMode?: InstagramConnectMode;
  iat: number;
  exp: number;
  nonce: string;
};

type MetaTokenResponse = {
  access_token: string;
  token_type?: string;
  expires_in?: number;
};

type InstagramLoginTokenResponse = {
  access_token: string;
  user_id?: number | string;
  permissions?: string;
};

type InstagramIdentityResponse = {
  id?: string;
  user_id?: number | string;
  username?: string;
  account_type?: string;
};

type MetaAccountsResponse = {
  data?: Array<{
    id?: string;
    instagram_business_account?: {
      id?: string;
      username?: string;
    };
  }>;
};

export type MetaInstagramIdentity = {
  igUserId: string;
  igUsername: string | null;
  metaUserId: string;
  accessToken: string;
  tokenExpiresAt: string | null;
  scopes: string[];
};

const GRAPH_API_BASE = 'https://graph.facebook.com';
const IG_API_BASE = 'https://api.instagram.com';
const IG_GRAPH_API_BASE = 'https://graph.instagram.com';
const DEFAULT_GRAPH_VERSION = 'v22.0';
const STATE_TTL_SECONDS = 10 * 60;
const INSTAGRAM_LOGIN_SCOPES = ['instagram_business_basic'];
const LEGACY_PAGE_SCOPES = ['instagram_basic', 'pages_show_list'];

export type InstagramConnectMode = 'instagram_login' | 'legacy_page';

function getGraphVersion(): string {
  return (process.env.POSTTY_META_GRAPH_VERSION || process.env.META_GRAPH_VERSION || DEFAULT_GRAPH_VERSION).trim();
}

function getFacebookAppId(): string {
  const appId = (process.env.POSTTY_FACEBOOK_APP_ID || process.env.META_APP_ID || '').trim();
  if (!appId) throw new Error('Missing POSTTY_FACEBOOK_APP_ID');
  return appId;
}

function getFacebookAppSecret(): string {
  const appSecret = (process.env.POSTTY_FACEBOOK_APP_SECRET || process.env.META_APP_SECRET || '').trim();
  if (!appSecret) throw new Error('Missing POSTTY_FACEBOOK_APP_SECRET');
  return appSecret;
}

function getInstagramConnectMode(): InstagramConnectMode {
  // Default to legacy_page because most existing Meta app setups in this repo
  // are Facebook-platform apps; instagram_login can be explicitly enabled via env.
  const raw = (process.env.IG_CONNECT_MODE || process.env.POSTTY_IG_CONNECT_MODE || 'legacy_page')
    .trim()
    .toLowerCase();
  if (raw === 'legacy_page' || raw === 'facebook_page' || raw === 'legacy') {
    return 'legacy_page';
  }
  return 'instagram_login';
}

function getStateSecret(): string {
  const secret = (
    process.env.POSTTY_INSTAGRAM_OAUTH_STATE_SECRET ||
    process.env.POSTTY_IG_OAUTH_STATE_SECRET ||
    ''
  ).trim();
  if (!secret) throw new Error('Missing POSTTY_INSTAGRAM_OAUTH_STATE_SECRET');
  return secret;
}

function urlEncodeBase64(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function urlDecodeBase64(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

function signStatePayload(payloadJson: string): string {
  return crypto.createHmac('sha256', getStateSecret()).update(payloadJson).digest('base64url');
}

function assertRedirectCompatibility(connectMode: InstagramConnectMode, redirectUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(redirectUrl);
  } catch {
    throw new Error('redirectUrl is not a valid absolute URL');
  }

  if (connectMode !== 'legacy_page') return;

  const hostname = parsed.hostname.toLowerCase();
  const isLoopback =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]';

  if (parsed.protocol === 'https:' || isLoopback) return;

  throw new Error(
    'legacy_page mode requires HTTPS redirectUrl for non-localhost hosts (Meta blocks http private-LAN callbacks)'
  );
}

export async function buildMetaAuthUrl(params: {
  workspaceId: string;
  uid: string;
  redirectUrl: string;
}): Promise<{ authUrl: string; state: string; connectMode: InstagramConnectMode; scopes: string[] }> {
  const connectMode = getInstagramConnectMode();
  assertRedirectCompatibility(connectMode, params.redirectUrl);
  const nowSec = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(32).toString('base64url');
  const payload: OAuthStatePayload = {
    workspaceId: params.workspaceId,
    uid: params.uid,
    redirectUrl: params.redirectUrl,
    connectMode,
    iat: nowSec,
    exp: nowSec + STATE_TTL_SECONDS,
    nonce,
  };

  const payloadJson = JSON.stringify(payload);
  const payloadPart = urlEncodeBase64(payloadJson);
  const signaturePart = signStatePayload(payloadJson);
  const state = `${payloadPart}.${signaturePart}`;
  await createInstagramOauthState({
    nonce: payload.nonce,
    workspaceId: payload.workspaceId,
    uid: payload.uid,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  });

  if (connectMode === 'instagram_login') {
    const query = new URLSearchParams({
      client_id: getFacebookAppId(),
      redirect_uri: params.redirectUrl,
      state,
      response_type: 'code',
      scope: INSTAGRAM_LOGIN_SCOPES.join(','),
    });
    const authUrl = `https://www.instagram.com/oauth/authorize?${query.toString()}`;
    return { authUrl, state, connectMode, scopes: INSTAGRAM_LOGIN_SCOPES };
  }

  const query = new URLSearchParams({
    client_id: getFacebookAppId(),
    redirect_uri: params.redirectUrl,
    state,
    response_type: 'code',
    scope: LEGACY_PAGE_SCOPES.join(','),
  });
  const authUrl = `https://www.facebook.com/${getGraphVersion()}/dialog/oauth?${query.toString()}`;
  return { authUrl, state, connectMode, scopes: LEGACY_PAGE_SCOPES };
}

export async function parseAndValidateState(state: string): Promise<OAuthStatePayload> {
  const parts = state.split('.');
  if (parts.length !== 2) {
    throw new Error('Invalid OAuth state');
  }

  const [payloadPart, signaturePart] = parts;
  if (!payloadPart || !signaturePart) {
    throw new Error('Invalid OAuth state');
  }

  const payloadJson = urlDecodeBase64(payloadPart);
  const expectedSignature = signStatePayload(payloadJson);
  const expectedBytes = Buffer.from(expectedSignature, 'utf8');
  const actualBytes = Buffer.from(signaturePart, 'utf8');
  if (expectedBytes.length !== actualBytes.length || !crypto.timingSafeEqual(expectedBytes, actualBytes)) {
    throw new Error('Invalid OAuth state signature');
  }

  const payload = JSON.parse(payloadJson) as OAuthStatePayload;
  if (!payload.workspaceId || !payload.uid || !payload.redirectUrl || !payload.exp || !payload.iat) {
    throw new Error('Invalid OAuth state payload');
  }
  // Enforce 32 random bytes (base64url-encoded) minimum entropy for replay nonce.
  if (!payload.nonce || payload.nonce.length < 43) {
    throw new Error('Invalid OAuth state nonce');
  }
  if (payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error('OAuth state expired');
  }
  const consumed = await consumeInstagramOauthState({
    nonce: payload.nonce,
    workspaceId: payload.workspaceId,
    uid: payload.uid,
  });
  if (!consumed) {
    throw new Error('OAuth state replay detected');
  }
  return payload;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: 'GET' });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as any) : {};
  if (!res.ok || parsed?.error) {
    const msg = parsed?.error?.message || `Meta API request failed (${res.status})`;
    throw new Error(msg);
  }
  return parsed as T;
}

async function exchangeCodeForUserToken(params: {
  code: string;
  redirectUrl: string;
}): Promise<MetaTokenResponse> {
  const qs = new URLSearchParams({
    client_id: getFacebookAppId(),
    client_secret: getFacebookAppSecret(),
    redirect_uri: params.redirectUrl,
    code: params.code,
  });

  return await fetchJson<MetaTokenResponse>(`${GRAPH_API_BASE}/${getGraphVersion()}/oauth/access_token?${qs}`);
}

async function exchangeInstagramLoginCodeForToken(params: {
  code: string;
  redirectUrl: string;
}): Promise<InstagramLoginTokenResponse> {
  const body = new URLSearchParams({
    client_id: getFacebookAppId(),
    client_secret: getFacebookAppSecret(),
    grant_type: 'authorization_code',
    redirect_uri: params.redirectUrl,
    code: params.code,
  });

  const res = await fetch(`${IG_API_BASE}/oauth/access_token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as any) : {};
  if (!res.ok || parsed?.error) {
    const msg = parsed?.error?.message || `Instagram token exchange failed (${res.status})`;
    throw new Error(msg);
  }
  return parsed as InstagramLoginTokenResponse;
}

async function exchangeForLongLivedToken(shortLivedToken: string): Promise<MetaTokenResponse> {
  const qs = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: getFacebookAppId(),
    client_secret: getFacebookAppSecret(),
    fb_exchange_token: shortLivedToken,
  });
  return await fetchJson<MetaTokenResponse>(`${GRAPH_API_BASE}/${getGraphVersion()}/oauth/access_token?${qs}`);
}

async function exchangeInstagramForLongLivedToken(shortLivedToken: string): Promise<MetaTokenResponse> {
  const qs = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: getFacebookAppSecret(),
    access_token: shortLivedToken,
  });
  return await fetchJson<MetaTokenResponse>(`${IG_GRAPH_API_BASE}/access_token?${qs.toString()}`);
}

async function resolveInstagramProfessionalIdentity(accessToken: string): Promise<{
  igUserId: string;
  igUsername: string | null;
  metaUserId: string;
}> {
  const qs = new URLSearchParams({
    fields: 'id,instagram_business_account{id,username}',
    access_token: accessToken,
  });
  const accounts = await fetchJson<MetaAccountsResponse>(
    `${GRAPH_API_BASE}/${getGraphVersion()}/me/accounts?${qs.toString()}`
  );

  const withIg = (accounts.data || []).find((entry) => entry.instagram_business_account?.id);
  if (!withIg?.instagram_business_account?.id || !withIg.id) {
    throw new Error('No professional Instagram account found for this Meta user');
  }

  return {
    igUserId: withIg.instagram_business_account.id,
    igUsername: withIg.instagram_business_account.username || null,
    metaUserId: withIg.id,
  };
}

async function resolveInstagramLoginIdentity(accessToken: string): Promise<{
  igUserId: string;
  igUsername: string | null;
  metaUserId: string;
}> {
  const qs = new URLSearchParams({
    fields: 'id,user_id,username,account_type',
    access_token: accessToken,
  });
  const identity = await fetchJson<InstagramIdentityResponse>(`${IG_GRAPH_API_BASE}/me?${qs.toString()}`);
  const igUserId = String(identity.user_id || identity.id || '').trim();
  if (!igUserId) {
    throw new Error('Instagram Login did not return a user identifier');
  }
  const accountType = String(identity.account_type || '').trim().toUpperCase();
  if (accountType !== 'BUSINESS' && accountType !== 'CREATOR') {
    throw new Error('Only Instagram professional accounts are supported');
  }
  return {
    igUserId,
    igUsername: identity.username ? String(identity.username) : null,
    // Keep field for backward compatibility with existing schema until migration lands.
    metaUserId: igUserId,
  };
}

export function encryptTokenAtRest(rawToken: string): string {
  const keyBytes = getTokenEncryptionKey();

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes, iv);
  const encrypted = Buffer.concat([cipher.update(rawToken, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Versioned envelope: v1.<iv>.<tag>.<ciphertext>
  return `v1.${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptTokenAtRest(envelope: string): string {
  const keyBytes = getTokenEncryptionKey();
  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted token envelope');
  }
  const iv = Buffer.from(parts[1], 'base64url');
  const authTag = Buffer.from(parts[2], 'base64url');
  const ciphertext = Buffer.from(parts[3], 'base64url');

  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

function getTokenEncryptionKey(): Buffer {
  const keyRaw = (process.env.POSTTY_INSTAGRAM_TOKEN_ENCRYPTION_KEY || '').trim();
  if (!keyRaw) {
    throw new Error('Missing POSTTY_INSTAGRAM_TOKEN_ENCRYPTION_KEY');
  }

  const keyBytes = Buffer.from(keyRaw, 'base64');
  if (keyBytes.length !== 32) {
    throw new Error('POSTTY_INSTAGRAM_TOKEN_ENCRYPTION_KEY must be base64-encoded 32-byte key');
  }
  return keyBytes;
}

export async function completeMetaOauthAndResolveIdentity(params: {
  code: string;
  redirectUrl: string;
  connectMode?: InstagramConnectMode;
}): Promise<MetaInstagramIdentity> {
  const connectMode = params.connectMode || getInstagramConnectMode();
  if (connectMode === 'instagram_login') {
    const shortLived = await exchangeInstagramLoginCodeForToken({
      code: params.code,
      redirectUrl: params.redirectUrl,
    });
    const shortToken = String(shortLived.access_token || '').trim();
    if (!shortToken) {
      throw new Error('Instagram token exchange returned no access token');
    }
    const longLived = await exchangeInstagramForLongLivedToken(shortToken);
    const accessToken = longLived.access_token || shortToken;
    if (!accessToken) {
      throw new Error('Instagram long-lived token exchange returned no access token');
    }
    const identity = await resolveInstagramLoginIdentity(accessToken);
    const expiresIn = Number(longLived.expires_in || 0);
    const tokenExpiresAt =
      Number.isFinite(expiresIn) && expiresIn > 0
        ? new Date(Date.now() + expiresIn * 1000).toISOString()
        : null;
    return {
      ...identity,
      accessToken,
      tokenExpiresAt,
      scopes: INSTAGRAM_LOGIN_SCOPES,
    };
  }

  const shortLived = await exchangeCodeForUserToken({
    code: params.code,
    redirectUrl: params.redirectUrl,
  });

  const longLived = await exchangeForLongLivedToken(shortLived.access_token);
  const accessToken = longLived.access_token || shortLived.access_token;
  if (!accessToken) {
    throw new Error('Meta token exchange returned no access token');
  }

  const identity = await resolveInstagramProfessionalIdentity(accessToken);
  const expiresIn = Number(longLived.expires_in || shortLived.expires_in || 0);
  const tokenExpiresAt =
    Number.isFinite(expiresIn) && expiresIn > 0
      ? new Date(Date.now() + expiresIn * 1000).toISOString()
      : null;

  return {
    ...identity,
    accessToken,
    tokenExpiresAt,
    scopes: LEGACY_PAGE_SCOPES,
  };
}
