import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { forbidden, getAuth, logActivity, unauthorized, type AuthContext } from "@/lib/auth";
import { fileRenameNameKey, fileRenameScopeKey, validateFileRenameName } from "@/lib/file-rename";
import { hasFileVaultAccess, lockedVaultResponse } from "@/lib/vault-access";

const MAX_BATCH_RENAME_FILES = 100;

type FileState = {
  id: string;
  userId: string;
  name: string;
  folderId: string | null;
  vaultId: string | null;
  updatedAt: Date;
  deletedAt: Date | null;
  size?: number;
  sha256?: string;
  storagePath?: string;
};

type RenameInput = {
  id: string;
  name: string;
  expectedName: string;
  expectedUpdatedAt: Date;
  expectedFolderId: string | null;
  expectedVaultId: string | null;
};

type UndoInput = {
  id: string;
  originalName: string;
  expectedName: string;
  expectedUpdatedAt: Date;
  expectedFolderId: string | null;
  expectedVaultId: string | null;
};

class BatchRenameError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseNullableId(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string" || value.length < 1 || value.length > 200) return undefined;
  return value;
}

function parseRenameInputs(value: unknown): RenameInput[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH_RENAME_FILES) return null;
  const entries: RenameInput[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length < 1 || item.id.length > 200) return null;
    if (seen.has(item.id) || typeof item.expectedName !== "string" || item.expectedName.length > 180) return null;
    const name = typeof item.name === "string" ? validateFileRenameName(item.name) : null;
    const expectedUpdatedAt = parseDate(item.expectedUpdatedAt);
    const expectedFolderId = parseNullableId(item.expectedFolderId);
    const expectedVaultId = parseNullableId(item.expectedVaultId);
    if (!name?.ok || !expectedUpdatedAt || expectedFolderId === undefined || expectedVaultId === undefined) return null;
    seen.add(item.id);
    entries.push({
      id: item.id,
      name: name.value,
      expectedName: item.expectedName,
      expectedUpdatedAt,
      expectedFolderId,
      expectedVaultId,
    });
  }
  return entries;
}

function parseUndoInputs(value: unknown): UndoInput[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH_RENAME_FILES) return null;
  const entries: UndoInput[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length < 1 || item.id.length > 200) return null;
    if (seen.has(item.id) || typeof item.expectedName !== "string" || item.expectedName.length > 180) return null;
    const originalName = typeof item.originalName === "string" ? validateFileRenameName(item.originalName) : null;
    const expectedName = validateFileRenameName(item.expectedName);
    const expectedUpdatedAt = parseDate(item.expectedUpdatedAt);
    const expectedFolderId = parseNullableId(item.expectedFolderId);
    const expectedVaultId = parseNullableId(item.expectedVaultId);
    if (!originalName?.ok || !expectedName.ok || !expectedUpdatedAt || expectedFolderId === undefined || expectedVaultId === undefined) return null;
    seen.add(item.id);
    entries.push({
      id: item.id,
      originalName: originalName.value,
      expectedName: expectedName.value,
      expectedUpdatedAt,
      expectedFolderId,
      expectedVaultId,
    });
  }
  return entries;
}

function scopeWhere(entries: Array<{ folderId: string | null; vaultId: string | null }>) {
  const scopes = new Map<string, { folderId?: string | null; vaultId?: string | null }>();
  for (const entry of entries) {
    const key = fileRenameScopeKey(entry);
    scopes.set(key, entry.folderId ? { folderId: entry.folderId } : { folderId: null, vaultId: entry.vaultId });
  }
  return [...scopes.values()];
}

function compareNamesAgainstCurrentFiles(
  currentFiles: FileState[],
  changedFiles: Array<{ id: string; name: string; folderId: string | null; vaultId: string | null }>,
) {
  const movingIds = new Set(changedFiles.map((file) => file.id));
  const occupied = new Set(
    currentFiles
      .filter((file) => !movingIds.has(file.id))
      .map((file) => `${fileRenameScopeKey(file)}\u0000${fileRenameNameKey(file.name)}`),
  );
  const targets = new Set<string>();
  for (const file of changedFiles) {
    const target = `${fileRenameScopeKey(file)}\u0000${fileRenameNameKey(file.name)}`;
    if (occupied.has(target) || targets.has(target)) return false;
    targets.add(target);
  }
  return true;
}

