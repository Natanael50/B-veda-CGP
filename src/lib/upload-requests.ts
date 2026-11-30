import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, stat, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";
import type { UploadRequest, UploadRequestItem } from "@prisma/client";
import { db } from "@/lib/db";
import { logActivity, randomToken, type AuthContext } from "@/lib/auth";
import { detectCategory } from "@/lib/aegis";
import { isActiveContent } from "@/lib/active-content";
import { getUploadRequestInboxPath, getUploadRequestInboxRelativePath, getUploadStorageRoot, resolveUploadPath, removeUpload } from "@/lib/file-storage";
import { hasFolderVaultAccess, hasVaultAccess, lockedVaultResponse } from "@/lib/vault-access";
import { UPLOAD_CHUNK_MAX_BYTES, RESUMABLE_UPLOAD_MAX_BYTES, DISK_SAFETY_MARGIN_BYTES } from "@/lib/upload-policy";
import {
  UPLOAD_REQUEST_CLEANUP_BATCH_SIZE,
  UPLOAD_REQUEST_LEASE_TTL_MS,
  UPLOAD_REQUEST_STALE_TTL_MS,
  normalizedIncomingMimeType,
  safeUploadRequestItemDto,
} from "@/lib/upload-request-policy";

const MEBIBYTE = BigInt(1024 * 1024);
const ACTIVE_UPLOAD_STATUSES = ["OPEN", "FINALIZING"];

export class UploadRequestFault extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export class UploadRequestChunkFault extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function hashUploadRequestToken(token: string): string {
  return `sha256$${createHash("sha256").update(token).digest("hex")}`;
}

export function uploadRequestTokenFromHeader(req: NextRequest): string | null {
  const value = req.headers.get("authorization") ?? "";
  const match = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(value);
  return match?.[1] ?? null;
}

export function createUploadRequest(userId: string, input: { label: string; maxFiles: number; maxBytes: number; ttlHours: number }) {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + input.ttlHours * 60 * 60 * 1000);
  return db.uploadRequest.create({
    data: {
      ownerId: userId,
      tokenHash: hashUploadRequestToken(token),
      label: input.label,
      maxFiles: input.maxFiles,
      maxBytes: BigInt(input.maxBytes),
      expiresAt,
    },
  }).then((request) => ({ request, token }));
}

function requestDto(request: UploadRequest & { items?: UploadRequestItem[] }) {
  return {
    id: request.id,
    label: request.label,
    maxFiles: request.maxFiles,
    maxBytes: Number(request.maxBytes),
    usedFiles: request.usedFiles,
    usedBytes: Number(request.usedBytes),
    reservedFiles: request.reservedFiles,
    reservedBytes: Number(request.reservedBytes),
    expiresAt: request.expiresAt.toISOString(),
    revokedAt: request.revokedAt?.toISOString() ?? null,
    createdAt: request.createdAt.toISOString(),
    items: (request.items ?? []).map((item) => safeUploadRequestItemDto(item)),
  };
}

export async function listOwnerUploadRequests(ownerId: string) {
  const requests = await db.uploadRequest.findMany({
    where: { ownerId },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      items: {
        where: { status: "PENDING" },
        orderBy: { createdAt: "desc" },
        take: 20,
      },
    },
  });
  return requests.map(requestDto);
}

async function requestForToken(token: string, now = new Date()): Promise<UploadRequest> {
  const request = await db.uploadRequest.findUnique({ where: { tokenHash: hashUploadRequestToken(token) } });
  if (!request) throw new UploadRequestFault("La solicitud no está disponible", 404);
  if (request.revokedAt || request.expiresAt <= now) throw new UploadRequestFault("El enlace venció o fue revocado", 410);
  return request;
}

async function filesystemAvailableBytes(): Promise<bigint> {
  const root = getUploadStorageRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const fs = await statfs(root, { bigint: true });
  return fs.bavail * fs.bsize;
}

