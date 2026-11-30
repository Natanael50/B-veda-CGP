"use client";

import { AlertTriangle, ArrowRight, CheckCircle2, KeyRound, LoaderCircle, LockKeyhole, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { PasswordAuditSummary } from "@/lib/password-audit";

type AuditStatus = "locked" | "loading" | "ready" | "error";

type Props = {
  status: AuditStatus;
  summary: PasswordAuditSummary | null;
  onOpenCredential: (credentialId: string) => void;
  onUnlockManager: () => void;
};

export function PasswordAuditPanel({ status, summary, onOpenCredential, onUnlockManager }: Props) {
  return (
    <section className="rounded-2xl border bg-card p-5 space-y-4 av-fade-up" aria-labelledby="password-audit-title">
      <div className="flex flex-wrap items-start gap-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
          <ShieldCheck className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="password-audit-title" className="font-semibold">Revisión local de contraseñas</h3>
            <Badge variant="outline" className="text-[10px]">Solo en este dispositivo</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Busca claves débiles o reutilizadas con el descifrado local. El análisis no envía ni guarda contraseñas en claro.
          </p>
        </div>
      </div>

      <div className="rounded-xl border bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
        Se revisan únicamente las credenciales accesibles en esta sesión; las que estén en bóvedas cerradas o sin acceso no se incluyen.
      </div>

      {status === "locked" && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-3">
          <LockKeyhole className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <p className="flex-1 text-sm text-muted-foreground">Desbloquea el gestor para ejecutar el análisis local.</p>
          <Button size="sm" variant="outline" onClick={onUnlockManager}>Desbloquear gestor <ArrowRight className="ml-1 h-3.5 w-3.5" /></Button>
        </div>
      )}

      {status === "loading" && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status" aria-live="polite">
          <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> Descifrando y revisando en este dispositivo…
        </p>
      )}

      {status === "error" && (
        <p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-300" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" /> No se pudo completar la revisión. Vuelve a intentarlo desde aquí más tarde.
        </p>
      )}

      {status === "ready" && summary && (
        <div className="space-y-3" aria-live="polite">
          {summary.checkedCount === 0 && summary.unreadableCount === 0 ? (
            <p className="text-sm text-muted-foreground">No hay credenciales accesibles para revisar.</p>
          ) : null}

          {summary.findings.length > 0 && (
            <>
              <div className="flex items-center justify-between gap-2 text-sm">
                <p className="font-medium">{summary.findings.length} credencial(es) con recomendaciones</p>
                <span className="text-xs text-muted-foreground">{summary.checkedCount} revisadas</span>
              </div>
              <ul className="space-y-2" aria-label="Credenciales con recomendaciones de seguridad">
                {summary.findings.map((finding) => (
                  <li key={finding.credentialId} className="flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-3">
                    <KeyRound className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{finding.serviceName || "Servicio sin nombre"}</p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {finding.weak && <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-300">Débil</Badge>}
                        {finding.reused && <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-300">Reutilizada</Badge>}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {finding.weak && finding.reused
                          ? "La fortaleza estimada es baja y esta clave aparece en más de un servicio. Usa una clave larga y distinta para cada cuenta."
                          : finding.weak
                            ? "La fortaleza estimada es baja. Cámbiala por una clave larga y difícil de adivinar."
                            : "Esta clave aparece en más de un servicio. Usa una distinta para cada cuenta."}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => onOpenCredential(finding.credentialId)}>
                      Abrir en gestor <ArrowRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}

          {summary.findings.length === 0 && summary.checkedCount > 0 && (
            <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              No se detectaron claves débiles o repetidas en las {summary.checkedCount} credenciales revisadas.
            </p>
          )}

          {summary.unreadableCount > 0 && (
            <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200" role="status">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {summary.unreadableCount} credencial(es) no se pudieron descifrar y no se clasificaron. No se consideran revisadas.
            </p>
          )}

          <p className="text-[11px] text-muted-foreground">La fortaleza es una estimación local, no una auditoría profesional.</p>
        </div>
      )}
    </section>
  );
}
