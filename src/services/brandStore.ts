import { getFirestore } from './firebaseAdmin';
import { requireWorkspaceAccess } from './workspaceStore';
import { BrandDNA, BrandProfileDocument } from './brandSchema';

function normalizeWorkspaceId(rawWorkspaceId: string): string {
  const workspaceId = rawWorkspaceId.trim();
  if (!workspaceId) {
    throw new Error('workspaceId is required');
  }
  return workspaceId;
}

export async function saveBrandDNA(params: {
  workspaceId: string;
  uid: string;
  brandDNA: BrandDNA;
}): Promise<BrandProfileDocument> {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);

  // Defense in depth: writes always validate membership/ownership boundaries.
  await requireWorkspaceAccess(params.uid, workspaceId, 'editor');

  const db = getFirestore();
  const docRef = db.collection('brand_profiles').doc(workspaceId);
  const docSnap = await docRef.get();

  const existing = (docSnap.exists ? (docSnap.data() as Partial<BrandProfileDocument>) : null) ?? null;
  const previousVersions = Array.isArray(existing?.versions) ? existing.versions : [];
  const versions: BrandDNA[] = [...previousVersions, params.brandDNA];

  const profileDoc: BrandProfileDocument = {
    workspaceId,
    currentVersion: versions.length,
    versions,
    updatedAt: new Date().toISOString(),
  };

  await docRef.set(profileDoc, { merge: false });
  return profileDoc;
}

export async function getBrandDNA(workspaceIdRaw: string, uid: string): Promise<BrandProfileDocument | null> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  await requireWorkspaceAccess(uid, workspaceId, 'viewer');

  const db = getFirestore();
  const snap = await db.collection('brand_profiles').doc(workspaceId).get();
  if (!snap.exists) return null;
  return snap.data() as BrandProfileDocument;
}