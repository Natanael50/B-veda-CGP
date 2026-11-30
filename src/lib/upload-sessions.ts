import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, stat, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";
import type { Prisma, UploadSession } from "@prisma/client";
import { db } from "@/lib/db";
import type { AuthContext } from "@/lib/auth";
import { logActivity } from "@/lib/auth";
import { detectCategory } from "@/lib/aegis";
import { fileVaultScopeWhere, getEffectiveFolderVaultId, getVaultScope, hasFolderVaultAccess, hasVaultAccess, lockedVaultResponse } from "@/lib/vault-access";
import { getUploadStagingPath, getUploadStorageRoot, resolveUploadPath } from "@/lib/file-storage";
import {
  DISK_SAFETY_MARGIN_BYTES,
  UPLOAD_CLEANUP_BATCH_SIZE,
  UPLOAD_CHUNK_MAX_BYTES,
  UPLOAD_LEASE_TTL_MS,
  UPLOAD_SESSION_TTL_MS,
  type ResumableUploadInput,
  normalizeUploadMimeType,
} from "@/lib/upload-policy";
import { parseUploadFolderPath } from "@/lib/upload-path";

const MEBIBYTE = BigInt(1024) * BigInt(1024);
const ACTIVE_STATUSES = ["OPEN", "FINALIZING"];

export class UploadQuotaError extends Error {}
export class UploadDiskCapacityError extends Error {}
export class UploadDatabaseBusyError extends Error {}
export class UploadDestinationError extends Error {
  constructor(message: string, readonly status = 404) { super(message); }
}
export class UploadFolderPathError extends Error {}

export type UploadDestination = {
  folderId: string | null;
  vaultId: string | null;
};

type SessionSource = "RESUMABLE" | "LEGACY";

type SessionInput = {
  name: string;
  mimeType?: string;
  size: number;
  folderId: string | null;
  vaultId: string | null;
  folderPath?: string;
  sha256?: string;
  force?: boolean;
};

export async function validateUploadDestination(
  auth: AuthContext,
  requestedFolderId: string | null,
  requestedVaultId: string | null,
): Promise<{ destination: UploadDestination } | { response: Response }> {
  const userId = auth.user.id;
  const folder = requestedFolderId
    ? await db.folder.findFirst({ where: { id: requestedFolderId, userId, deletedAt: null }, select: { id: true } })
    : null;
  if (requestedFolderId && !folder) return { response: Response.json({ error: "La carpeta no existe o no te pertenece" }, { status: 404 }) };

  const folderVaultId = folder ? await getEffectiveFolderVaultId(userId, folder.id) : null;
  if (folderVaultId && requestedVaultId && folderVaultId !== requestedVaultId) {
    return { response: Response.json({ error: "La carpeta pertenece a otra bóveda" }, { status: 400 }) };
  }
  const vaultId = requestedVaultId || folderVaultId || null;
  if (vaultId && !await db.vault.findFirst({ where: { id: vaultId, userId }, select: { id: true } })) {
    return { response: Response.json({ error: "La bóveda no existe o no te pertenece" }, { status: 404 }) };
  }
  if (!await hasVaultAccess(auth, vaultId) || (folder && !await hasFolderVaultAccess(auth, folder.id))) {
    return { response: lockedVaultResponse() };
  }
  return { destination: { folderId: folder?.id ?? null, vaultId } };
}

