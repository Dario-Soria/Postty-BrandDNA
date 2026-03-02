import { getFirestore } from './firebaseAdmin';

export const WORKSPACE_ID_PATTERN = /^[a-zA-Z0-9_-]{3,128}$/;

export const WORKSPACE_ROLE_ORDER = ['viewer', 'member', 'editor', 'admin', 'owner'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLE_ORDER)[number];

export type VerifiedWorkspaceMembership = {
  workspaceId: string;
  uid: string;
  role: WorkspaceRole;
};

type WorkspaceProvisionUser = {
  uid: string;
  email?: string;
  name?: string;
};

type VerifyMembershipParams = {
  uid: string;
  workspaceId: string;
  minimumRole?: WorkspaceRole;
};

const roleRank = new Map<WorkspaceRole, number>(
  WORKSPACE_ROLE_ORDER.map((role, index) => [role, index + 1] as const)
);

function normalizeWorkspaceId(rawWorkspaceId: string): string {
  const workspaceId = rawWorkspaceId.trim();
  if (!WORKSPACE_ID_PATTERN.test(workspaceId)) {
    throw new Error('Invalid workspaceId');
  }
  return workspaceId;
}

function normalizeUid(rawUid: string): string {
  const uid = rawUid.trim();
  if (!uid) throw new Error('Invalid uid');
  return uid;
}

function normalizeWorkspaceSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'workspace';
}

function buildSmokeWorkspaceId(uid: string): string {
  const base = normalizeWorkspaceSlug(uid).slice(0, 110) || 'user';
  const workspaceId = `ws_smoke_${base}`;
  return normalizeWorkspaceId(workspaceId);
}

function isFirestorePreconditionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  return /FAILED_PRECONDITION|requires an index|query requires an index/i.test(message);
}

function parseRole(raw: unknown): WorkspaceRole | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  return (WORKSPACE_ROLE_ORDER as readonly string[]).includes(normalized)
    ? (normalized as WorkspaceRole)
    : null;
}

function roleFromMembershipData(data: Record<string, unknown>): WorkspaceRole | null {
  const explicitRole =
    parseRole(data.role) ??
    parseRole(data.memberRole) ??
    parseRole(data.workspaceRole) ??
    parseRole(data.accessRole);
  if (explicitRole) return explicitRole;
  // Some legacy membership docs omit role; treat explicit membership as viewer.
  return Object.keys(data).length > 0 ? 'viewer' : null;
}

function extractWorkspaceIdFromDocRef(ref: { parent?: { parent?: { id?: string } | null } | null }): string | null {
  const rawWorkspaceId = ref.parent?.parent?.id;
  if (typeof rawWorkspaceId !== 'string' || !rawWorkspaceId.trim()) return null;
  try {
    return normalizeWorkspaceId(rawWorkspaceId);
  } catch {
    return null;
  }
}

function assertRoleAtLeast(actualRole: WorkspaceRole, minimumRole: WorkspaceRole): void {
  const actualRank = roleRank.get(actualRole) ?? 0;
  const minimumRank = roleRank.get(minimumRole) ?? 0;
  if (actualRank < minimumRank) {
    throw new Error('Insufficient workspace role');
  }
}

function ownerRoleFromWorkspaceDoc(workspaceData: Record<string, unknown>, uid: string): WorkspaceRole | null {
  const ownerUidCandidates = [
    workspaceData.ownerUid,
    workspaceData.owner_uid,
    workspaceData.createdByUid,
    workspaceData.created_by_uid,
  ];

  for (const candidate of ownerUidCandidates) {
    if (typeof candidate === 'string' && candidate.trim() === uid) {
      return 'owner';
    }
  }

  return null;
}

