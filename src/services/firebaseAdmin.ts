let adminSingleton: any | null = null;

function normalizePrivateKey(raw: string): string {
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
}

function looksLikeRealPem(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.startsWith('-----BEGIN PRIVATE KEY-----') &&
    trimmed.includes('-----END PRIVATE KEY-----') &&
    !trimmed.includes('...')
  );
}

function hasExplicitFirebaseEnv(params: {
  projectId?: string;
  clientEmail?: string;
  privateKeyRaw?: string;
}): boolean {
  return !!params.projectId || !!params.clientEmail || !!params.privateKeyRaw;
}

export function getFirebaseAdmin(): any {
  if (adminSingleton) return adminSingleton;

  // Lazy import keeps local boot resilient while dependencies/config are incomplete.
  const admin = require('firebase-admin');

  if (!admin.apps || admin.apps.length === 0) {
    const projectId = process.env.FIREBASE_PROJECT_ID;
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKeyRaw = process.env.FIREBASE_PRIVATE_KEY;
    const hasExplicit = hasExplicitFirebaseEnv({ projectId, clientEmail, privateKeyRaw });

    if (hasExplicit) {
      if (!projectId || !clientEmail || !privateKeyRaw) {
        throw new Error(
          'Incomplete Firebase Admin credentials: set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY'
        );
      }
      if (!looksLikeRealPem(privateKeyRaw)) {
        throw new Error(
          'Invalid FIREBASE_PRIVATE_KEY: looks like placeholder/malformed key. Replace with a real service account private key'
        );
      }
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId,
          clientEmail,
          privateKey: normalizePrivateKey(privateKeyRaw),
        }),
      });
    } else if (projectId) {
      admin.initializeApp({ projectId });
    } else {
      admin.initializeApp();
    }
  }

  adminSingleton = admin;
  return adminSingleton;
}

export function getFirestore(): any {
  return getFirebaseAdmin().firestore();
}
