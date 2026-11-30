"use client";

import { ApiError } from "./api-client";
import { useAegis } from "./store";
import { useTransferStore, type TransferError, type TransferItem, type UploadPolicy } from "./transfer-store";
import { nextUploadChunk, uploadErrorCopy } from "@/lib/upload-ux";

type UploadSession = { id: string; offset: number; size: number; status: string; expiresAt: string; chunkSize: number };
type HeadState = { offset: number; length: number; status: string; expiresAt: string | null };
type ApiBody = Record<string, unknown>;

const POLICY_PATH = "/api/uploads";
const controllers = new Map<string, AbortController>();
const speedSamples = new Map<string, { at: number; bytes: number }>();
let pumpPromise: Promise<void> | null = null;

function item(id: string) {
  return useTransferStore.getState().items.find((candidate) => candidate.id === id) ?? null;
}

function patch(id: string, changes: Partial<TransferItem>) {
  useTransferStore.getState().updateTransfer(id, changes);
}

async function readJson(response: Response): Promise<ApiBody> {
  return response.json().catch(() => ({})) as Promise<ApiBody>;
}

function apiError(status: number, data: ApiBody) {
  return new ApiError(status, data);
}

export async function refreshUploadPolicy(): Promise<UploadPolicy> {
  try {
    const response = await fetch(POLICY_PATH, { method: "GET", cache: "no-store", credentials: "same-origin" });
    const data = await readJson(response);
    if (!response.ok) throw apiError(response.status, data);
    const policy = data as unknown as UploadPolicy;
    if (policy.protocol !== "aegis-offset-v1" || !Number.isFinite(policy.resumableMaxFileBytes) || !Number.isFinite(policy.chunkMaxBytes) || !policy.storage) {
      throw new Error("El servidor devolvió una política de carga no reconocida.");
    }
    useTransferStore.getState().setPolicy(policy, null);
    return policy;
  } catch (error) {
    useTransferStore.getState().setPolicy(null, error instanceof Error ? error.message : "No se pudo consultar la política de carga.");
    throw error;
  }
}

async function getPolicy(): Promise<UploadPolicy> {
  return refreshUploadPolicy();
}

async function createSession(transfer: TransferItem, force = transfer.force): Promise<UploadSession> {
  const response = await fetch(POLICY_PATH, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: transfer.name,
      size: transfer.size,
      mimeType: transfer.mimeType,
      folderId: transfer.folderId,
      vaultId: transfer.vaultId,
      ...(transfer.folderPath ? { folderPath: transfer.folderPath } : {}),
      force,
    }),
  });
  const data = await readJson(response);
  if (!response.ok) throw apiError(response.status, data);
  const session = data.upload as UploadSession | undefined;
  if (!session || !session.id || !Number.isSafeInteger(session.offset) || !Number.isSafeInteger(session.size) || !Number.isSafeInteger(session.chunkSize)) {
    throw new Error("La respuesta del servidor no incluye una sesión de carga válida.");
  }
  return session;
}

async function headSession(id: string): Promise<HeadState> {
  const response = await fetch(`${POLICY_PATH}/${encodeURIComponent(id)}`, {
    method: "HEAD",
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) {
    const data = await readJson(response);
    throw apiError(response.status, data);
  }
  const offset = Number(response.headers.get("Upload-Offset"));
  const length = Number(response.headers.get("Upload-Length"));
  const status = response.headers.get("Upload-Status") ?? "open";
  const expiresAt = response.headers.get("Upload-Expires");
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)) throw new Error("El servidor devolvió un offset de carga no válido.");
  return { offset, length, status, expiresAt };
}