async function createOrReuseUploadFolderPath(
  tx: Prisma.TransactionClient,
  userId: string,
  baseFolderId: string | null,
  vaultId: string | null,
  segments: string[],
  createdFolderIds?: string[],
): Promise<string> {
  let parentId = baseFolderId;
  if (parentId) {
    const base = await tx.folder.findFirst({ where: { id: parentId, userId, deletedAt: null }, select: { id: true, parentId: true, vaultId: true } });
    if (!base) throw new UploadDestinationError("La carpeta de destino ya no está disponible");

    let current = base;
    const seen = new Set<string>();
    let effectiveVaultId: string | null = null;
    while (current) {
      if (seen.has(current.id)) throw new UploadDestinationError("La ruta de carpetas no es válida");
      seen.add(current.id);
      if (current.vaultId) {
        effectiveVaultId = current.vaultId;
        break;
      }
      if (!current.parentId) break;
      const parent = await tx.folder.findFirst({ where: { id: current.parentId, userId, deletedAt: null }, select: { id: true, parentId: true, vaultId: true } });
      if (!parent) throw new UploadDestinationError("La carpeta superior ya no está disponible");
      current = parent;
    }
    if (effectiveVaultId && effectiveVaultId !== vaultId) throw new UploadDestinationError("La carpeta pertenece a otra bóveda", 400);
  }
  if (vaultId && !await tx.vault.findFirst({ where: { id: vaultId, userId }, select: { id: true } })) {
    throw new UploadDestinationError("La bóveda de destino ya no está disponible");
  }

  for (const name of segments) {
    const existing = await tx.folder.findFirst({
      where: { userId, parentId, vaultId, name, deletedAt: null },
      select: { id: true },
    });
    if (existing) {
      parentId = existing.id;
      continue;
    }
    const created = await tx.folder.create({ data: { userId, name, parentId, vaultId } });
    createdFolderIds?.push(created.id);
    parentId = created.id;
  }
  if (!parentId) throw new UploadDestinationError("No se pudo resolver la carpeta de carga");
  return parentId;
}

async function filesystemAvailableBytes(): Promise<bigint> {
  const root = getUploadStorageRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const fs = await statfs(root, { bigint: true });
  return fs.bavail * fs.bsize;
}

function asBigInt(value: number | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

export async function createUploadSession(
  userId: string,
  input: SessionInput,
  source: SessionSource = "RESUMABLE",
): Promise<UploadSession> {
  const folderSegments = input.folderPath === undefined ? null : parseUploadFolderPath(input.folderPath);
  if (input.folderPath !== undefined && !folderSegments) throw new UploadFolderPathError("La ruta de carpeta no es válida");
  const size = BigInt(input.size);
  const freeBytes = await filesystemAvailableBytes();
  const diskBudget = freeBytes > BigInt(DISK_SAFETY_MARGIN_BYTES)
    ? freeBytes - BigInt(DISK_SAFETY_MARGIN_BYTES)
    : BigInt(0);
  const now = new Date();
  try {
    return await db.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { storageLimitMb: true, storageReservedBytes: true } });
      if (!user) throw new UploadQuotaError("La cuenta ya no está disponible");

      const usedResult = await tx.fileItem.aggregate({ where: { userId, deletedAt: null }, _sum: { size: true } });
      const usedBytes = BigInt(usedResult._sum.size ?? 0);
      const quotaLimit = BigInt(user.storageLimitMb) * MEBIBYTE;
      const remainingQuota = quotaLimit - usedBytes - user.storageReservedBytes;
      if (size > remainingQuota) throw new UploadQuotaError("Espacio de almacenamiento insuficiente. Libera espacio o mejora tu plan.");

      const globalReservations = await tx.uploadSession.aggregate({
        where: { status: { in: ACTIVE_STATUSES } },
        _sum: { expectedSize: true, offset: true },
      });
      const globallyUnwritten = (globalReservations._sum.expectedSize ?? BigInt(0)) - (globalReservations._sum.offset ?? BigInt(0));
      if (size > diskBudget || globallyUnwritten + size > diskBudget) {
        throw new UploadDiskCapacityError("El almacenamiento disponible del servidor no admite esta carga en este momento.");
      }

      const folderId = folderSegments
        ? await createOrReuseUploadFolderPath(tx, userId, input.folderId, input.vaultId, folderSegments)
        : input.folderId;

      const accountReservation = await tx.user.updateMany({
        where: { id: userId, storageReservedBytes: { lte: remainingQuota - size } },
        data: { storageReservedBytes: { increment: size } },
      });
      if (!accountReservation.count) throw new UploadQuotaError("Espacio de almacenamiento insuficiente. Libera espacio o mejora tu plan.");

      return tx.uploadSession.create({
        data: {
          userId,
          folderId,
          vaultId: input.vaultId,
          name: input.name,
          mimeType: normalizeUploadMimeType(input.mimeType),
          expectedSize: size,
          expectedSha256: input.sha256?.toLowerCase() || "",
          allowDuplicate: input.force === true,
          source,
          expiresAt: new Date(now.getTime() + UPLOAD_SESSION_TTL_MS),
        },
      });
    }, { maxWait: 10_000, timeout: 30_000 });
  } catch (error) {
    if (error instanceof UploadQuotaError || error instanceof UploadDiskCapacityError) throw error;
    if (error instanceof UploadDestinationError || error instanceof UploadFolderPathError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked|transaction/i.test(message)) throw new UploadDatabaseBusyError(message);
    throw error;
  }
}

