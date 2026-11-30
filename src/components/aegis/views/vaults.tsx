"use client";

/* Bóvedas: organización por contextos, colores, iconos, bloqueo con PIN */
import { useCallback, useEffect, useState } from "react";
import { useAegis } from "../store";
import { ApiError, api, showErrorToast } from "../api-client";
import { formatBytes, VAULT_ICONS } from "@/lib/aegis";
import { EmptyState, SkeletonList, SectionTitle } from "../ui-shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Plus, Lock, LockOpen, MoreVertical, Pencil, Trash2, FileText, StickyNote, KeyRound, Upload,
  User, GraduationCap, Briefcase, Home, Heart, Star, Shield, FolderHeart, Vault as VaultIcon,
} from "lucide-react";
import { toast } from "sonner";

type Vault = {
  id: string; name: string; description: string; icon: string; color: string;
  hasPin: boolean; locked: boolean; fileCount: number; usedBytes: number; noteCount: number; createdAt: string;
};

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  vault: VaultIcon, user: User, graduation: GraduationCap, briefcase: Briefcase,
  "folder-star": FolderHeart, "file-text": FileText, shield: Shield, home: Home, heart: Heart, star: Star,
};

const COLOR_OPTIONS = ["#315EFB", "#7656E8", "#159B78", "#B58A5A", "#EC4899", "#F97316", "#343A40", "#668BFF"];

