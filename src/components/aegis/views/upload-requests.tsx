"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Clipboard, FileUp, Inbox, Link2, LockKeyhole, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, showErrorToast } from "../api-client";
import { EmptyState, SectionTitle } from "../ui-shared";
import { formatBytes, timeAgo } from "@/lib/aegis";
import { toast } from "sonner";

type ReceivedItem = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  offset: number;
  status: string;
  createdAt: string;
};

type UploadRequestDTO = {
  id: string;
  label: string;
  maxFiles: number;
  maxBytes: number;
  usedFiles: number;
  usedBytes: number;
  reservedFiles: number;
  reservedBytes: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  items: ReceivedItem[];
};

type FolderChoice = { id: string; name: string; parentId: string | null; vaultId: string | null };

function requestState(request: UploadRequestDTO) {
  if (request.revokedAt) return "Revocada";
  if (Date.parse(request.expiresAt) <= Date.now()) return "Vencida";
  return "Activa";
}

export default function UploadRequestsView() {
  const [requests, setRequests] = useState<UploadRequestDTO[]>([]);
  const [folders, setFolders] = useState<FolderChoice[]>([]);
  const [selectedFolder, setSelectedFolder] = useState("personal-root");
  const [label, setLabel] = useState("");
  const [maxFiles, setMaxFiles] = useState("10");
  const [maxMiB, setMaxMiB] = useState("512");
  const [ttlHours, setTtlHours] = useState("72");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [shareUrl, setShareUrl] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [requestResult, folderResult] = await Promise.all([
        api<{ requests: UploadRequestDTO[] }>("/api/upload-requests"),
        api<{ folders: FolderChoice[] }>("/api/folders?all=1"),
      ]);
      setRequests(requestResult.requests);
      setFolders(folderResult.folders);
    } catch (error) {
      showErrorToast(error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function createRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setShareUrl("");
    try {
      const result = await api<{ request: UploadRequestDTO; token: string }>("/api/upload-requests", {
        method: "POST",
        body: JSON.stringify({
          label,
          maxFiles: Number(maxFiles),
          maxBytes: Number(maxMiB) * 1024 * 1024,
          ttlHours: Number(ttlHours),
        }),
      });
      setShareUrl(`${window.location.origin}/receive#${result.token}`);
      setLabel("");
      await load();
      toast.success("Solicitud creada. Copia el enlace y compártelo por tu cuenta.");
    } catch (error) {
      showErrorToast(error);
    } finally {
      setCreating(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success("Enlace copiado");
    } catch {
      toast.error("No se pudo copiar. Selecciona y copia el enlace manualmente.");
    }
  }

  async function revokeRequest(request: UploadRequestDTO) {
    if (request.revokedAt || !confirm("¿Revocar este enlace? Las cargas nuevas dejarán de aceptarse; lo que ya llegó seguirá en tu bandeja.")) return;
    try {
      await api(`/api/upload-requests/${request.id}`, { method: "DELETE" });
      toast.success("Enlace revocado");
      await load();
    } catch (error) {
      showErrorToast(error);
    }
  }

  async function reviewItem(item: ReceivedItem, action: "accept" | "decline") {
    setBusyItem(item.id);
    try {
      await api(`/api/upload-requests/items/${item.id}`, {
        method: "POST",
        body: JSON.stringify(action === "accept"
          ? { action, folderId: selectedFolder === "personal-root" ? null : selectedFolder }
          : { action }),
      });
      toast.success(action === "accept" ? `"${item.name}" se movió a tus archivos` : `"${item.name}" se rechazó`);
      await load();
    } catch (error) {
      showErrorToast(error);
    } finally {
      setBusyItem(null);
    }
  }

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Solicitudes para recibir archivos"
        subtitle="Crea un enlace temporal. Los archivos llegan a una bandeja privada y no entran a tu bóveda hasta que los aceptes."
        right={<Button variant="outline" className="min-h-10" onClick={() => void load()} disabled={loading}><RefreshCw className="mr-2 h-4 w-4" /> Actualizar</Button>}
      />

      <section className="rounded-2xl border bg-card p-4 sm:p-5" aria-labelledby="create-upload-request-title">
        <div className="mb-4 flex items-start gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Link2 className="h-5 w-5" /></div>
          <div>
            <h2 id="create-upload-request-title" className="text-sm font-semibold">Crear enlace temporal</h2>
            <p className="mt-1 text-xs text-muted-foreground">Sin correo ni notificaciones: tú decides dónde y con quién compartes el enlace.</p>
          </div>
        </div>
        <form onSubmit={createRequest} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="space-y-1.5 text-xs font-medium sm:col-span-2 xl:col-span-4">
            Nombre opcional
            <Input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="Ej. Documentos del proyecto" />
          </label>
          <label className="space-y-1.5 text-xs font-medium">
            Máximo de archivos (1–20)
            <Input type="number" min={1} max={20} step={1} value={maxFiles} onChange={(event) => setMaxFiles(event.target.value)} required />
          </label>
          <label className="space-y-1.5 text-xs font-medium">
            Tamaño total máximo
            <Select value={maxMiB} onValueChange={setMaxMiB}>
              <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="100">100 MiB</SelectItem>
                <SelectItem value="512">512 MiB</SelectItem>
                <SelectItem value="1024">1 GiB</SelectItem>
                <SelectItem value="2048">2 GiB</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="space-y-1.5 text-xs font-medium">
            Vence en horas (1–168)
            <Input type="number" min={1} max={168} step={1} value={ttlHours} onChange={(event) => setTtlHours(event.target.value)} required />
          </label>
          <div className="flex items-end">
            <Button type="submit" className="min-h-10 w-full" disabled={creating} style={{ background: "var(--av-accent)" }}>
              <FileUp className="mr-2 h-4 w-4" /> {creating ? "Creando…" : "Crear solicitud"}
            </Button>
          </div>
        </form>
        {shareUrl && (
          <div className="mt-4 rounded-xl border border-primary/20 bg-primary/5 p-3" role="status">
            <p className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="h-4 w-4 text-primary" /> Enlace listo para compartir</p>
            <p className="mt-1 text-xs text-muted-foreground">El código va después de # y no se envía al servidor al abrir la página. Guárdalo ahora: no volveremos a mostrar este enlace.</p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <Input readOnly value={shareUrl} aria-label="Enlace temporal para recibir archivos" onFocus={(event) => event.currentTarget.select()} />
              <Button type="button" variant="outline" className="min-h-10 shrink-0" onClick={() => void copyLink()}><Clipboard className="mr-2 h-4 w-4" /> Copiar enlace</Button>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-primary/15 bg-primary/5 p-3 text-xs text-muted-foreground" aria-label="Protección de solicitudes">
        <div className="flex items-start gap-2"><LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><p>El enlace solo permite subir archivos dentro de los topes que definiste. No permite ver tu nombre, listar archivos ni entrar a tus bóvedas. Tú inspeccionas, descargas, aceptas/mueves o rechazas cada archivo.</p></div>
      </section>

      <div className="flex items-center justify-between gap-3">
        <div><h2 className="text-sm font-semibold">Tus enlaces y bandeja</h2><p className="mt-1 text-xs text-muted-foreground">Los archivos pendientes siguen reservando espacio hasta que los aceptes o rechaces.</p></div>
      </div>
      {loading ? <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">Cargando solicitudes…</div> : requests.length === 0 ? (
        <EmptyState icon="inbox" title="Todavía no hay solicitudes" subtitle="Crea un enlace temporal arriba; los archivos recibidos aparecerán aquí para que los revises." />
      ) : (
        <div className="space-y-4">
          {requests.map((request) => {
            const state = requestState(request);
            const active = state === "Activa";
            return (
              <article key={request.id} className="rounded-2xl border bg-card p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-sm font-semibold">{request.label || "Solicitud de archivos"}</h3>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] ${active ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-border bg-muted text-muted-foreground"}`}>{state}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">Creada {timeAgo(request.createdAt)} · vence {new Date(request.expiresAt).toLocaleString("es-MX")}</p>
                    <p className="mt-1 text-xs text-muted-foreground">Recibidos {request.usedFiles}/{request.maxFiles} · {formatBytes(request.usedBytes)} de {formatBytes(request.maxBytes)} · En curso {request.reservedFiles}</p>
                  </div>
                  {active && <Button variant="outline" size="sm" className="min-h-10" onClick={() => void revokeRequest(request)}><X className="mr-1.5 h-4 w-4" /> Revocar</Button>}
                </div>

                {request.items.length > 0 ? (
                  <div className="mt-4 space-y-3 border-t pt-4">
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(13rem,20rem)] sm:items-end">
                      <div><h4 className="text-xs font-semibold">Pendientes de revisar ({request.items.length})</h4><p className="mt-1 text-[11px] text-muted-foreground">Elige dónde colocarlos al aceptarlos. Si seleccionas una carpeta de bóveda, debe estar desbloqueada.</p></div>
                      <Select value={selectedFolder} onValueChange={setSelectedFolder}>
                        <SelectTrigger className="h-10" aria-label="Destino para archivos aceptados"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="personal-root">Raíz de Mis archivos</SelectItem>
                          {folders.map((folder) => <SelectItem key={folder.id} value={folder.id}>{folder.vaultId ? "Bóveda · " : "Carpeta · "}{folder.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    {request.items.map((item) => (
                      <div key={item.id} className="rounded-xl border bg-background p-3">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-muted"><Inbox className="h-5 w-5 text-muted-foreground" /></div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium" title={item.name}>{item.name}</p>
                            <p className="mt-1 text-xs text-muted-foreground">{formatBytes(item.size)} · recibido {timeAgo(item.createdAt)}</p>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <a href={`/api/upload-requests/items/${item.id}/content`} className="inline-flex min-h-10 items-center rounded-lg border px-3 text-xs font-medium hover:bg-accent" target="_blank" rel="noreferrer">Descargar para revisar</a>
                              <Button size="sm" className="min-h-10" disabled={busyItem === item.id} onClick={() => void reviewItem(item, "accept")} style={{ background: "var(--av-accent)" }}><Check className="mr-1.5 h-4 w-4" /> Aceptar y mover</Button>
                              <Button size="sm" variant="outline" className="min-h-10 text-destructive" disabled={busyItem === item.id} onClick={() => void reviewItem(item, "decline")}><Trash2 className="mr-1.5 h-4 w-4" /> Rechazar</Button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-4 flex items-center gap-2 border-t pt-4 text-xs text-muted-foreground"><Inbox className="h-4 w-4" /> No hay archivos esperando revisión.</p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
