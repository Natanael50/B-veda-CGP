import { isActiveContent } from "@/lib/active-content";

export const LOCAL_SEARCH_MAX_DOCUMENTS = 40;
export const LOCAL_SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const LOCAL_SEARCH_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const LOCAL_SEARCH_FILE_LIST_LIMIT = 300;
export const LOCAL_SEARCH_MAX_QUERY_LENGTH = 100;
export const LOCAL_SEARCH_MAX_SNIPPETS_PER_FILE = 2;

export type LocalSearchFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  category?: string;
  isFavorite?: boolean;
  folderId?: string | null;
  vaultId?: string | null;
  expiresAt?: string | null;
  updatedAt?: string;
  createdAt?: string;
};

export type LocalSearchResult = {
  file: LocalSearchFile;
  matchCount: number;
  snippets: string[];
};

export function clearLocalSearchSnapshot<T>(snapshot: { query: string; results: T[] }): { query: string; results: T[] } {
  snapshot.results.length = 0;
  return { query: "", results: [] };
}

export type LocalSearchPlan = {
  files: LocalSearchFile[];
  compatibleCount: number;
  activeContentCount: number;
  unsupportedCount: number;
  tooLargeCount: number;
  byteLimitCount: number;
  documentLimitCount: number;
  catalogMayBeTruncated: boolean;
};

export type LocalContentReadErrorCode = "http" | "too-large" | "active-content" | "unsupported-mime" | "invalid-utf8" | "binary" | "unavailable";

export class LocalContentReadError extends Error {
  constructor(readonly code: LocalContentReadErrorCode) {
    super(code);
    this.name = "LocalContentReadError";
  }
}

const TEXT_MIME_TYPES_BY_EXTENSION: Record<string, ReadonlySet<string>> = {
  txt: new Set(["text/plain", "application/octet-stream"]),
  md: new Set(["text/markdown", "text/x-markdown", "text/plain", "application/octet-stream"]),
  markdown: new Set(["text/markdown", "text/x-markdown", "text/plain", "application/octet-stream"]),
  csv: new Set(["text/csv", "application/csv", "application/x-csv", "application/vnd.ms-excel", "text/plain", "application/octet-stream"]),
};

function extensionOf(name: string): string {
  const basename = name.trim().split(/[\\/]/).pop() ?? "";
  return basename.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? "";
}

function normalizedMimeType(mimeType: string): string {
  return mimeType.split(";", 1)[0].trim().toLowerCase();
}

function compatibleMime(name: string, mimeType: string): boolean {
  const extension = extensionOf(name);
  const allowed = TEXT_MIME_TYPES_BY_EXTENSION[extension];
  return Boolean(allowed?.has(normalizedMimeType(mimeType)));
}

export function isLocalSearchableTextFile(file: Pick<LocalSearchFile, "name" | "mimeType">): boolean {
  if (isActiveContent(file.name, file.mimeType)) return false;
  return compatibleMime(file.name, file.mimeType);
}

export function planLocalContentSearch(files: LocalSearchFile[]): LocalSearchPlan {
  const candidates: LocalSearchFile[] = [];
  let activeContentCount = 0;
  let unsupportedCount = 0;
  let tooLargeCount = 0;

  for (const file of files) {
    if (isActiveContent(file.name, file.mimeType)) {
      activeContentCount += 1;
      continue;
    }
    if (!isLocalSearchableTextFile(file)) {
      unsupportedCount += 1;
      continue;
    }
    if (!Number.isFinite(file.size) || file.size < 0 || file.size > LOCAL_SEARCH_MAX_FILE_BYTES) {
      tooLargeCount += 1;
      continue;
    }
    candidates.push(file);
  }

  let remainingBytes = LOCAL_SEARCH_MAX_TOTAL_BYTES;
  const selected: LocalSearchFile[] = [];
  let byteLimitCount = 0;
  let documentLimitCount = 0;

  for (const file of candidates) {
    if (selected.length >= LOCAL_SEARCH_MAX_DOCUMENTS) {
      documentLimitCount += 1;
      continue;
    }
    if (file.size > remainingBytes) {
      byteLimitCount += 1;
      continue;
    }
    selected.push(file);
    remainingBytes -= file.size;
  }

  return {
    files: selected,
    compatibleCount: candidates.length,
    activeContentCount,
    unsupportedCount,
    tooLargeCount,
    byteLimitCount,
    documentLimitCount,
    catalogMayBeTruncated: files.length >= LOCAL_SEARCH_FILE_LIST_LIMIT,
  };
}

export function localContentRequestPath(fileId: string): string {
  return `/api/files/${encodeURIComponent(fileId)}/content?localSearch=1`;
}

/** Reads only a bounded UTF-8 response, rejects active formats and wipes temporary byte buffers. */
export async function readLocalContentResponse(
  response: Response,
  file: Pick<LocalSearchFile, "name" | "mimeType">,
  maxBytes = LOCAL_SEARCH_MAX_FILE_BYTES,
): Promise<{ text: string; bytesRead: number }> {
  if (!response.ok) throw new LocalContentReadError("http");

  const responseMimeType = normalizedMimeType(response.headers.get("content-type") ?? "application/octet-stream");
  if (isActiveContent(file.name, responseMimeType)) throw new LocalContentReadError("active-content");
  if (!compatibleMime(file.name, responseMimeType)) throw new LocalContentReadError("unsupported-mime");

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new LocalContentReadError("too-large");
  }

  const reader = response.body?.getReader();
  if (!reader) return { text: "", bytesRead: 0 };

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let byteLimitExceeded = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (totalBytes + value.byteLength > maxBytes) {
        const remaining = Math.max(0, maxBytes - totalBytes);
        if (remaining) chunks.push(value.slice(0, remaining));
        totalBytes += remaining;
        byteLimitExceeded = true;
        await reader.cancel().catch(() => {});
        value.fill(0);
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } catch (error) {
    for (const chunk of chunks) chunk.fill(0);
    throw error;
  } finally {
    reader.releaseLock();
  }

  if (byteLimitExceeded) {
    for (const chunk of chunks) chunk.fill(0);
    throw new LocalContentReadError("too-large");
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
    chunk.fill(0);
  }

  try {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new LocalContentReadError("invalid-utf8");
    }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
      text = "";
      throw new LocalContentReadError("binary");
    }
    return { text, bytesRead: totalBytes };
  } finally {
    bytes.fill(0);
  }
}

export function findLocalTextMatches(text: string, rawQuery: string): Pick<LocalSearchResult, "matchCount" | "snippets"> {
  const query = rawQuery.trim().slice(0, LOCAL_SEARCH_MAX_QUERY_LENGTH);
  if (!query) return { matchCount: 0, snippets: [] };

  const compactText = text.replace(/\s+/g, " ");
  const lowerText = compactText.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const snippets: string[] = [];
  let matchCount = 0;
  let searchFrom = 0;

  while (searchFrom <= lowerText.length - lowerQuery.length) {
    const index = lowerText.indexOf(lowerQuery, searchFrom);
    if (index < 0) break;
    matchCount += 1;
    if (snippets.length < LOCAL_SEARCH_MAX_SNIPPETS_PER_FILE) {
      const start = Math.max(0, index - 72);
      const end = Math.min(compactText.length, index + lowerQuery.length + 96);
      snippets.push(`${start > 0 ? "…" : ""}${compactText.slice(start, end)}${end < compactText.length ? "…" : ""}`);
    }
    searchFrom = index + Math.max(1, lowerQuery.length);
  }

  return { matchCount, snippets };
}