async function verifyPhysicalCapacity(size: bigint): Promise<void> {
  const freeBytes = await filesystemAvailableBytes();
  const budget = freeBytes > BigInt(DISK_SAFETY_MARGIN_BYTES) ? freeBytes - BigInt(DISK_SAFETY_MARGIN_BYTES) : BigInt(0);
  const [sessions, requestItems] = await Promise.all([
    db.uploadSession.aggregate({
      where: { status: { in: ACTIVE_UPLOAD_STATUSES } },
      _sum: { expectedSize: true, offset: true },
    }),
    db.uploadRequestItem.aggregate({
      where: { status: "UPLOADING" },
      _sum: { expectedSize: true, offset: true },
    }),
  ]);
  const sessionRemaining = (sessions._sum.expectedSize ?? BigInt(0)) - (sessions._sum.offset ?? BigInt(0));
  const requestRemaining = (requestItems._sum.expectedSize ?? BigInt(0)) - (requestItems._sum.offset ?? BigInt(0));
  if (size > budget || sessionRemaining + requestRemaining + size > budget) {
    throw new UploadRequestFault("El almacenamiento disponible del servidor no admite esta carga en este momento", 507);
  }
}

export async function startUploadRequestItem(
  token: string,
  input: { name: string; size: number; mimeType?: string },
): Promise<UploadRequestItem> {
  const request = await requestForToken(token);
  const size = BigInt(input.size);
  await verifyPhysicalCapacity(size);
  const id = randomToken(18);
  const now = new Date();
  const inboxPath = getUploadRequestInboxRelativePath(request.id, id);
  try {
    return await db.$transaction(async (tx) => {
      const current = await tx.uploadRequest.findUnique({ where: { id: request.id } });
      if (!current || current.tokenHash !== hashUploadRequestToken(token)) throw new UploadRequestFault("La solicitud no está disponible", 404);
      if (current.revokedAt || current.expiresAt <= now) throw new UploadRequestFault("El enlace venció o fue revocado", 410);
      if (current.usedFiles + current.reservedFiles + 1 > current.maxFiles || current.usedBytes + current.reservedBytes + size > current.maxBytes) {
        throw new UploadRequestFault("Se alcanzó el límite de archivos o tamaño de esta solicitud", 413);
      }

      const [user, used] = await Promise.all([
        tx.user.findUnique({ where: { id: current.ownerId }, select: { storageLimitMb: true, storageReservedBytes: true } }),
        tx.fileItem.aggregate({ where: { userId: current.ownerId, deletedAt: null }, _sum: { size: true } }),
      ]);
      if (!user) throw new UploadRequestFault("La cuenta ya no está disponible", 410);
      const usedBytes = BigInt(used._sum.size ?? 0);
      const quotaLimit = BigInt(user.storageLimitMb) * MEBIBYTE;
      const maximumReservation = quotaLimit - usedBytes - size;
      if (maximumReservation < BigInt(0) || user.storageReservedBytes > maximumReservation) {
        throw new UploadRequestFault("No hay suficiente espacio disponible en la cuenta para recibir este archivo", 507);
      }
      const reserved = await tx.user.updateMany({
        where: { id: current.ownerId, storageReservedBytes: { lte: maximumReservation } },
        data: { storageReservedBytes: { increment: size } },
      });
      if (!reserved.count) throw new UploadRequestFault("No hay suficiente espacio disponible en la cuenta para recibir este archivo", 507);
      const changedRequest = await tx.uploadRequest.updateMany({
        where: { id: current.id, revokedAt: null, expiresAt: { gt: now } },
        data: { reservedFiles: { increment: 1 }, reservedBytes: { increment: size } },
      });
      if (!changedRequest.count) throw new UploadRequestFault("El enlace venció o fue revocado", 410);
      return tx.uploadRequestItem.create({
        data: {
          id,
          requestId: current.id,
          name: input.name,
          mimeType: normalizedIncomingMimeType(input.mimeType),
          expectedSize: size,
          inboxPath,
          leaseExpiresAt: null,
        },
      });
    }, { maxWait: 10_000, timeout: 30_000 });
  } catch (error) {
    if (error instanceof UploadRequestFault) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked|transaction/i.test(message)) throw new UploadRequestFault("La base de datos está ocupada; vuelve a intentarlo", 503);
    throw error;
  }
}