/** Reserva todos los archivos de una extracción antes de crear carpetas o escribir datos. */
export async function createUploadSessionsBatch(
  userId: string,
  inputs: SessionInput[],
  directoryPaths: string[] = [],
): Promise<{ sessions: UploadSession[]; createdFolderIds: string[] }> {
  if (!inputs.length || inputs.length > 200 || directoryPaths.length > 200) {
    throw new UploadFolderPathError("El lote de extracción no es válido");
  }
  const destination = inputs[0];
  if (inputs.some((input) => input.folderId !== destination.folderId || input.vaultId !== destination.vaultId)) {
    throw new UploadDestinationError("Todos los archivos del lote deben tener el mismo destino", 400);
  }
  const preparedInputs = inputs.map((input) => {
    if (!Number.isSafeInteger(input.size) || input.size < 0) throw new UploadQuotaError("El tamaño de una entrada ZIP no es válido");
    const folderSegments = input.folderPath === undefined ? null : parseUploadFolderPath(input.folderPath);
    if (input.folderPath !== undefined && !folderSegments) throw new UploadFolderPathError("La ruta de carpeta no es válida");
    return { input, folderSegments, size: BigInt(input.size) };
  });
  const preparedDirectories = directoryPaths.map((folderPath) => {
    const segments = parseUploadFolderPath(folderPath);
    if (!segments) throw new UploadFolderPathError("La ruta de carpeta no es válida");
    return segments;
  });
  const totalSize = preparedInputs.reduce((sum, item) => sum + item.size, BigInt(0));
  const freeBytes = await filesystemAvailableBytes();
  const diskBudget = freeBytes > BigInt(DISK_SAFETY_MARGIN_BYTES)
    ? freeBytes - BigInt(DISK_SAFETY_MARGIN_BYTES)
    : BigInt(0);
  const now = new Date();
  const createdFolderIds: string[] = [];

  try {
    const sessions = await db.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { storageLimitMb: true, storageReservedBytes: true } });
      if (!user) throw new UploadQuotaError("La cuenta ya no está disponible");

      if (destination.folderId) {
        const folder = await tx.folder.findFirst({ where: { id: destination.folderId, userId, deletedAt: null }, select: { id: true } });
        if (!folder) throw new UploadDestinationError("La carpeta de destino ya no está disponible");
      }
      if (destination.vaultId && !await tx.vault.findFirst({ where: { id: destination.vaultId, userId }, select: { id: true } })) {
        throw new UploadDestinationError("La bóveda de destino ya no está disponible");
      }

      const usedResult = await tx.fileItem.aggregate({ where: { userId, deletedAt: null }, _sum: { size: true } });
      const usedBytes = BigInt(usedResult._sum.size ?? 0);
      const quotaLimit = BigInt(user.storageLimitMb) * MEBIBYTE;
      const remainingQuota = quotaLimit - usedBytes - user.storageReservedBytes;
      if (totalSize > remainingQuota) throw new UploadQuotaError("Espacio de almacenamiento insuficiente. Libera espacio o mejora tu plan.");

      const globalReservations = await tx.uploadSession.aggregate({
        where: { status: { in: ACTIVE_STATUSES } },
        _sum: { expectedSize: true, offset: true },
      });
      const globallyUnwritten = (globalReservations._sum.expectedSize ?? BigInt(0)) - (globalReservations._sum.offset ?? BigInt(0));
      if (totalSize > diskBudget || globallyUnwritten + totalSize > diskBudget) {
        throw new UploadDiskCapacityError("El almacenamiento disponible del servidor no admite esta extracción en este momento.");
      }

      const accountReservation = await tx.user.updateMany({
        where: { id: userId, storageReservedBytes: { lte: remainingQuota - totalSize } },
        data: { storageReservedBytes: { increment: totalSize } },
      });
      if (!accountReservation.count) throw new UploadQuotaError("Espacio de almacenamiento insuficiente. Libera espacio o mejora tu plan.");

      for (const segments of preparedDirectories) {
        await createOrReuseUploadFolderPath(tx, userId, destination.folderId, destination.vaultId, segments, createdFolderIds);
      }

      const createdSessions: UploadSession[] = [];
      for (const { input, folderSegments, size } of preparedInputs) {
        const folderId = folderSegments
          ? await createOrReuseUploadFolderPath(tx, userId, input.folderId, input.vaultId, folderSegments, createdFolderIds)
          : input.folderId;
        createdSessions.push(await tx.uploadSession.create({
          data: {
            userId,
            folderId,
            vaultId: input.vaultId,
            name: input.name,
            mimeType: normalizeUploadMimeType(input.mimeType),
            expectedSize: size,
            expectedSha256: input.sha256?.toLowerCase() || "",
            allowDuplicate: input.force === true,
            source: "LEGACY",
            expiresAt: new Date(now.getTime() + UPLOAD_SESSION_TTL_MS),
          },
        }));
      }
      return createdSessions;
    }, { maxWait: 10_000, timeout: 30_000 });
    return { sessions, createdFolderIds: [...new Set(createdFolderIds)] };
  } catch (error) {
    if (error instanceof UploadQuotaError || error instanceof UploadDiskCapacityError || error instanceof UploadDestinationError || error instanceof UploadFolderPathError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked|transaction/i.test(message)) throw new UploadDatabaseBusyError(message);
    throw error;
  }
}