async function authorizeFiles(auth: AuthContext, files: FileState[]) {
  for (const file of files) {
    if (!await hasFileVaultAccess(auth, file)) return false;
  }
  return true;
}

async function renameBatch(auth: AuthContext, entries: RenameInput[]) {
  const userId = auth.user.id;
  const result = await db.$transaction(async (tx) => {
    const currentFiles = await tx.fileItem.findMany({
      where: { id: { in: entries.map((entry) => entry.id) }, userId, deletedAt: null },
      select: { id: true, userId: true, name: true, folderId: true, vaultId: true, updatedAt: true, deletedAt: true, size: true, sha256: true, storagePath: true },
    });
    if (currentFiles.length !== entries.length) throw new BatchRenameError(404, "Uno o más archivos ya no están disponibles.");
    if (!await authorizeFiles(auth, currentFiles)) throw new BatchRenameError(423, "Desbloquea las bóvedas de los archivos seleccionados para continuar.");

    const byId = new Map(currentFiles.map((file) => [file.id, file]));
    for (const entry of entries) {
      const current = byId.get(entry.id)!;
      if (
        current.name !== entry.expectedName ||
        current.updatedAt.getTime() !== entry.expectedUpdatedAt.getTime() ||
        current.folderId !== entry.expectedFolderId ||
        current.vaultId !== entry.expectedVaultId
      ) {
        throw new BatchRenameError(409, "Uno o más archivos cambiaron desde la previsualización. Actualiza la lista e inténtalo de nuevo.");
      }
    }

    const changes = entries.flatMap((entry) => {
      const current = byId.get(entry.id)!;
      return current.name === entry.name ? [] : [{ entry, current }];
    });
    if (!changes.length) throw new BatchRenameError(400, "No hay cambios de nombre para aplicar.");

    const allInScopes = await tx.fileItem.findMany({
      where: {
        userId,
        deletedAt: null,
        OR: scopeWhere(currentFiles),
      },
      select: { id: true, userId: true, name: true, folderId: true, vaultId: true, updatedAt: true, deletedAt: true },
    });
    if (!compareNamesAgainstCurrentFiles(
      allInScopes,
      changes.map(({ entry, current }) => ({ id: current.id, name: entry.name, folderId: current.folderId, vaultId: current.vaultId })),
    )) {
      throw new BatchRenameError(409, "Uno o más nombres ya existen en esa carpeta. Ningún archivo fue renombrado.");
    }

    for (const { entry, current } of changes) {
      const updated = await tx.fileItem.updateMany({
        where: {
          id: current.id,
          userId,
          deletedAt: null,
          name: entry.expectedName,
          updatedAt: entry.expectedUpdatedAt,
          folderId: entry.expectedFolderId,
          vaultId: entry.expectedVaultId,
        },
        data: { name: entry.name },
      });
      if (updated.count !== 1) throw new BatchRenameError(409, "Un archivo cambió durante el renombrado. No se aplicó el lote.");
    }

    const updatedFiles = await tx.fileItem.findMany({
      where: { id: { in: changes.map(({ current }) => current.id) }, userId, deletedAt: null },
      select: { id: true, name: true, folderId: true, vaultId: true, updatedAt: true },
    });
    if (updatedFiles.length !== changes.length) throw new BatchRenameError(409, "Un archivo cambió durante el renombrado. No se aplicó el lote.");
    const originalNames = new Map(changes.map(({ current }) => [current.id, current.name]));
    return {
      files: updatedFiles.map((file) => ({ id: file.id, name: file.name, folderId: file.folderId, vaultId: file.vaultId, updatedAt: file.updatedAt.toISOString() })),
      undo: updatedFiles.map((file) => ({
        id: file.id,
        originalName: originalNames.get(file.id)!,
        expectedName: file.name,
        expectedFolderId: file.folderId,
        expectedVaultId: file.vaultId,
        expectedUpdatedAt: file.updatedAt.toISOString(),
      })),
    };
  });

  await logActivity(userId, "file_rename_batch", `Renombraste ${result.files.length} archivo(s) en lote`, { fileCount: result.files.length }).catch(() => {});
  return result;
}

