import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { forbidden, getAuth, unauthorized } from "@/lib/auth";
import { resolveUploadPath } from "@/lib/file-storage";
import { fileVaultScopeWhere, folderVaultScopeWhere, getVaultScope } from "@/lib/vault-access";

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const MAX_DUPLICATE_GROUPS = 100;
const MAX_CANDIDATE_FILES = 400;
const MAX_HASH_BYTES = 1024 * 1024 * 1024;
const MAX_FOLDER_DEPTH = 32;

function activeOwnedFilesWhere(userId: string, scope: Awaited<ReturnType<typeof getVaultScope>>, now: Date) {
  return {
    userId,
    deletedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    AND: [fileVaultScopeWhere(scope)],
  };
}

type FileSnapshot = {
  digest: string;
  byteLength: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  dev: number;
};

class HashBudgetExceeded extends Error {}

async function hashStableFile(filePath: string, budget: { remaining: number }): Promise<FileSnapshot | null> {
  const before = await stat(filePath);
  if (!before.isFile()) return null;

  const hash = createHash("sha256");
  let byteLength = 0;
  for await (const chunk of createReadStream(filePath)) {
    const bytes = chunk as Buffer;
    if (bytes.byteLength > budget.remaining) throw new HashBudgetExceeded();
    budget.remaining -= bytes.byteLength;
    hash.update(bytes);
    byteLength += bytes.byteLength;
  }

  const after = await stat(filePath);
  if (
    !after.isFile() ||
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ctimeMs !== after.ctimeMs ||
    before.ino !== after.ino ||
    before.dev !== after.dev ||
    byteLength !== after.size
  ) return null;

  return {
    digest: hash.digest("hex"),
    byteLength,
    size: after.size,
    mtimeMs: after.mtimeMs,
    ctimeMs: after.ctimeMs,
    ino: after.ino,
    dev: after.dev,
  };
}

async function snapshotStillCurrent(filePath: string, snapshot: FileSnapshot): Promise<boolean> {
  try {
    const current = await stat(filePath);
    return current.isFile() &&
      current.size === snapshot.size &&
      current.mtimeMs === snapshot.mtimeMs &&
      current.ctimeMs === snapshot.ctimeMs &&
      current.ino === snapshot.ino &&
      current.dev === snapshot.dev;
  } catch {
    return false;
  }
}

type FolderRow = { id: string; name: string; parentId: string | null; vaultId: string | null };

function folderLocation(folderId: string | null, folders: Map<string, FolderRow>) {
  if (!folderId) return { path: "Raíz", vaultId: null as string | null };
  const segments: string[] = [];
  const seen = new Set<string>();
  let currentId: string | null = folderId;
  let vaultId: string | null = null;

  for (let depth = 0; currentId && depth < MAX_FOLDER_DEPTH; depth++) {
    if (seen.has(currentId)) break;
    seen.add(currentId);
    const folder: FolderRow | undefined = folders.get(currentId);
    if (!folder) break;
    segments.push(folder.name);
    vaultId ??= folder.vaultId;
    currentId = folder.parentId;
  }

  return { path: segments.reverse().join(" / ") || "Carpeta", vaultId };
}