/** Retira solo carpetas creadas por un lote cuando siguen vacías y pertenecen a la cuenta. */
export async function removeEmptyUploadFolders(userId: string, folderIds: string[]): Promise<void> {
  if (!folderIds.length) return;
  const uniqueIds = [...new Set(folderIds)];
  await db.$transaction(async (tx) => {
    for (const id of uniqueIds.reverse()) {
      await tx.folder.deleteMany({
        where: { id, userId, deletedAt: null, children: { none: {} }, files: { none: {} } },
      });
    }
  }, { maxWait: 10_000, timeout: 30_000 });
}

export async function getUploadStorageSummary(userId: string) {
  const [user, usedResult] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { storageLimitMb: true, storageReservedBytes: true } }),
    db.fileItem.aggregate({ where: { userId, deletedAt: null }, _sum: { size: true } }),
  ]);
  if (!user) return null;
  const usedBytes = usedResult._sum.size ?? 0;
  const reservedBytes = Number(user.storageReservedBytes);
  const limitBytes = user.storageLimitMb * 1024 * 1024;
  return {
    usedBytes,
    reservedBytes,
    limitBytes,
    availableBytes: Math.max(0, limitBytes - usedBytes - reservedBytes),
  };
}

export async function getOwnedUploadSession(userId: string, uploadId: string): Promise<UploadSession | null> {
  return db.uploadSession.findFirst({ where: { id: uploadId, userId } });
}

export async function acquireUploadLease(
  userId: string,
  uploadId: string,
  offset: bigint,
  status: "OPEN" | "FINALIZING",
): Promise<{ session: UploadSession; leaseToken: string } | null> {
  const leaseToken = randomBytes(32).toString("hex");
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + UPLOAD_LEASE_TTL_MS);
  const result = await db.uploadSession.updateMany({
    where: {
      id: uploadId,
      userId,
      status,
      offset,
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    data: { leaseToken, leaseExpiresAt },
  });
  if (!result.count) return null;
  const session = await getOwnedUploadSession(userId, uploadId);
  return session?.leaseToken === leaseToken ? { session, leaseToken } : null;
}

export async function releaseUploadLease(userId: string, uploadId: string, leaseToken: string): Promise<void> {
  await db.uploadSession.updateMany({
    where: { id: uploadId, userId, leaseToken },
    data: { leaseToken: null, leaseExpiresAt: null },
  }).catch(() => {});
}