function xhrPatch(
  sessionId: string,
  offset: number,
  body: Blob,
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
): Promise<{ status: number; offset: number | null; data: ApiBody }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open("PATCH", `${POLICY_PATH}/${encodeURIComponent(sessionId)}`);
    xhr.setRequestHeader("Upload-Offset", String(offset));
    xhr.setRequestHeader("Content-Type", "application/offset+octet-stream");
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(event.loaded);
    });
    xhr.addEventListener("load", () => {
      let data: ApiBody = {};
      try { data = JSON.parse(xhr.responseText) as ApiBody; } catch { /* 204 no contiene JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        const nextOffsetHeader = xhr.getResponseHeader("Upload-Offset");
        resolve({ status: xhr.status, offset: nextOffsetHeader === null ? null : Number(nextOffsetHeader), data });
      } else {
        reject(apiError(xhr.status, data));
      }
    });
    xhr.addEventListener("error", () => reject(apiError(0, { error: "Error de red al enviar un fragmento" })));
    xhr.addEventListener("abort", () => reject(apiError(0, { error: "Fragmento interrumpido" })));
    xhr.addEventListener("loadend", () => signal.removeEventListener("abort", abort), { once: true });
    if (signal.aborted) {
      xhr.abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(body);
  });
}

async function deleteSession(id: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await fetch(`${POLICY_PATH}/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (response.ok || response.status === 404 || response.status === 410) return;
    const data = await readJson(response);
    lastError = apiError(response.status, data);
    if (response.status !== 423) throw lastError;
    await new Promise((resolve) => window.setTimeout(resolve, 300));
  }
  throw lastError ?? new Error("No se pudo cancelar la sesión de carga.");
}

function makeError(error: unknown): TransferError {
  const status = error instanceof ApiError ? error.status : 0;
  const data = error instanceof ApiError ? error.data : {};
  const serverMessage = String(data.error ?? (error instanceof Error ? error.message : ""));
  const copy = uploadErrorCopy(status, serverMessage);
  const duplicateName = data.duplicate === true ? String(data.existingName ?? "") : undefined;
  if (duplicateName) {
    return {
      title: "Este contenido ya está guardado",
      detail: serverMessage || `Ya existe un archivo llamado “${duplicateName}”.`,
      resolution: "Puedes omitir esta copia o guardar otra instancia desde el botón “Guardar también”.",
      status,
      duplicateName,
    };
  }
  return { title: copy.title, detail: serverMessage || copy.title, resolution: copy.resolution, status };
}

function updateSpeed(id: string, currentBytes: number) {
  const now = Date.now();
  const previous = speedSamples.get(id);
  if (previous) {
    const elapsed = (now - previous.at) / 1000;
    const difference = Math.max(0, currentBytes - previous.bytes);
    if (elapsed >= 0.35 && difference > 0) patch(id, { speedBytesPerSecond: Math.round(difference / elapsed) });
  }
  speedSamples.set(id, { at: now, bytes: currentBytes });
}

async function reconcileOffset(sessionId: string): Promise<HeadState> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await headSession(sessionId);
    } catch (error) {
      lastError = error;
      if (!(error instanceof ApiError) || error.status !== 423) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 300));
    }
  }
  throw lastError ?? new Error("No se pudo consultar el avance confirmado.");
}

async function cancelAndMark(id: string, sessionId: string | null) {
  try {
    if (sessionId) await deleteSession(sessionId);
    patch(id, {
      status: "cancelled",
      sessionId: null,
      file: null,
      currentBytes: 0,
      speedBytesPerSecond: 0,
      error: null,
      completedAt: null,
    });
  } catch (error) {
    patch(id, { status: "failed", error: makeError(error) });
  }
}

async function completeTransfer(id: string, size: number) {
  patch(id, {
    status: "completed",
    sessionId: null,
    file: null,
    offset: size,
    currentBytes: size,
    speedBytesPerSecond: 0,
    error: null,
    completedAt: Date.now(),
  });
  speedSamples.delete(id);
  useAegis.getState().bumpRefresh();
  try { await refreshUploadPolicy(); } catch { /* La transferencia se completó; el resumen se actualiza al reabrir el Centro. */ }
}

async function runTransfer(id: string) {
  let createdFreshSession = false;
  let offsetConflicts = 0;
  let transfer = item(id);
  if (!transfer?.file) {
    patch(id, { status: "failed", error: { title: "Hace falta seleccionar el archivo", detail: "El archivo fuente ya no está disponible en esta pestaña.", resolution: "Vuelve a seleccionar el archivo para crear una transferencia nueva." } });
    return;
  }

  const controller = new AbortController();
  controllers.set(id, controller);

  try {
    while (true) {
      transfer = item(id);
      if (!transfer) return;
      if (transfer.status === "paused") return;
      if (transfer.status === "cancelling") {
        await cancelAndMark(id, transfer.sessionId);
        return;
      }
      if (!transfer.file) {
        patch(id, { status: "failed", error: { title: "Hace falta seleccionar el archivo", detail: "El archivo fuente ya no está disponible en esta pestaña.", resolution: "Vuelve a seleccionar el archivo para crear una transferencia nueva." } });
        return;
      }

      let sessionId = transfer.sessionId;
      let offset = transfer.offset;
      let chunkSize = transfer.chunkSize ?? 0;
      if (!sessionId) {
        patch(id, { status: "creating", error: null });
        const policy = await getPolicy();
        transfer = item(id);
        if (!transfer?.file) return;
        if (transfer.status === "cancelling") {
          await cancelAndMark(id, null);
          return;
        }
        if (transfer.status === "paused") return;
        if (transfer.size > policy.resumableMaxFileBytes) {
          throw apiError(413, { error: `El límite actual por archivo es ${policy.resumableMaxFileBytes} bytes.` });
        }
        if (policy.storage.availableBytes < transfer.size) {
          throw apiError(507, { error: "La cuota disponible de la cuenta no alcanza para este archivo." });
        }
        const created = await createSession(transfer);
        sessionId = created.id;
        offset = created.offset;
        chunkSize = created.chunkSize;
        const afterCreate = item(id);
        const nextStatus = afterCreate?.status === "cancelling" ? "cancelling" : afterCreate?.status === "paused" ? "paused" : "uploading";
        patch(id, {
          sessionId,
          offset,
          currentBytes: offset,
          chunkSize,
          expiresAt: created.expiresAt,
          status: nextStatus,
          error: null,
        });
        transfer = item(id);
        if (!transfer) return;
        if (transfer.status === "cancelling") {
          await cancelAndMark(id, sessionId);
          return;
        }
        if (transfer.status === "paused") return;
      } else {
        patch(id, { status: "uploading", error: null });
        let head: HeadState;
        try {
          head = await reconcileOffset(sessionId);
        } catch (error) {
          if (error instanceof ApiError && (error.status === 404 || error.status === 410) && !createdFreshSession) {
            patch(id, { sessionId: null, offset: 0, currentBytes: 0, chunkSize: null, expiresAt: null });
            createdFreshSession = true;
            continue;
          }
          throw error;
        }
        transfer = item(id);
        if (!transfer?.file) return;
        if (head.length !== transfer.size || head.offset < 0 || head.offset > transfer.size) {
          throw new Error("El archivo o la sesión no coincide con el tamaño original. Cancela y selecciona el archivo correcto.");
        }
        offset = head.offset;
        chunkSize = transfer.chunkSize ?? 0;
        patch(id, { offset, currentBytes: offset, expiresAt: head.expiresAt ?? transfer.expiresAt, chunkSize });
      }

      transfer = item(id);
      if (!transfer?.file || !sessionId) return;
      if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) {
        const policy = await getPolicy();
        chunkSize = policy.chunkMaxBytes;
        patch(id, { chunkSize });
      }

      let shouldRestart = false;
      while (offset < transfer.size) {
        const current = item(id);
        if (!current || !current.file) return;
        if (current.status === "cancelling") {
          await cancelAndMark(id, sessionId);
          return;
        }
        if (current.status === "paused") return;
        const range = nextUploadChunk(offset, transfer.size, chunkSize);
        if (!range) throw new Error("No se pudo calcular el siguiente fragmento de carga.");
        const isLastChunk = range.end === transfer.size;
        patch(id, { status: isLastChunk ? "finalizing" : "uploading", currentBytes: offset, error: null });
        const chunkController = new AbortController();
        controllers.set(id, chunkController);
        try {
          const result = await xhrPatch(
            sessionId,
            offset,
            current.file.slice(range.start, range.end),
            chunkController.signal,
            (loaded) => {
              const live = item(id);
              if (!live || live.status === "cancelling" || live.status === "paused") return;
              const currentBytes = Math.min(transfer!.size, range.start + loaded);
              patch(id, { currentBytes });
              updateSpeed(id, currentBytes);
            },
          );
          if (result.status === 204) {
            const committed = result.offset ?? range.end;
            if (!Number.isSafeInteger(committed) || committed < range.end) {
              const head = await reconcileOffset(sessionId);
              offset = head.offset;
            } else {
              offset = committed;
            }
            patch(id, { offset, currentBytes: offset, status: "uploading" });
            continue;
          }
          await completeTransfer(id, transfer.size);
          return;
        } catch (error) {
          const live = item(id);
          if (live?.status === "cancelling") {
            await cancelAndMark(id, sessionId);
            return;
          }
          if (chunkController.signal.aborted || live?.status === "paused" || live?.status === "queued") {
            let head: HeadState | null = null;
            try { head = await reconcileOffset(sessionId); } catch (syncError) {
              if (syncError instanceof ApiError && (syncError.status === 404 || syncError.status === 410)) {
                patch(id, { sessionId: null, offset: 0, currentBytes: 0, chunkSize: null, expiresAt: null });
              } else {
                patch(id, { status: "failed", error: makeError(syncError) });
                return;
              }
            }
            if (head) {
              offset = head.offset;
              patch(id, { offset, currentBytes: offset, expiresAt: head.expiresAt ?? live?.expiresAt ?? null, speedBytesPerSecond: 0 });
            }
            const afterSync = item(id);
            if (afterSync?.status === "cancelling") {
              await cancelAndMark(id, afterSync.sessionId);
              return;
            }
            if (afterSync?.status === "paused") return;
            if (afterSync?.status === "queued") {
              patch(id, { status: "uploading" });
              continue;
            }
            if (!head) {
              shouldRestart = true;
              break;
            }
            continue;
          }
          if (error instanceof ApiError && error.status === 409 && error.data.duplicate === true) {
            patch(id, {
              status: "duplicate",
              sessionId: null,
              offset: 0,
              currentBytes: transfer.size,
              speedBytesPerSecond: 0,
              error: makeError(error),
            });
            return;
          }
          if (error instanceof ApiError && error.status === 409) {
            offsetConflicts++;
            if (offsetConflicts <= 3) {
              const head = await reconcileOffset(sessionId);
              offset = head.offset;
              patch(id, { offset, currentBytes: offset, expiresAt: head.expiresAt ?? transfer.expiresAt });
              continue;
            }
          }
          throw error;
        } finally {
          if (controllers.get(id) === chunkController) controllers.delete(id);
        }
      }
      if (shouldRestart) continue;
      if (offset >= transfer.size) {
        const live = item(id);
        if (!live) return;
        if (live.status === "cancelling") {
          await cancelAndMark(id, sessionId);
          return;
        }
        if (live.status === "paused") return;
        patch(id, { status: "finalizing", currentBytes: transfer.size });
        const finalizer = new AbortController();
        controllers.set(id, finalizer);
        try {
          const result = await xhrPatch(sessionId, transfer.size, new Blob([]), finalizer.signal, () => undefined);
          if (result.status >= 200 && result.status < 300) {
            await completeTransfer(id, transfer.size);
            return;
          }
        } finally {
          if (controllers.get(id) === finalizer) controllers.delete(id);
        }
      }
    }
  } catch (error) {
    const current = item(id);
    if (current?.status === "cancelling") {
      await cancelAndMark(id, current.sessionId);
      return;
    }
    if (current?.status === "paused") return;
    patch(id, { status: "failed", speedBytesPerSecond: 0, error: makeError(error) });
    if (error instanceof ApiError && error.status === 507) {
      try { await refreshUploadPolicy(); } catch { /* Keep the API's actionable error on the item. */ }
    }
  } finally {
    controllers.delete(id);
    speedSamples.delete(id);
  }
}

