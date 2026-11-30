"use client";

/* Panel principal (dashboard) */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAegis } from "../store";
import { api, showErrorToast } from "../api-client";
import { formatBytes, timeAgo, PLANS } from "@/lib/aegis";
import { isReliableStorageSummary, storageUsagePercent } from "@/lib/storage-alerts";
import { FileIcon, AvatarInitials, SkeletonList } from "../ui-shared";
import { StorageAlertNotice } from "../storage-alert-notice";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Upload, FolderOpen, StickyNote, Vault, KeyRound, ShieldCheck, ArrowRight,
  Clock, HardDrive, Activity as ActivityIcon, Star, Share2, Zap, AlertTriangle,
} from "lucide-react";

type Overview = {
  storage: { used: number; limit: number };
  counts: { folders: number; vaults: number; notes: number; credentials: number; media: number; documents: number };
  recentFiles: { id: string; name: string; size: number; category: string; updatedAt: string; isFavorite: boolean }[];
  favoriteFiles: { id: string; name: string; size: number; category: string; updatedAt: string }[];
  activity: { id: string; type: string; detail: string; createdAt: string }[];
  invitesExpiring: { id: string; code: string; targetName: string; expiresAt: string }[];
  unreadNotifications: number;
};

export default function DashboardView() {
  const { user, setView, setUploadOpen, refreshKey } = useAegis();
  const [data, setData] = useState<Overview | null>(null);

  const load = useCallback(() => {
    api<Overview>("/api/overview").then(setData).catch((err) => showErrorToast(err));
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  const greeting = useMemo(() => {
    const h = new Date().getHours();
    const first = user?.name.split(" ")[0] ?? "";
    return h < 12 ? `¡Buenos días, ${first}!` : h < 19 ? `¡Buenas tardes, ${first}!` : `¡Buenas noches, ${first}!`;
  }, [user]);

  if (!user) return null;
  const storagePct = storageUsagePercent(data?.storage);
  const nextInviteExpiry = data?.invitesExpiring.reduce((earliest, invite) => Math.min(earliest, Date.parse(invite.expiresAt)), Infinity) ?? Infinity;

  return (
    <div className="space-y-6">
      {/* Bienvenida + acciones */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">{greeting} Bienvenido a AEGIS VAULT</h1>
          <p className="text-muted-foreground mt-1">Tu espacio digital. Bajo tu control.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setUploadOpen(true)} style={{ background: "var(--av-accent)" }}><Upload className="w-4 h-4 mr-1" /> Subir archivo</Button>
          <Button variant="outline" onClick={() => setView("files")}><FolderOpen className="w-4 h-4 mr-1" /> Archivos</Button>
          <Button variant="outline" onClick={() => setView("notes")}><StickyNote className="w-4 h-4 mr-1" /> Notas</Button>
          <Button variant="outline" onClick={() => setView("vaults")}><Vault className="w-4 h-4 mr-1" /> Bóvedas</Button>
          <Button variant="outline" onClick={() => setView("passwords")}><KeyRound className="w-4 h-4 mr-1" /> Contraseñas</Button>
        </div>
      </div>

      {!data ? (
        <SkeletonList rows={6} />
      ) : (
        <>
          {/* Aviso de códigos por caducar */}
          {data.invitesExpiring.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-900 px-4 py-3 flex items-start gap-2.5 av-fade-up">
              <AlertTriangle className="w-4 h-4 mt-0.5 text-amber-600 shrink-0" />
              <p className="text-sm text-amber-800 dark:text-amber-300">
                Hay {data.invitesExpiring.length} código(s) de invitación activo(s) en esta vista. {Number.isFinite(nextInviteExpiry) && <>El próximo vence el{" "}
                <strong>{new Date(nextInviteExpiry).toLocaleDateString("es-MX")}</strong>. </>}
                <button className="underline font-semibold" onClick={() => setView("shared")}>Revisar compartidos</button>
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {/* Almacenamiento */}
            <div className="av-card av-fade-up">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-semibold flex items-center gap-2"><HardDrive className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Uso de almacenamiento</h2>
              </div>
              <div className="flex items-center gap-4">
                <div className="relative w-24 h-24 shrink-0" aria-label={storagePct === null ? "Medición de almacenamiento no disponible" : `Almacenamiento usado ${storagePct}%`}>
                  <svg viewBox="0 0 36 36" className="w-24 h-24 -rotate-90">
                    <circle cx="18" cy="18" r="15.5" fill="none" stroke="color-mix(in srgb, var(--av-primary) 15%, transparent)" strokeWidth="5" />
                    <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--av-accent)" strokeWidth="5" strokeLinecap="round" strokeDasharray={`${((storagePct ?? 0) / 100) * 97.4} 97.4`} />
                  </svg>
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className="text-lg font-bold">{storagePct === null ? "—" : `${storagePct}%`}</span>
                  </div>
                </div>
                <div className="text-sm">
                  {isReliableStorageSummary(data.storage) ? (
                    <p className="text-muted-foreground"><strong className="text-foreground">{formatBytes(data.storage.used)}</strong> de {formatBytes(data.storage.limit)} usados</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">No hay una medición fiable disponible</p>
                  )}
                  <p className="text-xs text-muted-foreground mt-1">Plan {PLANS[user.plan as keyof typeof PLANS]?.label ?? user.plan}</p>
                  <button className="text-xs font-medium mt-2 hover:underline" style={{ color: "var(--av-primary)" }} onClick={() => setView("files")}>Gestionar almacenamiento →</button>
                </div>
              </div>
              <StorageAlertNotice storage={data.storage} thresholds={user.storageAlertThresholds} onManage={() => setView("files")} actionLabel="Revisar archivos" />
            </div>

            {/* Seguridad */}
            <div className="av-card av-fade-up" style={{ animationDelay: "60ms" }}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-semibold flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-emerald-500" /> Estado de seguridad</h2>
                <span className={`text-xs font-medium rounded-full px-2 py-0.5 ${user.twoFactorEnabled ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300" : "bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300"}`}>
                  {user.twoFactorEnabled ? "2FA activa" : "2FA desactivada"}
                </span>
              </div>
              <ul className="space-y-2 text-sm">
                <li className="flex items-center gap-2">
                  <span className="w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center"><svg viewBox="0 0 12 12" className="w-2.5 h-2.5" fill="none" stroke="white" strokeWidth="2"><path d="m2 6 3 3 5-6" /></svg></span>
                  Acceso a la cuenta mediante sesión autenticada
                </li>
                <li className="flex items-center gap-2">
                  <span className={`w-4 h-4 rounded-full flex items-center justify-center ${user.twoFactorEnabled ? "bg-emerald-500" : "bg-amber-400"}`}>
                    <svg viewBox="0 0 12 12" className="w-2.5 h-2.5" fill="none" stroke="white" strokeWidth="2">{user.twoFactorEnabled ? <path d="m2 6 3 3 5-6" /> : <path d="M6 2v5" />}</svg>
                  </span>
                  {user.twoFactorEnabled ? "Autenticación 2FA activada" : "2FA recomendada — actívala en ajustes"}
                </li>
                <li className="flex items-center gap-2">
                  <span className="w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center"><svg viewBox="0 0 12 12" className="w-2.5 h-2.5" fill="none" stroke="white" strokeWidth="2"><path d="m2 6 3 3 5-6" /></svg></span>
                  El PIN de notas protege el acceso, pero no cifra su contenido almacenado
                </li>
              </ul>
              <button className="mt-3 w-full text-sm font-medium rounded-lg border py-2 hover:bg-accent transition-colors flex items-center justify-center gap-1" style={{ color: "var(--av-primary)" }} onClick={() => setView("security")}>
                Ver centro de seguridad <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Accesos rápidos */}
            <div className="av-card av-fade-up" style={{ animationDelay: "120ms" }}>
              <h2 className="font-semibold flex items-center gap-2 mb-3"><Zap className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Accesos rápidos</h2>
              <div className="grid grid-cols-2 gap-2 text-sm">
                {[
                  { label: "Fotos y vídeos", count: data.counts.media, icon: Upload, v: "media" as const },
                  { label: "Documentos", count: data.counts.documents, icon: FolderOpen, v: "documents" as const },
                  { label: "Notas", count: data.counts.notes, icon: StickyNote, v: "notes" as const },
                  { label: "Bóvedas", count: data.counts.vaults, icon: Vault, v: "vaults" as const },
                  { label: "Contraseñas", count: data.counts.credentials, icon: KeyRound, v: "passwords" as const },
                ].map((q) => (
                  <button key={q.label} onClick={() => setView(q.v)} className="flex items-center gap-2 rounded-lg border px-3 py-2.5 hover:bg-accent transition-colors text-left">
                    <q.icon className="w-4 h-4 shrink-0" style={{ color: "var(--av-primary)" }} />
                    <span className="flex-1 min-w-0 truncate">{q.label}</span>
                    <span className="text-xs text-muted-foreground">{q.count}</span>
                  </button>
                ))}
                <button onClick={() => setView("shared")} className="flex items-center gap-2 rounded-lg border px-3 py-2.5 hover:bg-accent transition-colors text-left">
                  <Share2 className="w-4 h-4 shrink-0" style={{ color: "var(--av-primary)" }} /><span className="flex-1">Compartidos</span>
                </button>
                <button onClick={() => setView("favorites")} className="flex items-center gap-2 rounded-lg border px-3 py-2.5 hover:bg-accent transition-colors text-left">
                  <Star className="w-4 h-4 shrink-0" style={{ color: "var(--av-primary)" }} /><span className="flex-1">Favoritos</span>
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Archivos recientes */}
            <div className="lg:col-span-2 av-card av-fade-up">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-semibold">Archivos recientes</h2>
                <button className="text-sm font-medium hover:underline flex items-center gap-1" style={{ color: "var(--av-primary)" }} onClick={() => setView("recent")}>Ver todo <ArrowRight className="w-3.5 h-3.5" /></button>
              </div>
              {data.recentFiles.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">Aún no has subido archivos. ¡Empieza subiendo uno!</p>
              ) : (
                <ul className="space-y-1">
                  {data.recentFiles.map((f) => (
                    <li key={f.id} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-accent transition-colors">
                      <FileIcon category={f.category} size={22} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">{f.name}</p>
                        <p className="text-xs text-muted-foreground">{formatBytes(f.size)} · {timeAgo(f.updatedAt)}</p>
                      </div>
                      {f.isFavorite && <Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400" />}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Actividad reciente */}
            <div className="av-card av-fade-up" style={{ animationDelay: "60ms" }}>
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-semibold flex items-center gap-2"><ActivityIcon className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Actividad reciente</h2>
                <button className="text-sm font-medium hover:underline" style={{ color: "var(--av-primary)" }} onClick={() => setView("activity")}>Ver todo</button>
              </div>
              {data.activity.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">Sin actividad todavía</p>
              ) : (
                <ul className="space-y-3">
                  {data.activity.slice(0, 6).map((a) => (
                    <li key={a.id} className="flex gap-2.5">
                      <span className="w-2 h-2 rounded-full mt-1.5 shrink-0" style={{ background: "var(--av-accent)" }} />
                      <div className="min-w-0">
                        <p className="text-sm leading-snug">{a.detail}</p>
                        <p className="text-[11px] text-muted-foreground">{timeAgo(a.createdAt)}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
