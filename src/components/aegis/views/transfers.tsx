"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, ArrowDownToLine, Check, CheckCircle2, CirclePause, CirclePlay,
  CircleX, Clock3, CloudUpload, FileClock, Files, Gauge, HardDrive, Loader2,
  RotateCcw, ShieldCheck, Trash2, Upload, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/aegis";
import { formatDuration, uploadPercent } from "@/lib/upload-ux";
import { EmptyState, SectionTitle } from "../ui-shared";
import { useAegis } from "../store";
import { useTransferStore, type TransferItem, type TransferStatus } from "../transfer-store";
import {
  cancelTransfer, forgetTransfer, keepDuplicate, pauseAllTransfers, pauseTransfer,
  refreshUploadPolicy, resumeAllTransfers, resumeTransfer, retryFailedTransfers, retryTransfer, skipDuplicate,
} from "../transfer-engine";

const STATUS_COPY: Record<TransferStatus, string> = {
  queued: "En cola",
  creating: "Preparando",
  uploading: "Subiendo",
  finalizing: "Verificando",
  paused: "En pausa",
  failed: "Requiere atención",
  duplicate: "Archivo repetido",
  cancelling: "Cancelando",
  cancelled: "Cancelada",
  completed: "Completada",
};

function statusStyle(status: TransferStatus) {
  if (status === "completed") return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300";
  if (status === "failed" || status === "duplicate") return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300";
  if (status === "paused" || status === "cancelled") return "border-border bg-muted text-muted-foreground";
  if (status === "finalizing") return "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300";
  return "border-primary/20 bg-primary/5 text-primary";
}

function statusIcon(status: TransferStatus) {
  if (status === "completed") return <CheckCircle2 className="h-3.5 w-3.5" />;
  if (status === "failed" || status === "duplicate") return <AlertTriangle className="h-3.5 w-3.5" />;
  if (status === "paused") return <CirclePause className="h-3.5 w-3.5" />;
  if (status === "finalizing" || status === "creating" || status === "cancelling" || status === "uploading") return <Loader2 className="h-3.5 w-3.5 animate-spin" />;
  if (status === "cancelled") return <X className="h-3.5 w-3.5" />;
  return <Clock3 className="h-3.5 w-3.5" />;
}

function timeLeft(expiresAt: string | null, now: number) {
  if (!expiresAt) return null;
  const seconds = Math.floor((Date.parse(expiresAt) - now) / 1000);
  if (!Number.isFinite(seconds)) return null;
  return seconds <= 0 ? "Sesión vencida" : `Sesión válida ${formatDuration(seconds)}`;
}