/* Busca posibles duplicados propios y verifica los bytes actuales antes de devolver metadatos. */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Solo la persona propietaria puede revisar duplicados");

  const initialScope = await getVaultScope(auth.user.id, auth.session.id);
  const candidateWhere = {
    ...activeOwnedFilesWhere(auth.user.id, initialScope, new Date()),
    sha256: { not: "" },
  };
  const referenceGroups = await db.fileItem.groupBy({
    by: ["sha256"],
    where: candidateWhere,
    having: { sha256: { _count: { gt: 1 } } },
    _count: { _all: true },
    _sum: { size: true },
    orderBy: { sha256: "asc" },
    take: MAX_DUPLICATE_GROUPS + 1,
  });

  let scanLimited = referenceGroups.length > MAX_DUPLICATE_GROUPS;
  const selectedGroups: typeof referenceGroups = [];
  let selectedFileCount = 0;
  let selectedStoredBytes = 0;

  for (const group of referenceGroups.slice(0, MAX_DUPLICATE_GROUPS)) {
    if (!SHA256_PATTERN.test(group.sha256)) {
      scanLimited = true;
      continue;
    }
    const groupFileCount = group._count._all;
    const groupStoredBytes = Math.max(0, group._sum.size ?? 0);
    if (
      selectedFileCount + groupFileCount > MAX_CANDIDATE_FILES ||
      selectedStoredBytes + groupStoredBytes > MAX_HASH_BYTES
    ) {
      scanLimited = true;
      continue;
    }
    selectedGroups.push(group);
    selectedFileCount += groupFileCount;
    selectedStoredBytes += groupStoredBytes;
  }

  const selectedDigests = selectedGroups.map((group) => group.sha256);
  if (selectedDigests.length === 0) {
    return Response.json({ groups: [], scannedCandidateFiles: 0, scanLimited }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  const candidateFiles = await db.fileItem.findMany({
    where: {
      ...activeOwnedFilesWhere(auth.user.id, initialScope, new Date()),
      sha256: { in: selectedDigests },
    },
    select: {
      id: true,
      name: true,
      mimeType: true,
      category: true,
      size: true,
      storagePath: true,
      sha256: true,
      folderId: true,
      vaultId: true,
    },
    orderBy: [{ sha256: "asc" }, { name: "asc" }, { id: "asc" }],
    take: MAX_CANDIDATE_FILES + 1,
  });
  if (candidateFiles.length > MAX_CANDIDATE_FILES) scanLimited = true;

  const expectedCounts = new Map(selectedGroups.map((group) => [group.sha256, group._count._all]));
  const filesByDigest = new Map<string, typeof candidateFiles>();
  for (const file of candidateFiles.slice(0, MAX_CANDIDATE_FILES)) {
    const digest = file.sha256.toLowerCase();
    const current = filesByDigest.get(digest) ?? [];
    current.push(file);
    filesByDigest.set(digest, current);
  }

  const verifiedByDigest = new Map<string, Array<{
    id: string;
    reference: string;
    storagePath: string;
    snapshot: FileSnapshot;
  }>>();
  let scannedCandidateFiles = 0;
  const byteBudget = { remaining: MAX_HASH_BYTES };

  candidateGroupLoop: for (const group of selectedGroups) {
    const digest = group.sha256.toLowerCase();
    const files = filesByDigest.get(digest) ?? [];
    if (files.length !== expectedCounts.get(group.sha256)) {
      scanLimited = true;
      continue;
    }

    const verified: Array<{ id: string; reference: string; storagePath: string; snapshot: FileSnapshot }> = [];
    let budgetExceeded = false;
    for (const file of files) {
      scannedCandidateFiles++;
      const filePath = resolveUploadPath(file.storagePath);
      if (!filePath) continue;
      try {
        const snapshot = await hashStableFile(filePath, byteBudget);
        if (!snapshot || snapshot.digest !== digest) continue;
        verified.push({ id: file.id, reference: digest, storagePath: file.storagePath, snapshot });
      } catch (error) {
        if (error instanceof HashBudgetExceeded) {
          scanLimited = true;
          budgetExceeded = true;
          break;
        }
        // Un archivo ausente o ilegible no puede demostrar que sigue siendo un duplicado.
      }
    }
    if (budgetExceeded) break candidateGroupLoop;
    if (verified.length >= 2) verifiedByDigest.set(digest, verified);
  }

  const verifiedIds = [...verifiedByDigest.values()].flat().map((file) => file.id);
  if (verifiedIds.length === 0) {
    return Response.json({ groups: [], scannedCandidateFiles, scanLimited }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  // Vuelve a comprobar el acceso y el estado de los registros al terminar el escaneo.
  const finalScope = await getVaultScope(auth.user.id, auth.session.id);
  const freshRows = await db.fileItem.findMany({
    where: {
      ...activeOwnedFilesWhere(auth.user.id, finalScope, new Date()),
      id: { in: verifiedIds },
      sha256: { in: selectedDigests },
    },
    select: {
      id: true,
      name: true,
      mimeType: true,
      category: true,
      size: true,
      storagePath: true,
      sha256: true,
      folderId: true,
      vaultId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  const freshById = new Map(freshRows.map((file) => [file.id, file]));
  const stillVerifiedByDigest = new Map<string, typeof freshRows>();

  for (const [digest, verifiedFiles] of verifiedByDigest) {
    for (const verified of verifiedFiles) {
      const fresh = freshById.get(verified.id);
      if (
        !fresh ||
        fresh.sha256.toLowerCase() !== verified.reference ||
        fresh.storagePath !== verified.storagePath
      ) continue;
      const filePath = resolveUploadPath(fresh.storagePath);
      if (!filePath || !await snapshotStillCurrent(filePath, verified.snapshot)) continue;
      const current = stillVerifiedByDigest.get(digest) ?? [];
      current.push(fresh);
      stillVerifiedByDigest.set(digest, current);
    }
  }

  const visibleFolders = await db.folder.findMany({
    where: {
      userId: auth.user.id,
      deletedAt: null,
      AND: [folderVaultScopeWhere(finalScope)],
    },
    select: { id: true, name: true, parentId: true, vaultId: true },
  });
  const folderMap = new Map<string, FolderRow>(visibleFolders.map((folder) => [folder.id, folder]));
  const locations = new Map<string, ReturnType<typeof folderLocation>>();
  const usedVaultIds = new Set<string>();

  for (const files of stillVerifiedByDigest.values()) {
    for (const file of files) {
      const location = folderLocation(file.folderId, folderMap);
      locations.set(file.id, location);
      const vaultId = file.vaultId ?? location.vaultId;
      if (vaultId) usedVaultIds.add(vaultId);
    }
  }

  const vaults = usedVaultIds.size
    ? await db.vault.findMany({
        where: { userId: auth.user.id, id: { in: [...usedVaultIds] } },
        select: { id: true, name: true },
      })
    : [];
  const vaultNames = new Map(vaults.map((vault) => [vault.id, vault.name]));

  const groups = [...stillVerifiedByDigest.entries()]
    .flatMap(([digest, files]) => {
      if (files.length < 2) return [];
      const dtoFiles = files.map((file) => {
        const location = locations.get(file.id) ?? { path: "Raíz", vaultId: null };
        const vaultName = vaultNames.get(file.vaultId ?? location.vaultId ?? "") ?? null;
        const snapshot = verifiedByDigest.get(digest)?.find((item) => item.id === file.id)?.snapshot;
        return {
          id: file.id,
          name: file.name,
          size: snapshot?.byteLength ?? file.size,
          mimeType: file.mimeType,
          category: file.category,
          folderId: file.folderId,
          folderPath: location.path,
          location: vaultName ? `Bóveda ${vaultName} · ${location.path}` : `Mi espacio · ${location.path}`,
          createdAt: file.createdAt.toISOString(),
          updatedAt: file.updatedAt.toISOString(),
        };
      }).sort((a, b) => a.name.localeCompare(b.name, "es"));
      return [{ files: dtoFiles }];
    })
    .sort((a, b) => a.files[0].name.localeCompare(b.files[0].name, "es"))
    .map((group, index) => ({ id: `duplicate-group-${index + 1}`, files: group.files }));

  return Response.json({ groups, scannedCandidateFiles, scanLimited }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
