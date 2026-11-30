import { z } from "zod";
import { normalizeUploadMimeType, RESUMABLE_UPLOAD_MAX_BYTES } from "./upload-policy";

export const UPLOAD_REQUEST_MAX_FILES = 20;
export const UPLOAD_REQUEST_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const UPLOAD_REQUEST_MIN_BYTES = 1024;
export const UPLOAD_REQUEST_MAX_TTL_HOURS = 7 * 24;
export const UPLOAD_REQUEST_DEFAULT_TTL_HOURS = 72;
export const UPLOAD_REQUEST_CLEANUP_BATCH_SIZE = 100;
export const UPLOAD_REQUEST_STALE_TTL_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_REQUEST_LEASE_TTL_MS = 30 * 60 * 1000;

export const createUploadRequestSchema = z.object({
  label: z.string().trim().max(80).optional().default(""),
  maxFiles: z.number().int().min(1).max(UPLOAD_REQUEST_MAX_FILES),
  maxBytes: z.number().int().min(UPLOAD_REQUEST_MIN_BYTES).max(UPLOAD_REQUEST_MAX_BYTES),
  ttlHours: z.number().int().min(1).max(UPLOAD_REQUEST_MAX_TTL_HOURS).optional().default(UPLOAD_REQUEST_DEFAULT_TTL_HOURS),
}).strict();

export const startUploadRequestItemSchema = z.object({
  name: z.string().trim().min(1).max(180)
    .refine((name) => name !== "." && name !== "..", "El nombre no es válido")
    .refine((name) => !/[\\/\u0000-\u001f\u007f]/.test(name), "El nombre no puede contener rutas ni caracteres de control"),
  size: z.number().int().min(1).max(RESUMABLE_UPLOAD_MAX_BYTES),
  mimeType: z.string().trim().max(160).optional(),
}).strict();

export const acceptUploadRequestItemSchema = z.object({
  action: z.literal("accept"),
  folderId: z.string().trim().min(1).max(128).nullable().optional().default(null),
}).strict();

export function normalizedIncomingMimeType(mimeType: string | undefined): string {
  return normalizeUploadMimeType(mimeType);
}

export function safeUploadRequestItemDto(item: {
  id: string;
  name: string;
  mimeType: string;
  expectedSize: bigint;
  offset: bigint;
  status: string;
  sha256?: string;
  createdAt: Date;
}) {
  return {
    id: item.id,
    name: item.name,
    mimeType: item.mimeType,
    size: Number(item.expectedSize),
    offset: Number(item.offset),
    status: item.status,
    createdAt: item.createdAt.toISOString(),
  };
}