class ChunkBodyError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function writeRequestChunk(
  request: NextRequest,
  session: UploadSession,
  offset: bigint,
): Promise<number> {
  const remaining = session.expectedSize - offset;
  const maxBytes = Number(remaining < BigInt(UPLOAD_CHUNK_MAX_BYTES) ? remaining : BigInt(UPLOAD_CHUNK_MAX_BYTES));
  const contentLengthHeader = request.headers.get("content-length");
  let declaredLength: number | null = null;
  if (contentLengthHeader !== null) {
    if (!/^\d+$/.test(contentLengthHeader)) throw new ChunkBodyError(400, "Content-Length no válido");
    declaredLength = Number(contentLengthHeader);
    if (!Number.isSafeInteger(declaredLength) || declaredLength <= 0) throw new ChunkBodyError(400, "El fragmento no puede estar vacío");
    if (declaredLength > UPLOAD_CHUNK_MAX_BYTES || declaredLength > maxBytes) throw new ChunkBodyError(413, "El fragmento supera el límite permitido");
  }
  if (maxBytes <= 0) throw new ChunkBodyError(409, "La carga ya recibió todos sus bytes");
  if (!request.body) throw new ChunkBodyError(400, "No se recibió el cuerpo del fragmento");

  const stagingPath = getUploadStagingPath(session.id);
  await mkdir(path.dirname(stagingPath), { recursive: true, mode: 0o700 });
  const file = await open(stagingPath, "a+", 0o600);
  const reader = request.body.getReader();
  let written = 0;
  let heartbeatError: Error | null = null;
  const heartbeat = setInterval(async () => {
    try {
      const renewed = await db.uploadSession.updateMany({
        where: { id: session.id, userId: session.userId, status: "OPEN", offset, leaseToken: session.leaseToken },
        data: { leaseExpiresAt: new Date(Date.now() + UPLOAD_LEASE_TTL_MS) },
      });
      if (!renewed.count) {
        heartbeatError = new ChunkBodyError(423, "La concesión del fragmento ya no está activa");
        await reader.cancel().catch(() => {});
      }
    } catch {
      heartbeatError = new Error("No se pudo renovar la concesión del fragmento");
      await reader.cancel().catch(() => {});
    }
  }, Math.max(1_000, Math.floor(UPLOAD_LEASE_TTL_MS / 3)));
  heartbeat.unref?.();
  try {
    // A prior interrupted PATCH may have left uncommitted bytes after the DB offset.
    await file.truncate(Number(offset));
    while (true) {
      const item = await reader.read();
      if (heartbeatError) throw heartbeatError;
      if (item.done) break;
      if (!item.value.byteLength) continue;
      if (written + item.value.byteLength > maxBytes || written + item.value.byteLength > UPLOAD_CHUNK_MAX_BYTES) {
        throw new ChunkBodyError(413, "El fragmento supera el límite permitido");
      }
      const chunk = Buffer.from(item.value);
      let chunkOffset = 0;
      while (chunkOffset < chunk.length) {
        const result = await file.write(chunk, chunkOffset, chunk.length - chunkOffset, Number(offset) + written + chunkOffset);
        if (!result.bytesWritten) throw new Error("No se pudo escribir el fragmento");
        chunkOffset += result.bytesWritten;
      }
      written += chunk.length;
    }
    if (!written) throw new ChunkBodyError(400, "El fragmento no puede estar vacío");
    if (declaredLength !== null && declaredLength !== written) throw new ChunkBodyError(400, "Content-Length no coincide con los bytes recibidos");
    await file.truncate(Number(offset) + written);
    await file.sync();
    return written;
  } catch (error) {
    await file.truncate(Number(offset)).catch(() => {});
    await file.sync().catch(() => {});
    throw error;
  } finally {
    clearInterval(heartbeat);
    reader.releaseLock();
    await file.close();
  }
}