async function lookupMembershipRole(params: { workspaceId: string; uid: string }): Promise<WorkspaceRole | null> {
  const db = getFirestore();
  const workspaceRef = db.collection('workspaces').doc(params.workspaceId);
  const membershipUserFields = ['uid', 'userId', 'memberUid', 'user_id', 'member_uid'];
  const workspaceFields = ['workspaceId', 'workspace_id', 'workspaceID'];

  // Supports common workspace membership schemas while denying by default.
  const directDocCandidates = [
    workspaceRef.collection('members').doc(params.uid),
    workspaceRef.collection('workspace_members').doc(params.uid),
    workspaceRef.collection('memberships').doc(params.uid),
    db.collection('workspace_memberships').doc(`${params.workspaceId}_${params.uid}`),
    db.collection('workspace_memberships').doc(`${params.uid}_${params.workspaceId}`),
    db.collection('workspace_members').doc(`${params.workspaceId}_${params.uid}`),
    db.collection('workspace_members').doc(`${params.uid}_${params.workspaceId}`),
    db.collection('workspaceMembers').doc(`${params.workspaceId}_${params.uid}`),
    db.collection('workspaceMembers').doc(`${params.uid}_${params.workspaceId}`),
  ];

  for (const candidateRef of directDocCandidates) {
    const snap = await candidateRef.get();
    if (!snap.exists) continue;

    const data = (snap.data() || {}) as Record<string, unknown>;
    const role = roleFromMembershipData(data);
    if (role) return role;
  }

  const nestedMembershipCollections = ['members', 'workspace_members', 'memberships'];
  for (const collectionName of nestedMembershipCollections) {
    for (const userField of membershipUserFields) {
      const snap = await workspaceRef.collection(collectionName).where(userField, '==', params.uid).limit(3).get();
      if (snap.empty) continue;
      for (const doc of snap.docs) {
        const role = roleFromMembershipData((doc.data() || {}) as Record<string, unknown>);
        if (role) return role;
      }
    }
  }

  const globalMembershipCollections = ['workspace_memberships', 'workspace_members', 'workspaceMembers'];
  for (const collectionName of globalMembershipCollections) {
    for (const userField of membershipUserFields) {
      const snap = await db.collection(collectionName).where(userField, '==', params.uid).limit(20).get();
      if (snap.empty) continue;
      for (const doc of snap.docs) {
        const data = (doc.data() || {}) as Record<string, unknown>;
        const fromDoc = extractWorkspaceIdFromMembershipDoc(String(doc.id), data);
        const fromParent = extractWorkspaceIdFromDocRef(doc.ref);
        const matchedWorkspaceId =
          workspaceFields
            .map((field) => data[field])
            .find((candidate) => typeof candidate === 'string' && candidate.trim() === params.workspaceId) ||
          (fromDoc === params.workspaceId ? fromDoc : null) ||
          (fromParent === params.workspaceId ? fromParent : null);
        if (!matchedWorkspaceId) continue;
        const role = roleFromMembershipData(data);
        if (role) return role;
      }
    }
  }

  return null;
}

export async function verifyMembership(
  params: VerifyMembershipParams
): Promise<VerifiedWorkspaceMembership> {
  const uid = normalizeUid(params.uid);
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const minimumRole = params.minimumRole ?? 'viewer';

  const db = getFirestore();
  const workspaceRef = db.collection('workspaces').doc(workspaceId);
  const workspaceSnap = await workspaceRef.get();

  if (!workspaceSnap.exists) {
    throw new Error('Workspace not found');
  }

  const workspaceData = (workspaceSnap.data() || {}) as Record<string, unknown>;
  const ownerRole = ownerRoleFromWorkspaceDoc(workspaceData, uid);

  const role = ownerRole ?? (await lookupMembershipRole({ workspaceId, uid }));
  if (!role) {
    throw new Error('Workspace membership not found');
  }

  assertRoleAtLeast(role, minimumRole);

  return {
    workspaceId,
    uid,
    role,
  };
}

export async function requireWorkspaceAccess(
  uid: string,
  workspaceId: string,
  minimumRole: WorkspaceRole = 'viewer'
): Promise<VerifiedWorkspaceMembership> {
  return await verifyMembership({ uid, workspaceId, minimumRole });
}

function extractWorkspaceIdFromMembershipDoc(
  docId: string,
  data: Record<string, unknown>
): string | null {
  const candidates = [data.workspaceId, data.workspace_id, data.workspaceID];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return normalizeWorkspaceId(candidate);
    }
  }

  // Common pattern: "<workspaceId>_<uid>".
  const splitIdx = docId.indexOf('_');
  if (splitIdx > 0) {
    const workspaceId = docId.slice(0, splitIdx).trim();
    if (workspaceId) return normalizeWorkspaceId(workspaceId);
  }
  return null;
}