async function undoBatch(auth: AuthContext, entries: UndoInput[]) {
  const userId = auth.user.id;
  const result = await db.$transaction(async (tx) => {
    const currentFiles = await tx.fileItem.findMany({
      where: { id: { in: entries.map((entry) => entry.id) }, userId, deletedAt: null },
      select: { id: true, userId: true, name: true, folderId: true, vaultId: true, updatedAt: true, deletedAt: true, size: true, sha256: true, storagePath: true },
    });
    if (currentFiles.length !== entries.length) throw new BatchRenameError(409, "No se puede deshacer: uno o más archivos ya no están disponibles.");
    if (!await authorizeFiles(auth, currentFiles)) throw new BatchRenameError(423, "Desbloquea las bóvedas de los archivos seleccionados para continuar.");

    const byId = new Map(currentFiles.map((file) => [file.id, file]));
    for (const entry of entries) {
      const current = byId.get(entry.id)!;
      if (
        current.name !== entry.expectedName ||
        current.updatedAt.getTime() !== entry.expectedUpdatedAt.getTime() ||
        current.folderId !== entry.expectedFolderId ||
        current.vaultId !== entry.expectedVaultId
      ) {
        throw new BatchRenameError(409, "No se puede deshacer porque el estado de uno o más archivos cambió desde el renombrado.");
      }
    }

    const restoreTargets = entries.map((entry) => ({
      id: entry.id,
      name: entry.originalName,
      folderId: byId.get(entry.id)!.folderId,
      vaultId: byId.get(entry.id)!.vaultId,
    }));
    const allInScopes = await tx.fileItem.findMany({
      where: {
        userId,
        deletedAt: null,
        OR: scopeWhere(currentFiles),
      },
      select: { id: true, userId: true, name: true, folderId: true, vaultId: true, updatedAt: true, deletedAt: true },
    });
    if (!compareNamesAgainstCurrentFiles(allInScopes, restoreTargets)) {
      throw new BatchRenameError(409, "No se puede deshacer: uno o más nombres originales ya están ocupados.");
    }

    for (const entry of entries) {
      const current = byId.get(entry.id)!;
      const updated = await tx.fileItem.updateMany({
        where: {
          id: current.id,
          userId,
          deletedAt: null,
          name: entry.expectedName,
          updatedAt: entry.expectedUpdatedAt,
          folderId: entry.expectedFolderId,
          vaultId: entry.expectedVaultId,
        },
        data: { name: entry.originalName },
      });
      if (updated.count !== 1) throw new BatchRenameError(409, "No se puede deshacer: un archivo cambió durante la operación.");
    }
    return { count: entries.length };
  });

  await logActivity(userId, "file_rename_batch_undo", `Deshiciste el renombrado de ${result.count} archivo(s)`, { fileCount: result.count }).catch(() => {});
  return result;
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden renombrar archivos.");

  const body: unknown = await req.json().catch(() => null);
  if (!isRecord(body)) return Response.json({ error: "Petición inválida." }, { status: 400 });

  try {
    if (body.action === "undo") {
      const entries = parseUndoInputs(body.files);
      if (!entries) return Response.json({ error: "La solicitud para deshacer no es válida." }, { status: 400 });
      const result = await undoBatch(auth, entries);
      return Response.json({ ok: true, undone: result.count }, { headers: { "Cache-Control": "private, no-store" } });
    }

    if (body.action !== "rename") return Response.json({ error: "Acción no válida." }, { status: 400 });
    const entries = parseRenameInputs(body.files);
    if (!entries) return Response.json({ error: "Revisa los nombres y la selección. Se permiten hasta 100 archivos por lote." }, { status: 400 });
    const result = await renameBatch(auth, entries);
    return Response.json({ renamed: result.files.length, files: result.files, undo: { files: result.undo } }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof BatchRenameError) {
      const response = error.status === 423 ? lockedVaultResponse() : Response.json({ error: error.message }, { status: error.status });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    return Response.json({ error: "No se pudo aplicar el lote. No se confirmaron cambios parciales." }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
