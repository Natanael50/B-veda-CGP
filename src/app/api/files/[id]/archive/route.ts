import { mkdir, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { forbidden, getAuth, logActivity, unauthorized } from "@/lib/auth";
import { getUploadStagingPath, getUploadStorageRoot, removeUploads, resolveUploadPath } from "@/lib/file-storage";
import {
  acquireUploadLease,
  cancelUploadSession,
  createUploadSessionsBatch,
  finalizeUpload,
  markLegacyUploadReady,
  releaseUploadLease,
  removeEmptyUploadFolders,
  UploadDatabaseBusyError,
  UploadDestinationError,
  UploadDiskCapacityError,
  UploadFolderPathError,
  UploadQuotaError,
  validateUploadDestination,
} from "@/lib/upload-sessions";
import { hasFileVaultAccess, lockedVaultResponse } from "@/lib/vault-access";
import { openSafeZipArchive, writeSafeZipEntry, ZIP_ARCHIVE_LIMITS, ZipArchiveError, type OpenSafeZipArchive, type SafeZipEntry } from "@/lib/zip-archive";

export const runtime = "nodejs";

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const extractionSchema = z.object({
  folderId: z.string().trim().min(1).max(128).nullable().optional(),
  vaultId: z.string().trim().min(1).max(128).nullable().optional(),
}).strict();

type RouteContext = { params: Promise<{ id: string }> };

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function loadSourceFile(req: NextRequest, id: string) {
  const auth = await getAuth(req);
  if (!auth) return { response: unauthorized() } as const;
  if (auth.session.kind !== "AUTH") return { response: forbidden("Solo la persona propietaria puede inspeccionar o extraer archivos ZIP") } as const;
  if (!ID_PATTERN.test(id)) return { response: jsonError("ID de archivo no válido", 400) } as const;

  const file = await db.fileItem.findFirst({
    where: { id, userId: auth.user.id, deletedAt: null },
    include: { folder: { select: { vaultId: true } } },
  });
  if (!file) return { response: jsonError("Archivo no encontrado", 404) } as const;
  if (!await hasFileVaultAccess(auth, file)) return { response: lockedVaultResponse() } as const;
  if (!file.name.toLowerCase().endsWith(".zip")) return { response: jsonError("Solo se admiten archivos con extensión .zip", 415) } as const;
  if (file.storagePath !== `${auth.user.id}/${file.id}`) return { response: jsonError("La ruta del archivo no pertenece a su espacio de almacenamiento", 404) } as const;

  const filePath = resolveUploadPath(file.storagePath);
  if (!filePath) return { response: jsonError("La ruta del archivo no es válida", 404) } as const;
  try {
    const fileStat = await lstat(filePath);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) return { response: jsonError("El archivo ZIP no está disponible como archivo regular", 404) } as const;
    if (fileStat.size !== file.size) return { response: jsonError("El tamaño almacenado no coincide con el registro del archivo", 409) } as const;
    if (fileStat.size > ZIP_ARCHIVE_LIMITS.compressedBytes) return { response: jsonError("El ZIP supera el límite comprimido de 100 MiB", 413) } as const;
    const [rootPath, actualPath] = await Promise.all([realpath(getUploadStorageRoot()), realpath(filePath)]);
    const relative = path.relative(rootPath, actualPath);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return { response: jsonError("El archivo ZIP no está dentro del almacenamiento permitido", 404) } as const;
    }
  } catch {
    return { response: jsonError("El contenido del archivo no está disponible", 404) } as const;
  }

  return { auth, file, filePath } as const;
}

function previewEntry(entry: SafeZipEntry) {
  return {
    name: entry.name,
    isDirectory: entry.isDirectory,
    size: entry.size,
    compressedSize: entry.compressedSize,
  };
}

