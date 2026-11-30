import { db } from "@/lib/db";
import type { AuthContext } from "@/lib/auth";

export const VAULT_ACCESS_MINUTES = 15;

export type VaultScope = {
  visibleVaultIds: string[];
  lockedVaultIds: string[];
  visibleFolderIds: string[];
  lockedFolderIds: string[];
};

type FolderLink = { id: string; parentId: string | null; vaultId: string | null };

export async function getVaultScope(userId: string, sessionId: string): Promise<VaultScope> {
  const vaults = await db.vault.findMany({ where: { userId }, select: { id: true, pinHash: true } });
  const protectedIds = vaults.filter((vault) => Boolean(vault.pinHash)).map((vault) => vault.id);
  const grants = protectedIds.length
    ? await db.vaultAccessGrant.findMany({
        where: { sessionId, vaultId: { in: protectedIds }, expiresAt: { gt: new Date() } },
        select: { vaultId: true },
      })
    : [];
  const granted = new Set(grants.map((grant) => grant.vaultId));
  const visibleVaultIds = vaults.filter((vault) => !vault.pinHash || granted.has(vault.id)).map((vault) => vault.id);
  const visibleVaultSet = new Set(visibleVaultIds);
  const lockedVaultIds = protectedIds.filter((id) => !granted.has(id));
  const folderRows = await db.folder.findMany({ where: { userId }, select: { id: true, parentId: true, vaultId: true } });
  const byId = new Map<string, FolderLink>(folderRows.map((folder) => [folder.id, folder]));
  const vaultChainCache = new Map<string, string[]>();

  const resolveVaultChain = (folderId: string): string[] => {
    if (vaultChainCache.has(folderId)) return vaultChainCache.get(folderId) ?? [];
    const path: FolderLink[] = [];
    const seen = new Set<string>();
    let currentId: string | null = folderId;
    let chain: string[] = [];
    while (currentId) {
      if (vaultChainCache.has(currentId)) {
        chain = vaultChainCache.get(currentId) ?? [];
        break;
      }
      if (seen.has(currentId)) break;
      seen.add(currentId);
      const current = byId.get(currentId);
      if (!current) break;
      path.push(current);
      currentId = current.parentId;
    }
    for (const folder of path.reverse()) {
      if (folder.vaultId && !chain.includes(folder.vaultId)) chain = [folder.vaultId, ...chain];
      vaultChainCache.set(folder.id, chain);
    }
    return vaultChainCache.get(folderId) ?? [];
  };

  const visibleFolderIds: string[] = [];
  const lockedFolderIds: string[] = [];
  for (const folder of folderRows) {
    const inheritedVaultIds = resolveVaultChain(folder.id);
    if (!inheritedVaultIds.length) continue;
    if (inheritedVaultIds.some((vaultId) => !visibleVaultSet.has(vaultId))) lockedFolderIds.push(folder.id);
    else visibleFolderIds.push(folder.id);
  }

  return { visibleVaultIds, lockedVaultIds, visibleFolderIds, lockedFolderIds };
}

/** Resuelve el identificador más cercano de bóveda; usado al heredarla al crear elementos. */
export async function getEffectiveFolderVaultId(userId: string, folderId: string | null | undefined): Promise<string | null> {
  if (!folderId) return null;
  let currentId: string | null = folderId;
  const seen = new Set<string>();
  while (currentId) {
    if (seen.has(currentId)) return null;
    seen.add(currentId);
    const folder = await db.folder.findFirst({ where: { id: currentId, userId }, select: { parentId: true, vaultId: true } });
    if (!folder) return null;
    if (folder.vaultId) return folder.vaultId;
    currentId = folder.parentId;
  }
  return null;
}

/** Devuelve todas las bóvedas declaradas a lo largo de la cadena, no solo la más cercana. */
export async function getFolderVaultIds(userId: string, folderId: string | null | undefined): Promise<string[]> {
  if (!folderId) return [];
  let currentId: string | null = folderId;
  const seen = new Set<string>();
  const vaultIds = new Set<string>();
  while (currentId) {
    if (seen.has(currentId)) break;
    seen.add(currentId);
    const folder = await db.folder.findFirst({ where: { id: currentId, userId }, select: { parentId: true, vaultId: true } });
    if (!folder) break;
    if (folder.vaultId) vaultIds.add(folder.vaultId);
    currentId = folder.parentId;
  }
  return [...vaultIds];
}

