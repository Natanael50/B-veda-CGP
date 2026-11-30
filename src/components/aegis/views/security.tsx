"use client";

/* Centro de seguridad: sesiones, dispositivos, recomendaciones y estado general */
import { useCallback, useEffect, useState } from "react";
import { useAegis } from "../store";
import { api, showErrorToast } from "../api-client";
import { hasVaultKey } from "../crypto";
import { loadLocalPasswordAudit } from "../password-audit-client";
import type { PasswordAuditSummary } from "@/lib/password-audit";
import { timeAgo } from "@/lib/aegis";
import { SkeletonList, SectionTitle } from "../ui-shared";
import { PasswordAuditPanel } from "../password-audit-panel";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ShieldCheck, Monitor, Smartphone, Globe, AlertTriangle, KeyRound, LogOut,
  Lightbulb, Share2, DatabaseBackup, Fingerprint,
} from "lucide-react";
import { toast } from "sonner";

type SecurityData = {
  sessions: { id: string; device: string; location: string; createdAt: string; lastSeen: string; current: boolean; kind: string }[];
  alerts: { id: string; type: string; detail: string; createdAt: string }[];
  activeInvites: number;
  credentials: number;
  twoFactorEnabled: boolean;
  mfaRecoveryCodesRemaining: number;
  hasRecoveryPhrase: boolean;
  lastBackup: string | null;
  securityScore: number;
};