function TransferRow({ transfer, now }: { transfer: TransferItem; now: number }) {
  const percent = uploadPercent(transfer.currentBytes, transfer.size);
  const destination = transfer.vaultId ? "Bóveda seleccionada" : transfer.folderId ? "Carpeta seleccionada" : "Mis archivos";
  const location = transfer.folderPath ? `${destination} · ${transfer.folderPath}` : destination;
  const isBusy = ["creating", "uploading", "finalizing", "cancelling"].includes(transfer.status);
  const canPause = ["queued", "creating", "uploading"].includes(transfer.status);
  const canCancel = !["completed", "cancelled", "duplicate", "finalizing", "cancelling"].includes(transfer.status);
  const expiry = timeLeft(transfer.expiresAt, now);

  return (
    <article className="rounded-2xl border bg-card p-4 shadow-sm sm:p-5" aria-label={`Transferencia ${transfer.name}: ${STATUS_COPY[transfer.status]}`}>
      <div className="flex items-start gap-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in srgb, var(--av-primary) 9%, var(--av-surface))" }}>
          {transfer.status === "completed" ? <Check className="h-5 w-5 text-emerald-600" /> : <CloudUpload className="h-5 w-5" style={{ color: "var(--av-primary)" }} />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={transfer.name}>{transfer.name}</h2>
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${statusStyle(transfer.status)}`}>
              {statusIcon(transfer.status)} {STATUS_COPY[transfer.status]}
            </span>
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground" title={location}>{formatBytes(transfer.size)} <span aria-hidden="true">·</span> {location}</p>

          {transfer.status !== "cancelled" && transfer.status !== "queued" && (
            <div className="mt-3" aria-label={`Avance ${percent}%`}>
              <div className="mb-1.5 flex items-center justify-between gap-3 text-xs">
                <span className="tabular-nums text-muted-foreground">{formatBytes(transfer.currentBytes)} de {formatBytes(transfer.size)}</span>
                <span className="font-medium tabular-nums">{percent}%</span>
              </div>
              <Progress value={percent} className="h-2" />
            </div>
          )}

          {(transfer.status === "uploading" || transfer.status === "finalizing") && (
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              {transfer.speedBytesPerSecond > 0 && <span className="inline-flex items-center gap-1"><Gauge className="h-3 w-3" /> {formatBytes(transfer.speedBytesPerSecond)}/s</span>}
              {transfer.speedBytesPerSecond > 0 && transfer.status === "uploading" && <span>Falta {formatDuration((transfer.size - transfer.currentBytes) / transfer.speedBytesPerSecond)}</span>}
              {expiry && <span className="inline-flex items-center gap-1"><FileClock className="h-3 w-3" /> {expiry}</span>}
              {transfer.status === "finalizing" && <span>El servidor está verificando y guardando el archivo.</span>}
            </div>
          )}

          {transfer.error && (
            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
              <p className="font-semibold text-amber-950 dark:text-amber-200">{transfer.error.title}</p>
              <p className="mt-1 break-words text-xs text-amber-900/90 dark:text-amber-200/90">{transfer.error.detail}</p>
              <p className="mt-1.5 text-xs text-amber-800 dark:text-amber-300">{transfer.error.resolution}</p>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {canPause && transfer.status !== "queued" && (
              <Button size="sm" variant="outline" className="min-h-10 rounded-lg" onClick={() => pauseTransfer(transfer.id)} aria-label={`Pausar ${transfer.name}`}>
                <CirclePause className="mr-1.5 h-4 w-4" /> Pausar
              </Button>
            )}
            {transfer.status === "paused" && (
              <Button size="sm" variant="outline" className="min-h-10 rounded-lg" onClick={() => resumeTransfer(transfer.id)} aria-label={`Reanudar ${transfer.name}`}>
                <CirclePlay className="mr-1.5 h-4 w-4" /> Reanudar
              </Button>
            )}
            {transfer.status === "failed" && transfer.file && (
              <Button size="sm" variant="outline" className="min-h-10 rounded-lg" onClick={() => retryTransfer(transfer.id)}>
                <RotateCcw className="mr-1.5 h-4 w-4" /> Reintentar
              </Button>
            )}
            {transfer.status === "duplicate" && transfer.file && (
              <>
                <Button size="sm" variant="outline" className="min-h-10 rounded-lg" onClick={() => keepDuplicate(transfer.id)}>
                  <Files className="mr-1.5 h-4 w-4" /> Guardar también
                </Button>
                <Button size="sm" variant="ghost" className="min-h-10 rounded-lg text-muted-foreground" onClick={() => skipDuplicate(transfer.id)}>
                  <X className="mr-1.5 h-4 w-4" /> Omitir copia
                </Button>
              </>
            )}
            {canCancel && (
              <Button size="sm" variant="ghost" className="min-h-10 rounded-lg text-muted-foreground hover:text-destructive" onClick={() => cancelTransfer(transfer.id)}>
                <CircleX className="mr-1.5 h-4 w-4" /> Cancelar
              </Button>
            )}
            {transfer.status === "finalizing" && <span className="text-xs text-muted-foreground">No se puede cancelar mientras el servidor finaliza.</span>}
            {isBusy && <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">{STATUS_COPY[transfer.status]}…</span>}
            {(transfer.status === "completed" || transfer.status === "cancelled") && (
              <Button size="sm" variant="ghost" className="ml-auto min-h-10 rounded-lg text-muted-foreground" onClick={() => forgetTransfer(transfer.id)} aria-label={`Quitar ${transfer.name} del historial de esta pestaña`}>
                <Trash2 className="mr-1.5 h-4 w-4" /> Quitar
              </Button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

export default function TransfersView() {
  const { setUploadOpen } = useAegis();
  const transfers = useTransferStore((state) => state.items);
  const policy = useTransferStore((state) => state.policy);
  const policyError = useTransferStore((state) => state.policyError);
  const clearFinished = useTransferStore((state) => state.clearFinished);
  const [filter, setFilter] = useState<"all" | "active" | "attention" | "finished">("all");
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    void refreshUploadPolicy().catch(() => {});
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(interval);
  }, []);

  const counts = useMemo(() => ({
    active: transfers.filter((transfer) => ["queued", "creating", "uploading", "finalizing", "paused", "cancelling"].includes(transfer.status)).length,
    attention: transfers.filter((transfer) => transfer.status === "failed" || transfer.status === "duplicate").length,
    finished: transfers.filter((transfer) => transfer.status === "completed" || transfer.status === "cancelled").length,
  }), [transfers]);

  const visible = useMemo(() => {
    const filtered = transfers.filter((transfer) => {
      if (filter === "active") return ["queued", "creating", "uploading", "finalizing", "paused", "cancelling"].includes(transfer.status);
      if (filter === "attention") return transfer.status === "failed" || transfer.status === "duplicate";
      if (filter === "finished") return transfer.status === "completed" || transfer.status === "cancelled";
      return true;
    });
    return [...filtered].sort((a, b) => b.createdAt - a.createdAt);
  }, [transfers, filter]);

  const storage = policy?.storage;
  const storagePercent = storage?.limitBytes ? Math.min(100, Math.round(((storage.usedBytes + storage.reservedBytes) / storage.limitBytes) * 100)) : 0;
  const canPauseAny = transfers.some((transfer) => ["queued", "creating", "uploading"].includes(transfer.status));
  const canResumeAny = transfers.some((transfer) => transfer.status === "paused");
  const canRetryAny = transfers.some((transfer) => transfer.status === "failed" && transfer.file);

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Centro de transferencias"
        subtitle="Sigue cada carga, reanúdala o revisa lo que necesita atención."
        right={<Button className="min-h-10 rounded-xl" onClick={() => setUploadOpen(true)} style={{ background: "var(--av-accent)" }}><Upload className="mr-1.5 h-4 w-4" /> Añadir archivos</Button>}
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border bg-card p-4">
          <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><ArrowDownToLine className="h-4 w-4" /> Transferencias activas</p>
          <p className="mt-2 text-2xl font-bold tabular-nums">{counts.active}</p>
          <p className="mt-1 text-xs text-muted-foreground">Incluye la cola y las cargas pausadas</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><AlertTriangle className="h-4 w-4" /> Requieren atención</p>
          <p className="mt-2 text-2xl font-bold tabular-nums">{counts.attention}</p>
          <p className="mt-1 text-xs text-muted-foreground">Errores y archivos repetidos</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><HardDrive className="h-4 w-4" /> Disponible en tu cuenta</p>
          <p className="mt-2 text-2xl font-bold tabular-nums">{storage ? formatBytes(storage.availableBytes) : "—"}</p>
          <p className="mt-1 text-xs text-muted-foreground">Las reservas de cargas activas ya se descuentan</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><ShieldCheck className="h-4 w-4" /> Límite por archivo</p>
          <p className="mt-2 text-2xl font-bold tabular-nums">{policy ? formatBytes(policy.resumableMaxFileBytes) : "—"}</p>
          <p className="mt-1 text-xs text-muted-foreground">{policy ? `Fragmentos de hasta ${formatBytes(policy.chunkMaxBytes)}` : "Consultando política del servidor…"}</p>
        </div>
      </div>

      {storage && (
        <section className="rounded-2xl border bg-card p-4 sm:p-5" aria-label="Uso de almacenamiento">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Cuota de almacenamiento</h2>
              <p className="mt-1 text-xs text-muted-foreground">{formatBytes(storage.usedBytes)} usados · {formatBytes(storage.reservedBytes)} reservados · {formatBytes(storage.limitBytes)} totales</p>
            </div>
            <span className="text-xs font-medium tabular-nums">{storagePercent}% ocupado</span>
          </div>
          <Progress value={storagePercent} className="mt-3 h-2" />
          <p className="mt-2 text-[11px] text-muted-foreground">El límite total de tu cuenta no cambia; esta mejora aumenta el máximo por archivo.</p>
        </section>
      )}

      {policyError && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="status">
          No se pudo consultar la política del servidor: {policyError}. Las cargas nuevas volverán a validarla antes de iniciar.
          <Button variant="link" className="h-auto p-0 pl-2 text-current" onClick={() => void refreshUploadPolicy().catch(() => {})}>Volver a consultar</Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar transferencias">
          {([
            ["all", `Todas (${transfers.length})`],
            ["active", `Activas (${counts.active})`],
            ["attention", `Atención (${counts.attention})`],
            ["finished", `Finalizadas (${counts.finished})`],
          ] as const).map(([value, label]) => (
            <button key={value} onClick={() => setFilter(value)} aria-pressed={filter === value} className={`min-h-10 rounded-lg px-3 text-xs font-medium transition-colors ${filter === value ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          {canPauseAny && <Button size="sm" variant="outline" className="min-h-10" onClick={pauseAllTransfers}><CirclePause className="mr-1.5 h-4 w-4" /> Pausar cola</Button>}
          {canResumeAny && <Button size="sm" variant="outline" className="min-h-10" onClick={resumeAllTransfers}><CirclePlay className="mr-1.5 h-4 w-4" /> Reanudar pausadas</Button>}
          {canRetryAny && <Button size="sm" variant="outline" className="min-h-10" onClick={retryFailedTransfers}><RotateCcw className="mr-1.5 h-4 w-4" /> Reintentar errores</Button>}
          {counts.finished > 0 && <Button size="sm" variant="ghost" className="min-h-10" onClick={clearFinished}><Trash2 className="mr-1.5 h-4 w-4" /> Limpiar finalizadas</Button>}
        </div>
      </div>

      {visible.length > 0 ? (
        <div className="space-y-3">
          {visible.map((transfer) => <TransferRow key={transfer.id} transfer={transfer} now={now} />)}
        </div>
      ) : (
        <EmptyState
          icon={filter === "attention" ? "search" : "inbox"}
          title={filter === "all" ? "Aún no hay transferencias" : "No hay transferencias en esta sección"}
          subtitle={filter === "all" ? "Añade uno o varios archivos. Las cargas de hasta 512 MiB se envían en fragmentos reanudables." : "Cuando haya una transferencia aquí, aparecerá con su avance y las acciones disponibles."}
          action={filter === "all" ? <Button className="min-h-10 rounded-xl" onClick={() => setUploadOpen(true)} style={{ background: "var(--av-accent)" }}><Upload className="mr-1.5 h-4 w-4" /> Añadir archivos</Button> : undefined}
        />
      )}

      <div className="flex items-start gap-2 rounded-xl border border-primary/15 bg-primary/5 p-3 text-xs text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--av-primary)" }} />
        <p>Por privacidad, los archivos y el estado de la cola se conservan en la memoria de esta pestaña. Si la cierras o recargas, el API actual no permite listar sesiones anteriores para recuperarlas. Cada sesión del servidor vence a las 24 horas.</p>
      </div>
    </div>
  );
}