export async function getTokenUploadRequestItem(token: string, itemId: string) {
  const request = await requestForToken(token);
  const item = await db.uploadRequestItem.findFirst({ where: { id: itemId, requestId: request.id } });
  if (!item) throw new UploadRequestFault("La carga no está disponible", 404);
  return { request, item };
}

export async function acquireUploadRequestItemLease(item: UploadRequestItem): Promise<{ item: UploadRequestItem; leaseToken: string } | null> {
  const leaseToken = randomBytes(32).toString("hex");
  const now = new Date();
  const updated = await db.uploadRequestItem.updateMany({
    where: {
      id: item.id,
      requestId: item.requestId,
      status: "UPLOADING",
      offset: item.offset,
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    data: { leaseToken, leaseExpiresAt: new Date(now.getTime() + UPLOAD_REQUEST_LEASE_TTL_MS) },
  });
  if (!updated.count) return null;
  const latest = await db.uploadRequestItem.findFirst({ where: { id: item.id, requestId: item.requestId } });
  return latest?.leaseToken === leaseToken ? { item: latest, leaseToken } : null;
}

export async function releaseUploadRequestItemLease(itemId: string, leaseToken: string): Promise<void> {
  await db.uploadRequestItem.updateMany({
    where: { id: itemId, status: "UPLOADING", leaseToken },
    data: { leaseToken: null, leaseExpiresAt: null },
  }).catch(() => {});
}

export async function writeUploadRequestChunk(req: NextRequest, item: UploadRequestItem, offset: bigint): Promise<number> {
  const remaining = item.expectedSize - offset;
  const maximum = Number(remaining < BigInt(UPLOAD_CHUNK_MAX_BYTES) ? remaining : BigInt(UPLOAD_CHUNK_MAX_BYTES));
  const contentLengthHeader = req.headers.get("content-length");
  let declaredLength: number | null = null;
  if (contentLengthHeader !== null) {
    if (!/^\d+$/.test(contentLengthHeader)) throw new UploadRequestChunkFault("Content-Length no válido", 400);
    declaredLength = Number(contentLengthHeader);
    if (!Number.isSafeInteger(declaredLength) || declaredLength <= 0) throw new UploadRequestChunkFault("El fragmento no puede estar vacío", 400);
    if (declaredLength > maximum || declaredLength > UPLOAD_CHUNK_MAX_BYTES) throw new UploadRequestChunkFault("El fragmento supera el límite permitido", 413);
  }
  if (maximum <= 0) throw new UploadRequestChunkFault("La carga ya recibió todos sus bytes", 409);
  if (!req.body) throw new UploadRequestChunkFault("No se recibió el cuerpo del fragmento", 400);

  const stagingPath = getUploadRequestInboxPath(item.requestId, item.id);
  if (item.inboxPath !== getUploadRequestInboxRelativePath(item.requestId, item.id)) throw new UploadRequestChunkFault("La ruta temporal no es válida", 500);
  await mkdir(path.dirname(stagingPath), { recursive: true, mode: 0o700 });
  const file = await open(stagingPath, "a+", 0o600);
  const reader = req.body.getReader();
  let written = 0;
  let heartbeatError: Error | null = null;
  const heartbeat = setInterval(async () => {
    try {
      const currentRequest = await db.uploadRequest.findUnique({ where: { id: item.requestId }, select: { revokedAt: true, expiresAt: true } });
      if (!currentRequest || currentRequest.revokedAt || currentRequest.expiresAt <= new Date()) {
        heartbeatError = new UploadRequestChunkFault("El enlace venció o fue revocado", 410);
        await reader.cancel().catch(() => {});
        return;
      }
      const renewed = await db.uploadRequestItem.updateMany({
        where: { id: item.id, requestId: item.requestId, status: "UPLOADING", leaseToken: item.leaseToken },
        data: { leaseExpiresAt: new Date(Date.now() + UPLOAD_REQUEST_LEASE_TTL_MS) },
      });
      if (!renewed.count) {
        heartbeatError = new UploadRequestChunkFault("La concesión del fragmento ya no está activa", 423);
        await reader.cancel().catch(() => {});
      }
    } catch {
      heartbeatError = new Error("No se pudo renovar la concesión del fragmento");
      await reader.cancel().catch(() => {});
    }
  }, Math.max(1_000, Math.floor(UPLOAD_REQUEST_LEASE_TTL_MS / 3)));
  heartbeat.unref?.();
  try {
    await file.truncate(Number(offset));
    while (true) {
      const chunk = await reader.read();
      if (heartbeatError) throw heartbeatError;
      if (chunk.done) break;
      if (!chunk.value.byteLength) continue;
      if (written + chunk.value.byteLength > maximum || written + chunk.value.byteLength > UPLOAD_CHUNK_MAX_BYTES) {
        throw new UploadRequestChunkFault("El fragmento supera el límite permitido", 413);
      }
      const buffer = Buffer.from(chunk.value);
      let bufferOffset = 0;
      while (bufferOffset < buffer.length) {
        const result = await file.write(buffer, bufferOffset, buffer.length - bufferOffset, Number(offset) + written + bufferOffset);
        if (!result.bytesWritten) throw new Error("No se pudo escribir el fragmento");
        bufferOffset += result.bytesWritten;
      }
      written += buffer.length;
    }
    if (!written) throw new UploadRequestChunkFault("El fragmento no puede estar vacío", 400);
    if (declaredLength !== null && declaredLength !== written) throw new UploadRequestChunkFault("Content-Length no coincide con los bytes recibidos", 400);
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

async function fileDigest(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function commitUploadRequestChunk(
  item: UploadRequestItem,
  offset: bigint,
  byteCount: number,
  leaseToken: string,
): Promise<UploadRequestItem | null> {
  const nextOffset = offset + BigInt(byteCount);
  const complete = nextOffset === item.expectedSize;
  const sha256 = complete ? await fileDigest(getUploadRequestInboxPath(item.requestId, item.id)) : "";
  const now = new Date();
  try {
    return await db.$transaction(async (tx) => {
      const current = await tx.uploadRequestItem.findFirst({
        where: { id: item.id, requestId: item.requestId, status: "UPLOADING", offset, leaseToken },
        include: { uploadRequest: true },
      });
      if (!current) return null;
      if (current.uploadRequest.revokedAt || current.uploadRequest.expiresAt <= now) {
        throw new UploadRequestFault("El enlace venció o fue revocado", 410);
      }
      if (nextOffset > current.expectedSize) throw new UploadRequestFault("La carga supera el tamaño declarado", 413);
      const changed = await tx.uploadRequestItem.updateMany({
        where: { id: item.id, requestId: item.requestId, status: "UPLOADING", offset, leaseToken },
        data: {
          offset: nextOffset,
          status: complete ? "PENDING" : "UPLOADING",
          sha256: complete ? sha256 : "",
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      if (!changed.count) return null;
      if (complete) {
        const moved = await tx.uploadRequest.updateMany({
          where: {
            id: current.requestId,
            reservedFiles: { gte: 1 },
            reservedBytes: { gte: current.expectedSize },
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: {
            reservedFiles: { decrement: 1 },
            reservedBytes: { decrement: current.expectedSize },
            usedFiles: { increment: 1 },
            usedBytes: { increment: current.expectedSize },
          },
        });
        if (!moved.count) throw new UploadRequestFault("No se pudo confirmar la recepción", 409);
      }
      return tx.uploadRequestItem.findUnique({ where: { id: item.id } });
    }, { maxWait: 10_000, timeout: 30_000 });
  } catch (error) {
    if (error instanceof UploadRequestFault) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked|transaction/i.test(message)) throw new UploadRequestFault("La base de datos está ocupada; consulta el offset antes de reintentar", 503);
    throw error;
  }
}

export async function cancelPublicUploadRequestItem(token: string, itemId: string) {
  const { item } = await getTokenUploadRequestItem(token, itemId);
  if (item.status !== "UPLOADING") return { result: "missing" as const };
  if (item.leaseExpiresAt && item.leaseExpiresAt > new Date()) return { result: "busy" as const };
  const marked = await db.uploadRequestItem.updateMany({
    where: { id: item.id, requestId: item.requestId, status: "UPLOADING", OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: new Date() } }] },
    data: { status: "CLEANING_UPLOAD", leaseToken: null, leaseExpiresAt: null },
  });
  if (!marked.count) return { result: "busy" as const };
  await finishCleaningUploadRequestItem(item.id);
  return { result: "cancelled" as const };
}

async function finishCleaningUploadRequestItem(itemId: string): Promise<boolean> {
  const item = await db.uploadRequestItem.findFirst({ where: { id: itemId, status: { in: ["CLEANING_UPLOAD", "CLEANING_PENDING"] } }, include: { uploadRequest: { select: { ownerId: true } } } });
  if (!item) return false;
  const expectedPath = getUploadRequestInboxRelativePath(item.requestId, item.id);
  if (item.inboxPath !== expectedPath) throw new Error("La ruta temporal de recepción no coincide");
  await removeUpload(item.inboxPath);
  return db.$transaction(async (tx) => {
    const current = await tx.uploadRequestItem.findFirst({ where: { id: item.id, status: { in: ["CLEANING_UPLOAD", "CLEANING_PENDING"] } } });
    if (!current) return false;
    if (current.status === "CLEANING_UPLOAD") {
      const requestReleased = await tx.uploadRequest.updateMany({
        where: { id: current.requestId, reservedFiles: { gte: 1 }, reservedBytes: { gte: current.expectedSize } },
        data: { reservedFiles: { decrement: 1 }, reservedBytes: { decrement: current.expectedSize } },
      });
      if (!requestReleased.count) throw new Error("No se pudo liberar la reserva de la solicitud");
    }
    const userReleased = await tx.user.updateMany({
      where: { id: item.uploadRequest.ownerId, storageReservedBytes: { gte: current.expectedSize } },
      data: { storageReservedBytes: { decrement: current.expectedSize } },
    });
    if (!userReleased.count) throw new Error("No se pudo liberar la reserva de almacenamiento");
    const removed = await tx.uploadRequestItem.deleteMany({ where: { id: current.id, status: current.status } });
    return removed.count > 0;
  }, { maxWait: 10_000, timeout: 30_000 });
}

export async function cleanupIncompleteUploadRequests(now = new Date(), limit = UPLOAD_REQUEST_CLEANUP_BATCH_SIZE): Promise<number> {
  const staleBefore = new Date(now.getTime() - UPLOAD_REQUEST_STALE_TTL_MS);
  const candidates = await db.uploadRequestItem.findMany({
    where: {
      OR: [
        { status: { in: ["CLEANING_UPLOAD", "CLEANING_PENDING"] } },
        {
          status: "UPLOADING",
          AND: [
            { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
            { OR: [
              { updatedAt: { lte: staleBefore } },
              { uploadRequest: { is: { revokedAt: { not: null } } } },
              { uploadRequest: { is: { expiresAt: { lte: now } } } },
            ] },
          ],
        },
      ],
    },
    orderBy: { updatedAt: "asc" },
    take: Math.max(1, Math.min(limit, UPLOAD_REQUEST_CLEANUP_BATCH_SIZE)),
    select: { id: true, requestId: true, status: true, leaseExpiresAt: true },
  });
  let cleaned = 0;
  for (const candidate of candidates) {
    if (candidate.status === "UPLOADING") {
      const changed = await db.uploadRequestItem.updateMany({
        where: {
          id: candidate.id,
          requestId: candidate.requestId,
          status: "UPLOADING",
          OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
        },
        data: { status: "CLEANING_UPLOAD", leaseToken: null, leaseExpiresAt: null },
      });
      if (!changed.count) continue;
    }
    if (await finishCleaningUploadRequestItem(candidate.id)) cleaned++;
  }
  return cleaned;
}

export async function revokeOwnerUploadRequest(ownerId: string, requestId: string) {
  const request = await db.uploadRequest.findFirst({ where: { id: requestId, ownerId } });
  if (!request) return false;
  if (!request.revokedAt) await db.uploadRequest.updateMany({ where: { id: requestId, ownerId, revokedAt: null }, data: { revokedAt: new Date() } });
  await cleanupIncompleteUploadRequests();
  return true;
}

export async function declineOwnerUploadRequestItem(ownerId: string, itemId: string) {
  const item = await db.uploadRequestItem.findFirst({ where: { id: itemId, status: "PENDING", uploadRequest: { is: { ownerId } } } });
  if (!item) return false;
  const marked = await db.uploadRequestItem.updateMany({ where: { id: item.id, requestId: item.requestId, status: "PENDING" }, data: { status: "CLEANING_PENDING" } });
  if (!marked.count) return false;
  await finishCleaningUploadRequestItem(item.id);
  return true;
}

export async function acceptOwnerUploadRequestItem(
  auth: AuthContext,
  itemId: string,
  destination: { folderId: string | null; vaultId: string | null },
) {
  const item = await db.uploadRequestItem.findFirst({ where: { id: itemId, status: "PENDING", uploadRequest: { is: { ownerId: auth.user.id } } }, include: { uploadRequest: { select: { ownerId: true } } } });
  if (!item) throw new UploadRequestFault("Archivo pendiente no encontrado", 404);
  if (item.inboxPath !== getUploadRequestInboxRelativePath(item.requestId, item.id)) throw new UploadRequestFault("La ruta temporal no es válida", 500);
  const inboxPath = getUploadRequestInboxPath(item.requestId, item.id);
  if (!resolveUploadPath(item.inboxPath)) throw new UploadRequestFault("La ruta temporal no es válida", 500);
  let fileStat;
  try { fileStat = await stat(inboxPath); } catch { throw new UploadRequestFault("El archivo temporal no está disponible", 404); }
  if (BigInt(fileStat.size) !== item.expectedSize || !item.sha256 || await fileDigest(inboxPath) !== item.sha256) {
    throw new UploadRequestFault("La verificación del archivo recibido falló", 422);
  }
  if (destination.vaultId && !await hasVaultAccess(auth, destination.vaultId)) return { response: lockedVaultResponse() } as const;
  if (destination.folderId && !await hasFolderVaultAccess(auth, destination.folderId)) return { response: lockedVaultResponse() } as const;

  const safeMimeType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(item.mimeType) ? item.mimeType.toLowerCase() : "application/octet-stream";
  const storedMimeType = isActiveContent(item.name, safeMimeType) ? "application/octet-stream" : safeMimeType;
  const fileId = randomToken(20);
  try {
    const file = await db.$transaction(async (tx) => {
      const current = await tx.uploadRequestItem.findFirst({ where: { id: item.id, status: "PENDING", uploadRequest: { is: { ownerId: auth.user.id } } } });
      if (!current) throw new UploadRequestFault("El archivo pendiente ya no está disponible", 409);
      if (destination.folderId) {
        const folder = await tx.folder.findFirst({ where: { id: destination.folderId, userId: auth.user.id, deletedAt: null }, select: { id: true } });
        if (!folder) throw new UploadRequestFault("La carpeta de destino ya no está disponible", 404);
      }
      if (destination.vaultId && !await tx.vault.findFirst({ where: { id: destination.vaultId, userId: auth.user.id }, select: { id: true } })) {
        throw new UploadRequestFault("La bóveda de destino ya no está disponible", 404);
      }
      const [user, used] = await Promise.all([
        tx.user.findUnique({ where: { id: auth.user.id }, select: { storageLimitMb: true, storageReservedBytes: true } }),
        tx.fileItem.aggregate({ where: { userId: auth.user.id, deletedAt: null }, _sum: { size: true } }),
      ]);
      if (!user) throw new UploadRequestFault("La cuenta ya no está disponible", 404);
      const quotaLimit = BigInt(user.storageLimitMb) * MEBIBYTE;
      const totalUsed = BigInt(used._sum.size ?? 0);
      if (totalUsed + user.storageReservedBytes > quotaLimit || user.storageReservedBytes < current.expectedSize) {
        throw new UploadRequestFault("No se pudo confirmar la reserva de almacenamiento", 507);
      }
      const released = await tx.user.updateMany({ where: { id: auth.user.id, storageReservedBytes: { gte: current.expectedSize } }, data: { storageReservedBytes: { decrement: current.expectedSize } } });
      if (!released.count) throw new UploadRequestFault("No se pudo liberar la reserva de almacenamiento", 507);
      const created = await tx.fileItem.create({
        data: {
          id: fileId,
          userId: auth.user.id,
          folderId: destination.folderId,
          vaultId: destination.vaultId,
          name: current.name,
          mimeType: storedMimeType,
          category: detectCategory(storedMimeType, current.name),
          size: Number(current.expectedSize),
          storagePath: current.inboxPath,
          sha256: current.sha256,
        },
      });
      const accepted = await tx.uploadRequestItem.updateMany({
        where: { id: current.id, status: "PENDING" },
        data: { status: "ACCEPTED", acceptedFileId: created.id },
      });
      if (!accepted.count) throw new UploadRequestFault("El archivo pendiente ya no está disponible", 409);
      return created;
    }, { maxWait: 10_000, timeout: 30_000 });
    await logActivity(auth.user.id, "file_upload", `Aceptaste el archivo recibido "${file.name}"`).catch(() => {});
    return { file: { ...file, storagePath: undefined } };
  } catch (error) {
    if (error instanceof UploadRequestFault) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/busy|locked|transaction/i.test(message)) throw new UploadRequestFault("La base de datos está ocupada; vuelve a intentarlo", 503);
    throw error;
  }
}

export async function getOwnerPendingUploadRequestItem(ownerId: string, itemId: string) {
  return db.uploadRequestItem.findFirst({
    where: { id: itemId, status: "PENDING", uploadRequest: { is: { ownerId } } },
    include: { uploadRequest: { select: { ownerId: true } } },
  });
}

export async function prepareUserUploadRequestsForDeletion(ownerId: string): Promise<{ busy: boolean; paths: string[] }> {
  const now = new Date();
  const active = await db.uploadRequestItem.count({
    where: { status: "UPLOADING", leaseExpiresAt: { gt: now }, uploadRequest: { is: { ownerId } } },
  });
  if (active) return { busy: true, paths: [] };
  await db.uploadRequest.updateMany({ where: { ownerId, revokedAt: null }, data: { revokedAt: now } });
  const stillActive = await db.uploadRequestItem.count({
    where: { status: "UPLOADING", leaseExpiresAt: { gt: now }, uploadRequest: { is: { ownerId } } },
  });
  if (stillActive) return { busy: true, paths: [] };
  const items = await db.uploadRequestItem.findMany({
    where: { status: { in: ["UPLOADING", "PENDING", "CLEANING_UPLOAD", "CLEANING_PENDING"] }, uploadRequest: { is: { ownerId } } },
    select: { inboxPath: true },
  });
  return { busy: false, paths: items.map((item) => item.inboxPath) };
}

export function isUploadRequestChunkFault(error: unknown): error is UploadRequestChunkFault {
  return error instanceof UploadRequestChunkFault;
}

export function toUploadRequestChunkOffset(req: NextRequest): bigint | null {
  const value = req.headers.get("upload-offset");
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? BigInt(parsed) : null;
}

export function uploadRequestSessionDto(item: UploadRequestItem) {
  return {
    id: item.id,
    offset: Number(item.offset),
    size: Number(item.expectedSize),
    status: item.status,
    chunkSize: UPLOAD_CHUNK_MAX_BYTES,
  };
}

export function publicUploadRequestError(error: unknown) {
  if (error instanceof UploadRequestFault) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
  return Response.json({ error: "No se pudo procesar la solicitud de recepción" }, { status: 503, headers: { "Cache-Control": "no-store" } });
}

export function ownerUploadRequestError(error: unknown) {
  if (error instanceof UploadRequestFault) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
  return Response.json({ error: "No se pudo procesar la solicitud" }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
}

export function uploadRequestMimeType(item: UploadRequestItem): string {
  return normalizedIncomingMimeType(item.mimeType);
}

export function resumableUploadRequestMaxBytes(): number {
  return RESUMABLE_UPLOAD_MAX_BYTES;
}
