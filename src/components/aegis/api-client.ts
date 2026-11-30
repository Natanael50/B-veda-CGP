"use client";

/* Cliente API tipado y ligero para AEGIS VAULT */
import { toast as sonnerToast } from "sonner";

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, data: Record<string, unknown>) {
    super(String(data.error ?? data.message ?? "Error inesperado"));
    this.status = status;
    this.data = data;
  }
}

export async function api<T = Record<string, unknown>>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data as Record<string, unknown>);
  return data as T;
}

export function showErrorToast(err: unknown) {
  const msg = err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Error inesperado";
  sonnerToast.error(msg);
}

/* Subida con progreso usando XHR */
export function uploadFile(url: string, formData: FormData, onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    if (signal) signal.addEventListener("abort", () => xhr.abort());
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    });
    xhr.addEventListener("load", () => {
      let data: Record<string, unknown> = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data));
    });
    xhr.addEventListener("error", () => reject(new ApiError(0, { error: "Error de red al subir" })));
    xhr.addEventListener("abort", () => reject(new ApiError(0, { error: "Subida cancelada" })));
    xhr.send(formData);
  });
}