export async function hasVaultAccess(auth: AuthContext, vaultId: string | null | undefined): Promise<boolean> {
  if (!vaultId) return true;
  if (auth.session.kind !== "AUTH") return false;
  const vault = await db.vault.findFirst({ where: { id: vaultId, userId: auth.user.id }, select: { id: true, pinHash: true } });
  if (!vault) return false;
  if (!vault.pinHash) return true;
  const grant = await db.vaultAccessGrant.findFirst({
    where: { vaultId, sessionId: auth.session.id, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return Boolean(grant);
}

export async function hasFolderVaultAccess(auth: AuthContext, folderId: string | null | undefined): Promise<boolean> {
  const vaultIds = await getFolderVaultIds(auth.user.id, folderId);
  for (const vaultId of vaultIds) if (!await hasVaultAccess(auth, vaultId)) return false;
  return true;
}

export async function hasFileVaultAccess(auth: AuthContext, file: { vaultId: string | null; folderId: string | null }): Promise<boolean> {
  if (file.vaultId && !await hasVaultAccess(auth, file.vaultId)) return false;
  return hasFolderVaultAccess(auth, file.folderId);
}

export async function grantVaultAccess(vaultId: string, sessionId: string): Promise<Date> {
  const expiresAt = new Date(Date.now() + VAULT_ACCESS_MINUTES * 60_000);
  await db.vaultAccessGrant.upsert({
    where: { vaultId_sessionId: { vaultId, sessionId } },
    create: { vaultId, sessionId, expiresAt },
    update: { expiresAt },
  });
  return expiresAt;
}

export async function revokeVaultGrants(vaultId: string): Promise<void> {
  await db.vaultAccessGrant.deleteMany({ where: { vaultId } });
}

export function vaultScopeWhere(scope: VaultScope): Record<string, unknown> {
  const alternatives: Record<string, unknown>[] = [{ vaultId: null }];
  if (scope.visibleVaultIds.length) alternatives.push({ vaultId: { in: scope.visibleVaultIds } });
  return { OR: alternatives };
}

export function folderVaultScopeWhere(scope: VaultScope): Record<string, unknown> {
  const alternatives: Record<string, unknown>[] = [{ vaultId: null }];
  if (scope.visibleVaultIds.length) alternatives.push({ vaultId: { in: scope.visibleVaultIds } });
  return scope.lockedFolderIds.length ? { AND: [{ OR: alternatives }, { id: { notIn: scope.lockedFolderIds } }] } : { OR: alternatives };
}

/** File access also accounts for folders assigned to a vault and descendants that inherited it. */
export function fileVaultScopeWhere(scope: VaultScope): Record<string, unknown> {
  const alternatives: Record<string, unknown>[] = [
    { vaultId: null, folderId: null },
    { vaultId: null, folderId: { notIn: scope.lockedFolderIds }, folder: { is: { vaultId: null } } },
  ];
  if (scope.visibleVaultIds.length) {
    alternatives.push({ vaultId: { in: scope.visibleVaultIds } });
    alternatives.push({ vaultId: null, folder: { is: { vaultId: { in: scope.visibleVaultIds } } } });
  }
  if (scope.visibleFolderIds.length) alternatives.push({ vaultId: null, folderId: { in: scope.visibleFolderIds } });
  return scope.lockedFolderIds.length
    ? { AND: [{ OR: alternatives }, { OR: [{ folderId: null }, { folderId: { notIn: scope.lockedFolderIds } }] }] }
    : { OR: alternatives };
}

export function lockedVaultResponse() {
  return Response.json(
    { error: "vault_locked", message: "Desbloquea la bóveda con su PIN para continuar." },
    { status: 423, headers: { "Cache-Control": "private, no-store" } },
  );
}