function pumpTransfers(): Promise<void> {
  if (pumpPromise) return pumpPromise;
  pumpPromise = (async () => {
    while (true) {
      const next = useTransferStore.getState().items.find((candidate) => candidate.status === "queued");
      if (!next) break;
      await runTransfer(next.id);
    }
  })().finally(() => {
    pumpPromise = null;
    if (useTransferStore.getState().items.some((candidate) => candidate.status === "queued")) void pumpTransfers();
  });
  return pumpPromise;
}

export function queueFiles(
  files: File[],
  destination: { folderId?: string | null; vaultId?: string | null },
  folderPaths?: (string | null)[],
) {
  const ids = useTransferStore.getState().addTransfers(files, destination, folderPaths);
  void pumpTransfers();
  return ids.length;
}

export function pauseTransfer(id: string) {
  const transfer = item(id);
  if (!transfer || !["queued", "creating", "uploading"].includes(transfer.status)) return;
  patch(id, { status: "paused", speedBytesPerSecond: 0 });
  controllers.get(id)?.abort();
}

export function resumeTransfer(id: string) {
  const transfer = item(id);
  if (!transfer || transfer.status !== "paused") return;
  patch(id, { status: "queued", error: null });
  void pumpTransfers();
}

export function retryTransfer(id: string) {
  const transfer = item(id);
  if (!transfer || transfer.status !== "failed" || !transfer.file) return;
  patch(id, { status: "queued", error: null, speedBytesPerSecond: 0 });
  void pumpTransfers();
}

