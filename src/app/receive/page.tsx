"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileUp, LockKeyhole, ShieldCheck, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/aegis";
import { RESUMABLE_UPLOAD_MAX_BYTES, UPLOAD_CHUNK_MAX_BYTES } from "@/lib/upload-policy";
import { AegisMark } from "@/components/aegis/logo";

type UploadState = { name: string; size: number; progress: number; status: "queued" | "uploading" | "done" | "failed"; message?: string };

function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}

export default function ReceiveFilesPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [token, setToken] = useState("");
  const [files, setFiles] = useState<UploadState[]>([]);
  const [busy, setBusy] = useState(false);
  const [pageError, setPageError] = useState("");

  useEffect(() => {
    const fragment = window.location.hash.slice(1);
    if (/^[A-Za-z0-9_-]{32,128}$/.test(fragment)) {
      setToken(fragment);
      window.history.replaceState(null, "", "/receive");
    } else {
      setPageError("Este enlace no tiene un código válido. Pide al propietario que te comparta uno nuevo.");
    }
  }, []);

  async function resumeOne(file: File, tokenValue: string, index: number, uploadId: string) {
    let offset = 0;
    while (offset < file.size) {
      const end = Math.min(offset + UPLOAD_CHUNK_MAX_BYTES, file.size);
      let response: Response;
      try {
        response = await fetch(`/api/upload-requests/receive/${uploadId}`, {
          method: "PATCH",
          headers: { ...bearer(tokenValue), "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" },
          body: file.slice(offset, end),
          cache: "no-store",
        });
      } catch {
        const head = await fetch(`/api/upload-requests/receive/${uploadId}`, { method: "HEAD", headers: bearer(tokenValue), cache: "no-store" }).catch(() => null);
        if (!head?.ok) throw new Error("Se perdió la conexión; vuelve a intentarlo mientras esta página siga abierta.");
        const confirmed = Number(head.headers.get("Upload-Offset"));
        if (!Number.isSafeInteger(confirmed) || confirmed < 0 || confirmed > file.size) throw new Error("El servidor devolvió un avance no válido.");
        offset = confirmed;
        continue;
      }
      if (response.status === 409) {
        const confirmed = Number(response.headers.get("Upload-Offset"));
        if (!Number.isSafeInteger(confirmed) || confirmed < 0 || confirmed > file.size) throw new Error("El avance de la carga cambió; vuelve a seleccionar el archivo.");
        offset = confirmed;
        continue;
      }
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(String(payload.error ?? "No se pudo recibir el archivo."));
      }
      const confirmed = Number(response.headers.get("Upload-Offset")) || (response.status === 201 ? file.size : end);
      offset = Math.max(end, confirmed);
      setFiles((current) => current.map((entry, itemIndex) => itemIndex === index ? { ...entry, progress: Math.min(100, Math.round((offset / file.size) * 100)) } : entry));
    }
  }

  async function uploadSelected(selected: FileList | File[]) {
    if (!token || busy) return;
    const selectedFiles = Array.from(selected);
    const validFiles = selectedFiles.filter((file) => file.size > 0 && file.size <= RESUMABLE_UPLOAD_MAX_BYTES);
    const invalidCount = selectedFiles.length - validFiles.length;
    if (invalidCount) setPageError(`${invalidCount} archivo(s) no se añadieron: cada archivo debe medir entre 1 byte y ${formatBytes(RESUMABLE_UPLOAD_MAX_BYTES)}.`);
    if (!validFiles.length) return;
    const firstIndex = files.length;
    setFiles((current) => [...current, ...validFiles.map((file) => ({ name: file.name, size: file.size, progress: 0, status: "queued" as const }))]);
    setBusy(true);
    setPageError("");
    try {
      for (let localIndex = 0; localIndex < validFiles.length; localIndex++) {
        const file = validFiles[localIndex];
        const index = firstIndex + localIndex;
        setFiles((current) => current.map((entry, itemIndex) => itemIndex === index ? { ...entry, status: "uploading", message: undefined } : entry));
        try {
          const start = await fetch("/api/upload-requests/receive", {
            method: "POST",
            headers: { ...bearer(token), "Content-Type": "application/json" },
            body: JSON.stringify({ name: file.name, size: file.size, mimeType: file.type || "application/octet-stream" }),
            cache: "no-store",
          });
          const startPayload = await start.json().catch(() => ({}));
          if (!start.ok) throw new Error(String(startPayload.error ?? "El enlace no acepta este archivo."));
          const uploadId = String(startPayload.upload?.id ?? "");
          if (!uploadId) throw new Error("El servidor no creó una sesión de recepción válida.");
          await resumeOne(file, token, index, uploadId);
          setFiles((current) => current.map((entry, itemIndex) => itemIndex === index ? { ...entry, progress: 100, status: "done", message: "Recibido. El propietario decidirá si lo acepta." } : entry));
        } catch (error) {
          const message = error instanceof Error ? error.message : "No se pudo recibir el archivo.";
          setFiles((current) => current.map((entry, itemIndex) => itemIndex === index ? { ...entry, status: "failed", message } : entry));
        }
      }
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <main className="min-h-screen px-4 py-10" style={{ background: "var(--av-bg)" }}>
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="flex items-center gap-3 rounded-2xl border bg-card p-4 shadow-sm">
          <AegisMark size={42} />
          <div><p className="text-xs font-semibold uppercase tracking-[0.15em] text-muted-foreground">AEGIS VAULT</p><h1 className="text-lg font-bold">Enviar archivos</h1></div>
        </header>

        <section className="rounded-2xl border bg-card p-5 sm:p-7">
          <div className="flex items-start gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><UploadCloud className="h-5 w-5" /></div>
            <div><h2 className="text-base font-semibold">Recepción temporal y privada</h2><p className="mt-1 text-sm text-muted-foreground">Tus archivos irán a una bandeja privada. La persona que creó el enlace deberá revisarlos y aceptarlos manualmente.</p></div>
          </div>

          {pageError && <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="alert">{pageError}</p>}
          {token ? (
            <>
              <div className="mt-5 rounded-xl border border-primary/15 bg-primary/5 p-3 text-xs text-muted-foreground">
                <p className="flex items-center gap-2 font-medium text-foreground"><LockKeyhole className="h-4 w-4 text-primary" /> Este enlace solo puede subir archivos</p>
                <p className="mt-1">No permite ver archivos, nombres ni bóvedas de la otra persona. El servidor valida vencimiento, cantidad y tamaño antes de guardar.</p>
              </div>
              <div className="mt-5 rounded-xl border-2 border-dashed p-7 text-center sm:p-10">
                <FileUp className="mx-auto h-9 w-9 text-primary" />
                <p className="mt-3 text-sm font-semibold">Selecciona uno o varios archivos</p>
                <p className="mt-1 text-xs text-muted-foreground">Máximo {formatBytes(RESUMABLE_UPLOAD_MAX_BYTES)} por archivo. Se envían en bloques de {formatBytes(UPLOAD_CHUNK_MAX_BYTES)}.</p>
                <Button type="button" className="mt-4 min-h-11" disabled={busy} onClick={() => inputRef.current?.click()} style={{ background: "var(--av-accent)" }}>{busy ? "Enviando…" : "Elegir archivos"}</Button>
                <input ref={inputRef} className="hidden" type="file" multiple onChange={(event) => { if (event.target.files) void uploadSelected(event.target.files); }} />
              </div>
            </>
          ) : (
            <div className="mt-5 rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">{pageError || "Comprobando enlace…"}</div>
          )}
        </section>

        {files.length > 0 && (
          <section className="space-y-3" aria-label="Estado de los archivos">
            {files.map((file, index) => (
              <article key={`${file.name}-${index}`} className="rounded-xl border bg-card p-4">
                <div className="flex items-start gap-3">
                  {file.status === "done" ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" /> : <FileUp className="mt-0.5 h-5 w-5 shrink-0 text-primary" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={file.name}>{file.name}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{formatBytes(file.size)} · {file.status === "done" ? "Recibido" : file.status === "failed" ? "No se completó" : "Enviando"}</p>
                    {file.status === "uploading" && <Progress value={file.progress} className="mt-3 h-2" />}
                    {file.message && <p className="mt-2 text-xs text-muted-foreground" role={file.status === "failed" ? "alert" : "status"}>{file.message}</p>}
                  </div>
                </div>
              </article>
            ))}
          </section>
        )}

        <p className="flex items-center justify-center gap-2 text-center text-xs text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Los archivos no se incorporan a la bóveda automáticamente.</p>
      </div>
    </main>
  );
}
