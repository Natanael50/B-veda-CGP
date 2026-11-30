import { z } from "zod";
import { isValidUploadFolderPath } from "./upload-path";

export const MEBIBYTE = 1024 * 1024;
export const NORMAL_UPLOAD_MAX_BYTES = 100 * MEBIBYTE;
export const RESUMABLE_UPLOAD_MAX_BYTES = 512 * MEBIBYTE;
export const UPLOAD_CHUNK_MAX_BYTES = 8 * MEBIBYTE;
export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_LEASE_TTL_MS = 30 * 60 * 1000;
export const DISK_SAFETY_MARGIN_BYTES = 64 * MEBIBYTE;
export const UPLOAD_CLEANUP_BATCH_SIZE = 100;

export const resumableUploadInputSchema = z.object({
  name: z.string().trim().min(1).max(180).refine((name) => !/[\u0000-\u001f\u007f]/.test(name), "El nombre contiene caracteres no permitidos"),
  size: z.number().int().min(1).max(RESUMABLE_UPLOAD_MAX_BYTES),
  mimeType: z.string().trim().max(160).optional(),
  folderId: z.string().trim().min(1).max(128).nullable().optional(),
  vaultId: z.string().trim().min(1).max(128).nullable().optional(),
  folderPath: z.string().min(1).max(4096).refine(isValidUploadFolderPath, "La ruta de carpeta no es válida").optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  force: z.boolean().optional().default(false),
}).strict();

export type ResumableUploadInput = z.infer<typeof resumableUploadInputSchema>;

export function normalizeUploadMimeType(mimeType: string | undefined): string {
  const submitted = mimeType || "application/octet-stream";
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(submitted) ? submitted.toLowerCase() : "application/octet-stream";
}

export function uploadPolicyPayload() {
  return {
    protocol: "aegis-offset-v1",
    normalMaxFileBytes: NORMAL_UPLOAD_MAX_BYTES,
    resumableMaxFileBytes: RESUMABLE_UPLOAD_MAX_BYTES,
    chunkMaxBytes: UPLOAD_CHUNK_MAX_BYTES,
    sessionTtlSeconds: Math.floor(UPLOAD_SESSION_TTL_MS / 1000),
    requiredPatchHeader: "Upload-Offset",
    patchBody: "application/offset+octet-stream",
  };
}