export async function resolveDefaultWorkspaceIdForUser(uidRaw: string): Promise<string> {
  const uid = normalizeUid(uidRaw);
  const db = getFirestore();
  const membershipUserFields = ['uid', 'userId', 'memberUid', 'user_id', 'member_uid'];

  const ownerQueries = [
    db.collection('workspaces').where('ownerUid', '==', uid).limit(1),
    db.collection('workspaces').where('owner_uid', '==', uid).limit(1),
    db.collection('workspaces').where('createdByUid', '==', uid).limit(1),
    db.collection('workspaces').where('created_by_uid', '==', uid).limit(1),
  ];

  for (const query of ownerQueries) {
    let snap;
    try {
      snap = await query.get();
    } catch (error) {
      if (isFirestorePreconditionError(error)) continue;
      throw error;
    }
    if (snap.empty) continue;
    const workspaceId = snap.docs[0]?.id;
    if (typeof workspaceId === 'string' && workspaceId.trim()) {
      return normalizeWorkspaceId(workspaceId);
    }
  }

  const membershipQueries = [
    db.collection('workspace_memberships').where('uid', '==', uid).limit(1),
    db.collection('workspace_memberships').where('userId', '==', uid).limit(1),
    db.collection('workspace_memberships').where('memberUid', '==', uid).limit(1),
    db.collection('workspace_members').where('uid', '==', uid).limit(1),
    db.collection('workspace_members').where('userId', '==', uid).limit(1),
    db.collection('workspace_members').where('memberUid', '==', uid).limit(1),
    db.collection('workspaceMembers').where('uid', '==', uid).limit(1),
    db.collection('workspaceMembers').where('userId', '==', uid).limit(1),
    db.collection('workspaceMembers').where('memberUid', '==', uid).limit(1),
    db.collection('workspaceMembers').where('user_id', '==', uid).limit(1),
    db.collection('workspaceMembers').where('member_uid', '==', uid).limit(1),
  ];

  for (const query of membershipQueries) {
    let snap;
    try {
      snap = await query.get();
    } catch (error) {
      if (isFirestorePreconditionError(error)) continue;
      throw error;
    }
    if (snap.empty) continue;
    const doc = snap.docs[0];
    if (!doc) continue;
    const workspaceId = extractWorkspaceIdFromMembershipDoc(
      String(doc.id),
      (doc.data() || {}) as Record<string, unknown>
    );
    if (workspaceId) return workspaceId;
  }

  const nestedMembershipCollections = ['members', 'workspace_members', 'memberships'];
  for (const collectionName of nestedMembershipCollections) {
    for (const userField of membershipUserFields) {
      let snap;
      try {
        snap = await db.collectionGroup(collectionName).where(userField, '==', uid).limit(20).get();
      } catch (error) {
        if (isFirestorePreconditionError(error)) continue;
        throw error;
      }
      if (snap.empty) continue;
      for (const doc of snap.docs) {
        const data = (doc.data() || {}) as Record<string, unknown>;
        const workspaceId =
          extractWorkspaceIdFromMembershipDoc(String(doc.id), data) ?? extractWorkspaceIdFromDocRef(doc.ref);
        if (workspaceId) return workspaceId;
      }
    }
  }

  const workspaces = await db.collection('workspaces').limit(100).get();
  for (const workspaceDoc of workspaces.docs) {
    const workspaceId = normalizeWorkspaceId(workspaceDoc.id);
    try {
      await verifyMembership({ uid, workspaceId, minimumRole: 'viewer' });
      return workspaceId;
    } catch {
      // Continue searching until a valid membership is found.
    }
  }

  throw new Error('Workspace membership not found');
}

export async function ensureDefaultWorkspaceForUser(
  user: WorkspaceProvisionUser
): Promise<{ workspaceId: string; created: boolean }> {
  const uid = normalizeUid(user.uid);

  try {
    const workspaceId = await resolveDefaultWorkspaceIdForUser(uid);
    return { workspaceId, created: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (!/Workspace membership not found/i.test(message)) {
      throw error;
    }
  }

  const db = getFirestore();
  const workspaceId = buildSmokeWorkspaceId(uid);
  const workspaceRef = db.collection('workspaces').doc(workspaceId);
  const now = new Date().toISOString();
  const displayName =
    (typeof user.name === 'string' && user.name.trim()) ||
    (typeof user.email === 'string' && user.email.trim()) ||
    uid;
  const workspaceName = `Smoke Workspace - ${displayName}`;

  await workspaceRef.set(
    {
      id: workspaceId,
      name: workspaceName,
      ownerUid: uid,
      createdByUid: uid,
      source: 'instagram_dna_smoke',
      createdAt: now,
      updatedAt: now,
    },
    { merge: true }
  );

  await workspaceRef
    .collection('members')
    .doc(uid)
    .set(
      {
        uid,
        role: 'owner',
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );

  await db
    .collection('workspace_memberships')
    .doc(`${workspaceId}_${uid}`)
    .set(
      {
        workspaceId,
        uid,
        role: 'owner',
        createdAt: now,
        updatedAt: now,
      },
      { merge: true }
    );

  return { workspaceId, created: true };
}