export async function GET(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const loaded = await loadSourceFile(req, id);
  if ("response" in loaded) return loaded.response;

  let archive: OpenSafeZipArchive | undefined;
  try {
    archive = await openSafeZipArchive(loaded.filePath);
    return Response.json({
      archive: {
        entries: archive.entries.map(previewEntry),
        fileCount: archive.files.length,
        totalUncompressedBytes: archive.totalUncompressedBytes,
        limits: {
          entries: ZIP_ARCHIVE_LIMITS.entries,
          fileBytes: ZIP_ARCHIVE_LIMITS.fileBytes,
          totalUncompressedBytes: ZIP_ARCHIVE_LIMITS.totalUncompressedBytes,
        },
      },
    }, { headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    if (error instanceof ZipArchiveError) return jsonError(error.message, error.status);
    return jsonError("No se pudo analizar el ZIP de forma segura", 422);
  } finally {
    archive?.close();
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const loaded = await loadSourceFile(req, id);
  if ("response" in loaded) return loaded.response;

  const rawBody = await req.json().catch(() => null);
  const parsedBody = extractionSchema.safeParse(rawBody);
  if (!parsedBody.success) return jsonError("El destino de extracción no es válido", 400);
  const selectedFolderId = parsedBody.data.folderId ?? null;
  const selectedVaultId = parsedBody.data.vaultId ?? null;
  const destination = await validateUploadDestination(loaded.auth, selectedFolderId, selectedVaultId);
  if ("response" in destination) return destination.response;

  let archive: OpenSafeZipArchive | undefined;
  let batch: Awaited<ReturnType<typeof createUploadSessionsBatch>> | null = null;
  const activeLeases = new Map<string, string>();
  const finalizedIds: string[] = [];
  try {
    archive = await openSafeZipArchive(loaded.filePath);
    if (archive.files.length === 0) return jsonError("El ZIP no contiene archivos que se puedan extraer", 400);

    const directoryPaths = archive.entries
      .filter((entry) => entry.isDirectory)
      .map((entry) => [entry.folderPath, entry.fileName].filter(Boolean).join("/"));
    batch = await createUploadSessionsBatch(loaded.auth.user.id, archive.files.map((entry) => ({
      name: entry.fileName,
      mimeType: "application/octet-stream",
      size: entry.size,
      folderId: destination.destination.folderId,
      vaultId: destination.destination.vaultId,
      ...(entry.folderPath ? { folderPath: entry.folderPath } : {}),
      force: true,
    })), directoryPaths);

    const totalCounter = { bytes: 0 };
    for (let index = 0; index < archive.files.length; index++) {
      const entry = archive.files[index];
      const session = batch.sessions[index];
      const stagingPath = getUploadStagingPath(session.id);
      await mkdir(path.dirname(stagingPath), { recursive: true, mode: 0o700 });
      await writeSafeZipEntry(archive.zipfile, entry, stagingPath, totalCounter);
    }

    for (const session of batch.sessions) {
      const lease = await acquireUploadLease(loaded.auth.user.id, session.id, BigInt(0), "OPEN");
      if (!lease) throw new ZipArchiveError("No se pudo reservar una entrada para finalizar la extracción", 503);
      activeLeases.set(session.id, lease.leaseToken);
      const ready = await markLegacyUploadReady(loaded.auth.user.id, session.id, lease.leaseToken);
      if (!ready) throw new ZipArchiveError("Una entrada cambió antes de confirmar la extracción", 409);

      const currentSource = await db.fileItem.findFirst({
        where: { id: loaded.file.id, userId: loaded.auth.user.id, deletedAt: null },
        include: { folder: { select: { vaultId: true } } },
      });
      if (!currentSource || !await hasFileVaultAccess(loaded.auth, currentSource)) throw new ZipArchiveError("El archivo ZIP ya no está disponible o su acceso venció", 423);
      const currentDestination = await validateUploadDestination(loaded.auth, destination.destination.folderId, destination.destination.vaultId);
      if ("response" in currentDestination) {
        const body = await currentDestination.response.clone().json().catch(() => ({}));
        throw new ZipArchiveError(String(body.message ?? body.error ?? "El acceso a la carpeta de destino venció"), currentDestination.response.status);
      }

      const finalized = await finalizeUpload(loaded.auth, session.id, lease.leaseToken, { logActivity: false });
      if (!finalized.ok) {
        const body = await finalized.json().catch(() => ({}));
        throw new ZipArchiveError(String(body.error ?? "No se pudo confirmar una entrada ZIP"), finalized.status);
      }
      activeLeases.delete(session.id);
      finalizedIds.push(session.id);
    }

    await logActivity(loaded.auth.user.id, "file_upload", `Extrajiste ${finalizedIds.length} archivo(s) de "${loaded.file.name}"`).catch(() => {});
    return Response.json({ extracted: finalizedIds.length }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (batch) {
      for (const session of batch.sessions) {
        const leaseToken = activeLeases.get(session.id);
        if (leaseToken) await releaseUploadLease(loaded.auth.user.id, session.id, leaseToken).catch(() => {});
        await cancelUploadSession(loaded.auth.user.id, session.id).catch(() => {});
      }
      if (finalizedIds.length) {
        const createdFiles = await db.fileItem.findMany({ where: { id: { in: finalizedIds }, userId: loaded.auth.user.id }, select: { storagePath: true } }).catch(() => []);
        await db.fileItem.deleteMany({ where: { id: { in: finalizedIds }, userId: loaded.auth.user.id } }).catch(() => {});
        await removeUploads(createdFiles.map((file) => file.storagePath)).catch(() => {});
      }
      await removeEmptyUploadFolders(loaded.auth.user.id, batch.createdFolderIds).catch(() => {});
    }
    if (error instanceof ZipArchiveError) return jsonError(error.message, error.status);
    if (error instanceof UploadQuotaError || error instanceof UploadDiskCapacityError) return jsonError(error.message, 507);
    if (error instanceof UploadDatabaseBusyError) return jsonError("La base de datos está ocupada; vuelve a intentarlo", 503);
    if (error instanceof UploadDestinationError) return jsonError(error.message, error.status);
    if (error instanceof UploadFolderPathError) return jsonError(error.message, 400);
    return jsonError("No se pudo completar la extracción; las entradas temporales se limpiaron", 500);
  } finally {
    archive?.close();
  }
}