export async function commitRequestChunk(
  userId: string,
  uploadId: string,
  offset: bigint,
  byteCount: number,
  leaseToken: string,
): Promise<UploadSession | null> {
  const nextOffset = offset + BigInt(byteCount);
  try {
    return await db.$transaction(async (tx) => {
      const current = await tx.uploadSession.findFirst({ where: { id: uploadId, userId, status: "OPEN", offset, leaseToken } });
      if (!current) return null;
      const finalChunk = nextOffset === current.expectedSize;
      const changed = await tx.uploadSession.updateMany({
        where: { id: uploadId, userId, status: "OPEN", offset, leaseToken },
        data: {
          offset: nextOffset,
          status: finalChunk ? "FINALIZING" : "OPEN",
          leaseToken: finalChunk ? leaseToken : null,
          leaseExpiresAt: finalChunk ? new Date(Date.now() + UPLOAD_LEASE_TTL_MS) : null,
        },
      });
      if (!changed.count) return null;
      return tx.uploadSession.findFirst({ where: { id: uploadId, userId, leaseToken: finalChunk ? leaseToken : null } });
    }, { maxWait: 10_000, timeout: 30_000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked|transaction/i.test(message)) throw new UploadDatabaseBusyError(message);
    throw error;
  }
}

export async function writeLegacyBuffer(uploadId: string, bytes: Buffer): Promise<void> {
  const stagingPath = getUploadStagingPath(uploadId);
  await mkdir(path.dirname(stagingPath), { recursive: true, mode: 0o700 });
  const file = await open(stagingPath, "wx", 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function markLegacyUploadReady(
  userId: string,
  uploadId: string,
  leaseToken: string,
): Promise<UploadSession | null> {
  return db.$transaction(async (tx) => {
    const session = await tx.uploadSession.findFirst({ where: { id: uploadId, userId, source: "LEGACY", status: "OPEN", offset: BigInt(0), leaseToken } });
    if (!session) return null;
    const updated = await tx.uploadSession.updateMany({
      where: { id: uploadId, userId, source: "LEGACY", status: "OPEN", offset: BigInt(0), leaseToken },
      data: { offset: session.expectedSize, status: "FINALIZING", leaseExpiresAt: new Date(Date.now() + UPLOAD_LEASE_TTL_MS) },
    });
    if (!updated.count) return null;
    return tx.uploadSession.findFirst({ where: { id: uploadId, userId, status: "FINALIZING", leaseToken } });
  }, { maxWait: 10_000, timeout: 30_000 });
}

async function fileDigest(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function pathExists(filePath: string): Promise<boolean> {
  try { await stat(filePath); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function markForCleanup(userId: string, uploadId: string, leaseToken: string): Promise<void> {
  await db.uploadSession.updateMany({
    where: { id: uploadId, userId, leaseToken, status: { in: ["OPEN", "FINALIZING"] } },
    data: { status: "CLEANING", leaseToken: null, leaseExpiresAt: null },
  });
  await finishCleaningUpload(userId, uploadId);
}

export async function finalizeUpload(
  auth: AuthContext,
  uploadId: string,
  leaseToken: string,
  options: { logActivity?: boolean } = {},
): Promise<Response> {
  const userId = auth.user.id;
  const session = await db.uploadSession.findFirst({ where: { id: uploadId, userId, status: "FINALIZING", leaseToken } });
  if (!session) return Response.json({ error: "La sesión de carga no está lista para finalizar" }, { status: 409 });

  const stagingPath = getUploadStagingPath(session.id);
  const finalPath = resolveUploadPath(`${session.userId}/${session.id}`);
  if (!finalPath) {
    await releaseUploadLease(userId, uploadId, leaseToken);
    return Response.json({ error: "Ruta de almacenamiento inválida" }, { status: 500 });
  }
  const stagingExists = await pathExists(stagingPath);
  const finalExists = await pathExists(finalPath);
  const sourcePath = stagingExists ? stagingPath : finalExists ? finalPath : null;
  if (!sourcePath) {
    await releaseUploadLease(userId, uploadId, leaseToken);
    return Response.json({ error: "No se encuentra el contenido temporal; la sesión se conserva para reintentar o limpiar" }, { status: 500 });
  }
  const fileStats = await stat(sourcePath);
  if (BigInt(fileStats.size) !== session.expectedSize || session.offset !== session.expectedSize) {
    await markForCleanup(userId, uploadId, leaseToken);
    return Response.json({ error: "El tamaño recibido no coincide con el declarado; la carga fue descartada" }, { status: 422 });
  }

  const sha256 = await fileDigest(sourcePath);
  if (session.expectedSha256 && session.expectedSha256 !== sha256) {
    await markForCleanup(userId, uploadId, leaseToken);
    return Response.json({ error: "La verificación SHA-256 falló; la carga fue descartada" }, { status: 422 });
  }

  if (!session.allowDuplicate) {
    const scope = await getVaultScope(userId, auth.session.id);
    const duplicate = await db.fileItem.findFirst({
      where: { userId, sha256, deletedAt: null, AND: [fileVaultScopeWhere(scope)] },
      select: { name: true },
    });
    if (duplicate) {
      await markForCleanup(userId, uploadId, leaseToken);
      return Response.json({ duplicate: true, existingName: duplicate.name, error: `Este archivo ya existe como "${duplicate.name}"` }, { status: 409 });
    }
  }

  await mkdir(path.dirname(finalPath), { recursive: true, mode: 0o700 });
  if (stagingExists) {
    if (finalExists) {
      await releaseUploadLease(userId, uploadId, leaseToken);
      return Response.json({ error: "Ya existe un archivo en la ruta final" }, { status: 409 });
    }
    await rename(stagingPath, finalPath);
  }

  try {
    const file = await db.$transaction(async (tx) => {
      const current = await tx.uploadSession.findFirst({ where: { id: uploadId, userId, status: "FINALIZING", leaseToken, offset: session.expectedSize } });
      if (!current) throw new Error("La sesión de carga cambió durante la finalización");
      if (current.folderId && !await tx.folder.findFirst({ where: { id: current.folderId, userId, deletedAt: null }, select: { id: true } })) {
        throw new Error("La carpeta de destino ya no está disponible");
      }
      if (current.vaultId && !await tx.vault.findFirst({ where: { id: current.vaultId, userId }, select: { id: true } })) {
        throw new Error("La bóveda de destino ya no está disponible");
      }
      const created = await tx.fileItem.create({
        data: {
          id: current.id,
          userId,
          folderId: current.folderId,
          vaultId: current.vaultId,
          name: current.name,
          mimeType: current.mimeType,
          category: detectCategory(current.mimeType, current.name),
          size: Number(current.expectedSize),
          storagePath: `${userId}/${current.id}`,
          sha256,
        },
      });
      const released = await tx.user.updateMany({
        where: { id: userId, storageReservedBytes: { gte: current.expectedSize } },
        data: { storageReservedBytes: { decrement: current.expectedSize } },
      });
      if (!released.count) throw new Error("No se pudo liberar la reserva de cuota");
      const removed = await tx.uploadSession.deleteMany({ where: { id: uploadId, userId, status: "FINALIZING", leaseToken } });
      if (!removed.count) throw new Error("La sesión de carga ya no está disponible");
      return created;
    }, { maxWait: 10_000, timeout: 30_000 });

    if (options.logActivity !== false) await logActivity(userId, "file_upload", `Subiste "${session.name}"`).catch(() => {});
    return Response.json({ file: { ...file, storagePath: undefined } }, { status: session.source === "RESUMABLE" ? 201 : 200 });
  } catch (error) {
    // A renamed blob is intentionally retained: a retry can verify it and complete the DB transaction.
    await releaseUploadLease(userId, uploadId, leaseToken);
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked|transaction/i.test(message)) {
      return Response.json({ error: "La base de datos está ocupada; consulta el offset y reintenta la finalización" }, { status: 503 });
    }
    return Response.json({ error: "No se pudo registrar el archivo; la sesión se conserva para reintentar" }, { status: 500 });
  }
}

export async function finishCleaningUpload(userId: string, uploadId: string): Promise<boolean> {
  const session = await db.uploadSession.findFirst({ where: { id: uploadId, userId, status: "CLEANING" } });
  if (!session) return false;
  try {
    await unlink(getUploadStagingPath(session.id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const existingFile = await db.fileItem.findFirst({ where: { id: session.id, userId }, select: { id: true } });
  if (!existingFile) {
    const finalPath = resolveUploadPath(`${session.userId}/${session.id}`);
    if (finalPath) {
      try { await unlink(finalPath); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  return db.$transaction(async (tx) => {
    const current = await tx.uploadSession.findFirst({ where: { id: uploadId, userId, status: "CLEANING" } });
    if (!current) return false;
    const deleted = await tx.uploadSession.deleteMany({ where: { id: uploadId, userId, status: "CLEANING" } });
    if (!deleted.count) return false;
    if (current.expectedSize > BigInt(0)) {
      const released = await tx.user.updateMany({
        where: { id: userId, storageReservedBytes: { gte: current.expectedSize } },
        data: { storageReservedBytes: { decrement: current.expectedSize } },
      });
      if (!released.count) throw new Error("No se pudo liberar la reserva de cuota");
    }
    return true;
  }, { maxWait: 10_000, timeout: 30_000 });
}

export async function cancelUploadSession(
  userId: string,
  uploadId: string,
  expiredOnly = false,
): Promise<{ result: "cancelled" | "missing" | "busy" | "not-expired" }> {
  const session = await getOwnedUploadSession(userId, uploadId);
  if (!session) return { result: "missing" };
  if (session.status === "CLEANING") {
    await finishCleaningUpload(userId, uploadId);
    return { result: "cancelled" };
  }
  const now = new Date();
  if (expiredOnly && session.expiresAt > now) return { result: "not-expired" };
  if (session.leaseExpiresAt && session.leaseExpiresAt > now) return { result: "busy" };
  const changed = await db.uploadSession.updateMany({
    where: {
      id: uploadId,
      userId,
      status: { in: ["OPEN", "FINALIZING"] },
      ...(expiredOnly ? { expiresAt: { lte: now } } : {}),
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    data: { status: "CLEANING", leaseToken: null, leaseExpiresAt: null },
  });
  if (!changed.count) return { result: "busy" };
  await finishCleaningUpload(userId, uploadId);
  return { result: "cancelled" };
}

export async function cancelUserUploadSessions(userId: string): Promise<{ cancelled: number; busy: number }> {
  const sessions = await db.uploadSession.findMany({ where: { userId }, select: { id: true } });
  let cancelled = 0;
  let busy = 0;
  for (const session of sessions) {
    const result = await cancelUploadSession(userId, session.id);
    if (result.result === "cancelled") cancelled++;
    if (result.result === "busy") busy++;
  }
  return { cancelled, busy };
}

export async function cleanupExpiredUploadSessions(now = new Date(), limit = UPLOAD_CLEANUP_BATCH_SIZE): Promise<number> {
  const candidates = await db.uploadSession.findMany({
    where: {
      OR: [
        { status: "CLEANING" },
        {
          status: { in: ["OPEN", "FINALIZING"] },
          expiresAt: { lte: now },
          OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
        },
      ],
    },
    orderBy: { expiresAt: "asc" },
    take: Math.max(1, Math.min(limit, UPLOAD_CLEANUP_BATCH_SIZE)),
  });
  let cleaned = 0;
  for (const candidate of candidates) {
    if (candidate.status !== "CLEANING") {
      const changed = await db.uploadSession.updateMany({
        where: {
          id: candidate.id,
          userId: candidate.userId,
          status: { in: ["OPEN", "FINALIZING"] },
          expiresAt: { lte: now },
          OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
        },
        data: { status: "CLEANING", leaseToken: null, leaseExpiresAt: null },
      });
      if (!changed.count) continue;
    }
    if (await finishCleaningUpload(candidate.userId, candidate.id)) cleaned++;
  }
  return cleaned;
}

export function sessionDto(session: UploadSession) {
  return {
    id: session.id,
    offset: Number(session.offset),
    size: Number(session.expectedSize),
    status: session.status,
    expiresAt: session.expiresAt.toISOString(),
    chunkSize: 8 * 1024 * 1024,
  };
}

export function sessionOffset(session: UploadSession): number {
  return Number(session.offset);
}

export function safeSessionSize(session: UploadSession): number {
  return Number(session.expectedSize);
}

export function byteLengthFromHeader(header: string | null): number | null {
  if (header === null) return null;
  if (!/^\d+$/.test(header)) return Number.NaN;
  const value = Number(header);
  return Number.isSafeInteger(value) ? value : Number.NaN;
}

export function isChunkBodyError(error: unknown): error is ChunkBodyError {
  return error instanceof ChunkBodyError;
}

export function sessionExpiryStatus(session: UploadSession, now = new Date()): boolean {
  return session.expiresAt <= now;
}

export function toSessionInput(input: ResumableUploadInput, destination: UploadDestination): SessionInput {
  return {
    name: input.name,
    mimeType: input.mimeType,
    size: input.size,
    folderId: destination.folderId,
    vaultId: destination.vaultId,
    folderPath: input.folderPath,
    sha256: input.sha256,
    force: input.force,
  };
}