export default function SecurityView() {
  const { user, refreshKey, bumpRefresh, setView, locked, setPasswordsTargetId } = useAegis();
  const [data, setData] = useState<SecurityData | null>(null);
  const [loading, setLoading] = useState(true);
  const [passwordAudit, setPasswordAudit] = useState<PasswordAuditSummary | null>(null);
  const [passwordAuditStatus, setPasswordAuditStatus] = useState<"locked" | "loading" | "ready" | "error">("locked");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<SecurityData>("/api/security"));
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  useEffect(() => {
    if (!user || locked || !hasVaultKey(user.id)) {
      setPasswordAudit(null);
      setPasswordAuditStatus("locked");
      return;
    }
    const controller = new AbortController();
    setPasswordAudit(null);
    setPasswordAuditStatus("loading");
    loadLocalPasswordAudit(controller.signal)
      .then((summary) => {
        if (!controller.signal.aborted) {
          setPasswordAudit(summary);
          setPasswordAuditStatus("ready");
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setPasswordAudit(null);
        setPasswordAuditStatus("error");
        showErrorToast(error);
      });
    return () => controller.abort();
  }, [user?.id, locked, refreshKey]);

  function openCredentialInManager(credentialId: string) {
    setPasswordsTargetId(credentialId);
    setView("passwords");
  }

  async function revokeSession(id: string, current = false) {
    if (current && !confirm("¿Cerrar tu sesión actual?")) return;
    try {
      await api("/api/security", { method: "POST", body: JSON.stringify({ action: "revoke-session", id }) });
      toast.success(current ? "Sesión cerrada" : "Sesión cerrada remotamente");
      bumpRefresh();
      if (current) window.location.reload();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function revokeOthers() {
    if (!confirm("¿Cerrar todas las demás sesiones?")) return;
    try {
      await api("/api/security", { method: "POST", body: JSON.stringify({ action: "revoke-others" }) });
      toast.success("Todas las demás sesiones fueron cerradas");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  const scoreColor = "var(--av-primary)";

  return (
    <div className="space-y-5">
      <SectionTitle title="Centro de seguridad" subtitle="Revisa y gestiona la seguridad de tu cuenta y dispositivos" />

      {loading ? (
        <SkeletonList rows={6} />
      ) : data && (
        <>
          {/* Estado general */}
          <div className="rounded-2xl border bg-card p-5 flex flex-wrap items-center gap-5 av-fade-up">
            <div className="relative w-20 h-20 shrink-0">
              <svg viewBox="0 0 36 36" className="w-20 h-20 -rotate-90">
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="color-mix(in srgb, currentColor 12%, transparent)" strokeWidth="4" style={{ color: scoreColor }} />
                <circle cx="18" cy="18" r="15.5" fill="none" stroke={scoreColor} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(data.securityScore / 100) * 97.4} 97.4`} />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center flex-col">
                <span className="text-xl font-bold" style={{ color: scoreColor }}>{data.securityScore}</span>
              </div>
            </div>
            <div className="flex-1 min-w-52">
              <h2 className="font-bold text-lg">Indicador de configuración de seguridad</h2>
              <p className="text-sm text-muted-foreground">
                Puntuación orientativa basada en la configuración de la cuenta; no es una evaluación de riesgo ni una auditoría profesional.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
            <p className="font-medium">Protección de acceso y cifrado son cosas distintas</p>
            <p className="mt-1">El PIN de una nota controla el acceso a su contenido, pero no lo cifra en reposo: el contenido de las notas se almacena sin cifrar en SQLite.</p>
          </div>

          <PasswordAuditPanel
            status={passwordAuditStatus}
            summary={passwordAudit}
            onOpenCredential={openCredentialInManager}
            onUnlockManager={() => setView("passwords")}
          />

          {/* Recomendaciones */}
          <div className="rounded-2xl border bg-card p-5 space-y-3 av-fade-up">
            <h3 className="font-semibold flex items-center gap-2"><Lightbulb className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Recomendaciones</h3>
            {[
              { done: data.twoFactorEnabled, title: "Activar autenticación de dos factores (2FA)", desc: "Añade un segundo factor con tu app autenticadora.", action: "Configurar", go: () => setView("settings") },
              { done: data.hasRecoveryPhrase, title: "Generar frase de recuperación (12 palabras)", desc: "Te permite recuperar el acceso si pierdes tu contraseña.", action: "Generar", go: () => setView("settings") },
              { done: data.lastBackup !== null, title: "Crear una copia de seguridad", desc: "Descarga una copia de tus metadatos y notas.", action: "Crear", go: () => setView("settings") },
              { done: data.activeInvites === 0, title: `Revisar códigos de invitación (${data.activeInvites} activos)`, desc: "Revisa su vigencia y revoca los códigos que ya no necesites.", action: "Revisar", go: () => setView("shared") },
              ...(data.twoFactorEnabled && data.mfaRecoveryCodesRemaining <= 2 ? [{ done: false, title: "Revisar los códigos de recuperación de 2FA", desc: `Quedan ${data.mfaRecoveryCodesRemaining}. Genera un conjunto nuevo desde Ajustes > Seguridad; reemplazará los anteriores.`, action: "Revisar", go: () => setView("settings") }] : []),
            ].map((r) => (
              <div key={r.title} className="flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-2.5">
                <span className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${r.done ? "bg-emerald-500" : "bg-amber-400"}`}>
                  <svg viewBox="0 0 12 12" className="w-3 h-3" fill="none" stroke="white" strokeWidth="2">{r.done ? <path d="m2 6 3 3 5-6" /> : <path d="M6 2v4l2.5 1.5" />}</svg>
                </span>
                <div className="flex-1 min-w-52">
                  <p className="text-sm font-medium">{r.title}</p>
                  <p className="text-xs text-muted-foreground">{r.desc}</p>
                </div>
                {!r.done && <Button size="sm" variant="outline" onClick={r.go}>{r.action}</Button>}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Sesiones y dispositivos */}
            <div className="rounded-2xl border bg-card p-5 av-fade-up">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold flex items-center gap-2"><Monitor className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Sesiones activas</h3>
                {data.sessions.length > 1 && <button className="text-xs font-medium hover:underline" style={{ color: "var(--av-primary)" }} onClick={revokeOthers}>Cerrar las demás</button>}
              </div>
              <ul className="space-y-2.5">
                {data.sessions.map((s) => (
                  <li key={s.id} className="flex items-center gap-3 rounded-xl border px-3.5 py-2.5">
                    {s.device.toLowerCase().includes("iphone") || s.device.toLowerCase().includes("android") || s.device.toLowerCase().includes("ios") ? <Smartphone className="w-4 h-4 shrink-0" /> : <Monitor className="w-4 h-4 shrink-0" style={{ color: "var(--av-primary)" }} />}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{s.device} {s.kind === "INVITE" && <Badge variant="outline" className="text-[9px] ml-1">invitación</Badge>}</p>
                      <p className="text-xs text-muted-foreground">{s.location} · visto {timeAgo(s.lastSeen)}</p>
                    </div>
                    {s.current ? (
                      <Badge variant="secondary">Sesión actual</Badge>
                    ) : (
                      <Button size="sm" variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => revokeSession(s.id)}>Cerrar</Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>

            {/* Alertas */}
            <div className="rounded-2xl border bg-card p-5 av-fade-up" style={{ animationDelay: "60ms" }}>
              <h3 className="font-semibold flex items-center gap-2 mb-3"><AlertTriangle className="w-4 h-4 text-amber-500" /> Alertas y eventos recientes</h3>
              {data.alerts.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">No se detectaron alertas de seguridad recientes</p>
              ) : (
                <ul className="space-y-2">
                  {data.alerts.map((a) => (
                    <li key={a.id} className="flex gap-2.5 rounded-xl border px-3.5 py-2.5">
                      <span className="w-2 h-2 rounded-full bg-amber-400 mt-1.5 shrink-0" />
                      <div>
                        <p className="text-sm">{a.detail}</p>
                        <p className="text-xs text-muted-foreground">{timeAgo(a.createdAt)}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg border px-3 py-2.5 flex items-center gap-2"><KeyRound className="w-3.5 h-3.5" style={{ color: "var(--av-primary)" }} /> {data.credentials} credencial(es)</div>
                <div className="rounded-lg border px-3 py-2.5 flex items-center gap-2"><Share2 className="w-3.5 h-3.5" style={{ color: "var(--av-primary)" }} /> {data.activeInvites} código(s) activo(s)</div>
                <div className="rounded-lg border px-3 py-2.5 flex items-center gap-2"><DatabaseBackup className="w-3.5 h-3.5" style={{ color: "var(--av-primary)" }} /> {data.lastBackup ? `Respaldo ${timeAgo(data.lastBackup)}` : "Sin respaldos aún"}</div>
                <div className="rounded-lg border px-3 py-2.5 flex items-center gap-2"><Fingerprint className="w-3.5 h-3.5" style={{ color: "var(--av-primary)" }} /> {data.twoFactorEnabled ? "2FA activa" : "2FA desactivada"}</div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