export function keepDuplicate(id: string) {
  const transfer = item(id);
  if (!transfer || transfer.status !== "duplicate" || !transfer.file) return;
  patch(id, {
    force: true,
    sessionId: null,
    offset: 0,
    currentBytes: 0,
    chunkSize: null,
    expiresAt: null,
    status: "queued",
    error: null,
    speedBytesPerSecond: 0,
  });
  void pumpTransfers();
}

export function skipDuplicate(id: string) {
  const transfer = item(id);
  if (!transfer || transfer.status !== "duplicate") return;
  useTransferStore.getState().removeTransfer(id);
}

export function cancelTransfer(id: string) {
  const transfer = item(id);
  if (!transfer || ["completed", "cancelled", "duplicate"].includes(transfer.status)) return;
  if (transfer.status === "finalizing") return;
  patch(id, { status: "cancelling", speedBytesPerSecond: 0 });
  const controller = controllers.get(id);
  if (controller) {
    controller.abort();
    return;
  }
  void cancelAndMark(id, transfer.sessionId);
}

export function pauseAllTransfers() {
  const active = useTransferStore.getState().items.filter((candidate) => ["queued", "creating", "uploading"].includes(candidate.status));
  for (const transfer of active) pauseTransfer(transfer.id);
}

export function resumeAllTransfers() {
  const paused = useTransferStore.getState().items.filter((candidate) => candidate.status === "paused");
  for (const transfer of paused) patch(transfer.id, { status: "queued", error: null });
  if (paused.length) void pumpTransfers();
}

export function retryFailedTransfers() {
  const failed = useTransferStore.getState().items.filter((candidate) => candidate.status === "failed" && candidate.file);
  for (const transfer of failed) patch(transfer.id, { status: "queued", error: null, speedBytesPerSecond: 0 });
  if (failed.length) void pumpTransfers();
}

export function forgetTransfer(id: string) {
  const transfer = item(id);
  if (!transfer || !["completed", "cancelled"].includes(transfer.status)) return;
  useTransferStore.getState().removeTransfer(id);
}