export default function VaultsView() {
  const { user, refreshKey, bumpRefresh, setUploadOpen, setUploadVault, setActiveVault, setView } = useAegis();
  const [vaults, setVaults] = useState<Vault[]>([]);
  const [loading, setLoading] = useState(true);
  const [unlockedUntil, setUnlockedUntil] = useState<Record<string, number>>({});
  const [pinDialog, setPinDialog] = useState<{ vault: Vault; action: "open" | "upload" | "delete" } | null>(null);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<{ id?: string; name: string; description: string; icon: string; color: string; pin: string; unlockPin: string; hasPin: boolean; removePin: boolean } | null>(null);

  const isLocked = (vault: Vault) => vault.hasPin && (vault.locked || unlockedUntil[vault.id] === undefined || unlockedUntil[vault.id] <= Date.now());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ vaults: Vault[] }>("/api/vaults");
      setVaults(data.vaults);
      setUnlockedUntil((current) => Object.fromEntries(Object.entries(current).filter(([id, expiresAt]) => expiresAt > Date.now() && data.vaults.some((vault) => vault.id === id && !vault.locked))));
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setUnlockedUntil((current) => {
        if (Object.keys(current).length === 0) return current;
        const now = Date.now();
        const expiredIds = Object.entries(current).filter(([, expiresAt]) => expiresAt <= now).map(([id]) => id);
        const next = Object.fromEntries(Object.entries(current).filter(([, expiresAt]) => expiresAt > now));
        if (expiredIds.length) {
          const expired = new Set(expiredIds);
          setVaults((items) => items.map((vault) => expired.has(vault.id) ? { ...vault, locked: true, fileCount: 0, usedBytes: 0, noteCount: 0 } : vault));
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  function openNew() {
    setEditing({ name: "", description: "", icon: "vault", color: COLOR_OPTIONS[(vaults.length * 2) % COLOR_OPTIONS.length], pin: "", unlockPin: "", hasPin: false, removePin: false });
    setEditOpen(true);
  }

  function openEdit(v: Vault) {
    setEditing({ id: v.id, name: v.name, description: v.description, icon: v.icon, color: v.color, pin: "", unlockPin: "", hasPin: v.hasPin, removePin: false });
    setEditOpen(true);
  }

  async function save() {
    if (!editing || !editing.name.trim()) return;
    try {
      if (editing.pin && !/^\d{4,8}$/.test(editing.pin)) { showErrorToast(new Error("El PIN nuevo debe tener de 4 a 8 dígitos")); return; }
      const payload: Record<string, unknown> = { name: editing.name, description: editing.description, icon: editing.icon, color: editing.color };
      if (editing.id) payload.id = editing.id;
      if (editing.id && editing.hasPin) {
        if (!/^\d{4,12}$/.test(editing.unlockPin)) { showErrorToast(new Error("Escribe el PIN actual de 4 a 12 dígitos para guardar esta bóveda")); return; }
        payload.unlockPin = editing.unlockPin;
      }
      if (editing.removePin) payload.pin = null;
      else if (editing.pin) payload.pin = editing.pin;
      if (editing.id) {
        await api("/api/vaults", { method: "PATCH", body: JSON.stringify(payload) });
        toast.success("Bóveda actualizada");
      } else {
        await api("/api/vaults", { method: "POST", body: JSON.stringify(payload) });
        toast.success("Bóveda creada");
      }
      setEditOpen(false);
      setEditing(null);
      bumpRefresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 423 && err.data.error === "pin_incorrect") showErrorToast(new Error("El PIN actual no coincide; no se guardaron los cambios."));
      else if (err instanceof ApiError && err.status === 423 && err.data.error === "pin_locked") showErrorToast(new Error("El PIN está bloqueado temporalmente. Inténtalo de nuevo más tarde."));
      else showErrorToast(err);
    }
  }

  async function unlock() {
    if (!pinDialog) return;
    try {
      const result = await api<{ expiresAt: string }>("/api/vaults", { method: "PATCH", body: JSON.stringify({ id: pinDialog.vault.id, action: "unlock", pin }) });
      const expiresAt = Date.parse(result.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error("El servidor no devolvió una vigencia de acceso válida");
      setUnlockedUntil((prev) => ({ ...prev, [pinDialog.vault.id]: expiresAt }));
      setVaults((prev) => prev.map((vault) => vault.id === pinDialog.vault.id ? { ...vault, locked: false } : vault));
      const nextVault = pinDialog.vault;
      const refreshed = await api<{ vaults: Vault[] }>("/api/vaults");
      setVaults(refreshed.vaults);
      setPinDialog(null);
      setPin("");
      setPinError("");
      if (pinDialog.action === "open") {
        setActiveVault({ id: nextVault.id, name: nextVault.name, expiresAt: new Date(expiresAt).toISOString() });
        setView("files");
      } else if (pinDialog.action === "upload") {
        setUploadVault({ id: nextVault.id, name: nextVault.name, expiresAt: new Date(expiresAt).toISOString() });
        setUploadOpen(true);
      } else {
        await removeVault(nextVault.id, pin);
      }
      if (pinDialog.action !== "delete") toast.success(`Bóveda "${nextVault.name}" desbloqueada · acceso temporal`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) {
        if (err.data.error === "pin_incorrect") {
          const remaining = Number(err.data.attemptsRemaining);
          setPin("");
          setPinError(Number.isFinite(remaining) ? `PIN incorrecto. Quedan ${remaining} intentos.` : "PIN incorrecto. Inténtalo de nuevo.");
        } else if (err.data.error === "pin_locked") {
          const until = Date.parse(String(err.data.lockedUntil ?? ""));
          setPinError(Number.isFinite(until) ? `Por seguridad, esta bóveda está bloqueada hasta las ${new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : "Por seguridad, el PIN está bloqueado temporalmente.");
        } else {
          setPinError("El acceso temporal venció. Vuelve a escribir el PIN para desbloquear la bóveda.");
        }
      } else showErrorToast(err);
    }
  }

  async function removeVault(id: string, pin?: string) {
    await api("/api/vaults", { method: "DELETE", body: JSON.stringify({ id, ...(pin ? { pin } : {}) }) });
    toast.success("Bóveda eliminada");
    bumpRefresh();
  }

  async function deleteVault(v: Vault) {
    if (!confirm(`¿Eliminar la bóveda "${v.name}"? Sus archivos y notas no se borran, quedarán sin bóveda asignada.`)) return;
    try {
      if (isLocked(v)) {
        setPin("");
        setPinError("");
        setPinDialog({ vault: v, action: "delete" });
        return;
      }
      await removeVault(v.id);
    } catch (err) {
      showErrorToast(err);
    }
  }

  function openVault(v: Vault) {
    if (isLocked(v)) {
      setPin("");
      setPinError("");
      setPinDialog({ vault: v, action: "open" });
      return;
    }
    setActiveVault({ id: v.id, name: v.name, ...(unlockedUntil[v.id] ? { expiresAt: new Date(unlockedUntil[v.id]).toISOString() } : {}) });
    setView("files");
  }

  function uploadToVault(v: Vault) {
    if (isLocked(v)) {
      setPin("");
      setPinError("");
      setPinDialog({ vault: v, action: "upload" });
      return;
    }
    setUploadVault({ id: v.id, name: v.name, ...(unlockedUntil[v.id] ? { expiresAt: new Date(unlockedUntil[v.id]).toISOString() } : {}) });
    setUploadOpen(true);
  }

  const visibleTotals = vaults.reduce((total, vault) => isLocked(vault) ? total : {
    files: total.files + vault.fileCount,
    bytes: total.bytes + vault.usedBytes,
  }, { files: 0, bytes: 0 });

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Mis bóvedas"
        subtitle="Gestiona y protege tus espacios por contexto con organización independiente"
        right={<Button onClick={openNew} style={{ background: "var(--av-accent)" }}><Plus className="w-4 h-4 mr-1" /> Nueva bóveda</Button>}
      />

      {loading ? (
        <SkeletonList rows={6} />
      ) : vaults.length === 0 ? (
        <EmptyState
          title="Sin bóvedas"
          subtitle="Las bóvedas separan tu información por contextos: personal, trabajo, estudios..."
          action={<Button onClick={openNew} style={{ background: "var(--av-accent)" }}><Plus className="w-4 h-4 mr-1" /> Crear bóveda</Button>}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border bg-card/70 px-4 py-3 text-xs text-muted-foreground">
            <span>{vaults.length} {vaults.length === 1 ? "bóveda" : "bóvedas"} · {visibleTotals.files} archivos visibles · {formatBytes(visibleTotals.bytes)} visibles</span>
            <span>Los conteos de bóvedas cerradas se ocultan hasta desbloquearlas.</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {vaults.map((v) => {
              const Icon = ICON_MAP[v.icon] ?? VaultIcon;
              const lockedNow = isLocked(v);
              const remainingSeconds = unlockedUntil[v.id] ? Math.max(0, Math.ceil((unlockedUntil[v.id] - Date.now()) / 1000)) : 0;
              return (
                <div key={v.id} className="relative rounded-2xl border bg-card overflow-hidden hover:shadow-md transition-shadow av-fade-up">
                  <div className="h-2" style={{ background: v.color }} />
                  <div className="p-5">
                    <div className="absolute top-4 right-4">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className="p-1.5 rounded-lg hover:bg-accent" aria-label={`Opciones de ${v.name}`}><MoreVertical className="w-4 h-4" /></button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => openEdit(v)}><Pencil className="w-4 h-4 mr-2" /> Editar</DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem className="text-red-600" onClick={() => deleteVault(v)}><Trash2 className="w-4 h-4 mr-2" /> Eliminar</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <div className="flex flex-col items-center text-center">
                      <div className="w-14 h-14 rounded-2xl flex items-center justify-center mb-3" style={{ background: `color-mix(in srgb, ${v.color} 15%, transparent)` }}>
                        <Icon className="w-7 h-7" style={{ color: v.color }} />
                      </div>
                      <h3 className="font-bold text-base">{v.name}</h3>
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{v.description || "Sin descripción"}</p>
                    </div>
                    {lockedNow ? (
                      <div className="mt-4 rounded-xl bg-muted/60 px-3 py-3 text-center text-xs text-muted-foreground">
                        <Lock className="mx-auto mb-1 h-4 w-4" />
                        Los conteos y el almacenamiento se ocultan mientras está bloqueada.
                      </div>
                    ) : (
                      <>
                        <div className="mt-4 space-y-1.5 text-xs text-muted-foreground">
                          <p className="flex items-center gap-1.5"><FileText className="w-3.5 h-3.5" /> {v.fileCount} archivos</p>
                          <p className="flex items-center gap-1.5"><StickyNote className="w-3.5 h-3.5" /> {v.noteCount} notas</p>
                        </div>
                        <div className="mt-3">
                          <Progress value={Math.min(100, (v.usedBytes / Math.max(user?.storageLimit ?? 1, 1)) * 100)} className="h-1.5" />
                          <p className="text-[10px] text-muted-foreground mt-1">{formatBytes(v.usedBytes)}</p>
                        </div>
                        {v.hasPin && remainingSeconds > 0 && <p className="mt-2 text-[11px] text-emerald-700">Acceso temporal: {Math.floor(remainingSeconds / 60)}:{String(remainingSeconds % 60).padStart(2, "0")} restantes</p>}
                      </>
                    )}
                    <div className="mt-4 flex gap-2">
                      <Button className="min-w-0 flex-1" variant={lockedNow ? "outline" : "default"} style={lockedNow ? undefined : { background: v.color }} onClick={() => openVault(v)}>
                        {lockedNow ? <><Lock className="w-4 h-4 mr-1.5" /> Abrir con PIN</> : <><LockOpen className="w-4 h-4 mr-1.5" /> Abrir bóveda</>}
                      </Button>
                      <Button variant="outline" aria-label={`Subir archivo a ${v.name}`} title={`Subir archivo a ${v.name}`} onClick={() => uploadToVault(v)}>
                        <Upload className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Crear/editar bóveda */}
      <Dialog open={Boolean(editing)} onOpenChange={(b) => { if (!b) { setEditOpen(false); setEditing(null); } else setEditOpen(true); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{editing?.id ? "Editar bóveda" : "Nueva bóveda"}</DialogTitle></DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div>
                <Label>Nombre</Label>
                <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Ej. Trabajo" autoFocus />
              </div>
              <div>
                <Label>Descripción</Label>
                <Textarea value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} placeholder="¿Qué guardarás aquí?" rows={2} />
              </div>
              <div>
                <Label>Icono</Label>
                <div className="grid grid-cols-5 gap-1.5">
                  {VAULT_ICONS.map((ic) => {
                    const I = ICON_MAP[ic];
                    return (
                      <button key={ic} onClick={() => setEditing({ ...editing, icon: ic })}
                        className={`p-2.5 rounded-lg border flex items-center justify-center transition-colors ${editing.icon === ic ? "" : "hover:bg-accent"}`}
                        style={editing.icon === ic ? { borderColor: editing.color, background: `color-mix(in srgb, ${editing.color} 12%, transparent)` } : undefined}
                        aria-label={`Icono ${ic}`}>
                        <I className="w-5 h-5" style={{ color: editing.color }} />
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <Label>Color</Label>
                <div className="flex flex-wrap gap-2">
                  {COLOR_OPTIONS.map((c) => (
                    <button key={c} onClick={() => setEditing({ ...editing, color: c })}
                      className={`w-8 h-8 rounded-full border-2 transition-transform ${editing.color === c ? "scale-110" : ""}`}
                      style={{ background: c, borderColor: editing.color === c ? "var(--av-text)" : "transparent" }}
                      aria-label={`Color ${c}`} />
                  ))}
                </div>
              </div>
              {editing.id && editing.hasPin && (
                <div>
                  <Label htmlFor="vault-unlock-pin">PIN actual</Label>
                  <Input id="vault-unlock-pin" type="password" inputMode="numeric" autoComplete="current-password" value={editing.unlockPin} onChange={(e) => setEditing({ ...editing, unlockPin: e.target.value.replace(/\D/g, "") })} maxLength={8} placeholder="Escribe el PIN actual" />
                  <p className="text-[11px] text-muted-foreground mt-1">Se verifica antes de guardar cambios en esta bóveda.</p>
                </div>
              )}
              <div>
                <Label htmlFor="vault-new-pin">{editing.hasPin ? "Cambiar PIN (opcional)" : "PIN de bloqueo (opcional)"}</Label>
                <Input id="vault-new-pin" type="password" inputMode="numeric" autoComplete="new-password" value={editing.pin} onChange={(e) => setEditing({ ...editing, pin: e.target.value.replace(/\D/g, "") })} maxLength={8} disabled={editing.removePin} placeholder={editing.hasPin ? "Vacío para conservar el PIN" : "4–8 dígitos"} />
                {editing.id && editing.hasPin && (
                  <div className="mt-2 flex items-center gap-2">
                    <Checkbox id="vault-remove-pin" checked={editing.removePin} onCheckedChange={(checked) => setEditing({ ...editing, removePin: checked === true, pin: "" })} />
                    <Label htmlFor="vault-remove-pin" className="cursor-pointer text-xs font-normal">Quitar el PIN de esta bóveda</Label>
                  </div>
                )}
              </div>
              <Button className="w-full" onClick={save} style={{ background: "var(--av-accent)" }}>{editing.id ? "Guardar cambios" : "Crear bóveda"}</Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* PIN de bóveda */}
      <Dialog open={Boolean(pinDialog)} onOpenChange={(b) => { if (!b) { setPinDialog(null); setPin(""); setPinError(""); } }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Lock className="w-4 h-4" /> Bóveda protegida</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">"{pinDialog?.vault.name}" está bloqueada con PIN. {pinDialog?.action === "delete" ? "Verifica tu PIN para eliminarla." : "Escribe el PIN para continuar."}</p>
          <Label htmlFor="vault-pin">PIN de la bóveda</Label>
          <Input id="vault-pin" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} maxLength={8} autoFocus
            aria-describedby={pinError ? "vault-pin-error" : undefined}
            onKeyDown={(e) => { if (e.key === "Enter") unlock(); }} />
          {pinError && <p id="vault-pin-error" role="alert" className="text-sm text-destructive">{pinError}</p>}
          <Button className="mt-2" onClick={unlock} disabled={pin.length < 4} style={{ background: "var(--av-accent)" }}>{pinDialog?.action === "delete" ? "Verificar y eliminar" : "Desbloquear"}</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
