"use client";

/* Ajustes: cuenta, apariencia (temas), seguridad (2FA, contraseña), privacidad y datos */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAegis } from "../store";
import { api, showErrorToast } from "../api-client";
import { clearVaultKey, setVaultKey } from "../crypto";
import { THEME_PALETTES, PLANS, formatBytes } from "@/lib/aegis";
import { SectionTitle, AvatarInitials } from "../ui-shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import QRCode from "qrcode";
import {
  User, Palette, ShieldCheck, DatabaseBackup, Download, RefreshCw, Loader2, HardDrive,
  Lock, KeyRound, EyeOff, AlertTriangle, Check, Copy, Globe, Trash2, Paintbrush, Type,
} from "lucide-react";
import { toast } from "sonner";
import { DEFAULT_STORAGE_ALERT_THRESHOLDS, isReliableStorageSummary, STORAGE_ALERT_THRESHOLDS, storageUsagePercent, type StorageSummary } from "@/lib/storage-alerts";
import { StorageAlertNotice } from "../storage-alert-notice";

type Profile = {
  id: string; email: string; name: string; avatarColor: string; plan: string; storageLimit: number;
  storageAlertThresholds: number[];
  themePalette: string; themeMode: string; themeAccent: string; density: string; fontSize: string;
  animations: boolean; language: string; twoFactorEnabled: boolean; hasRecoveryPhrase: boolean; mfaRecoveryCodesRemaining: number; createdAt: string;
};

const ACCENT_PRESETS = ["#315EFB", "#7656E8", "#159B78", "#B58A5A", "#EC4899", "#F97316", "#0EA5A5", "#DC2626"];

export default function SettingsView() {
  const router = useRouter();
  const { setUser, setView, bumpRefresh } = useAegis();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [storageSummary, setStorageSummary] = useState<StorageSummary | null>(null);
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageAlertDraft, setStorageAlertDraft] = useState<number[] | null>(null);
  const [savingStorageAlerts, setSavingStorageAlerts] = useState(false);
  const [name, setName] = useState("");
  const [avatarColor, setAvatarColor] = useState("#315EFB");
  const [language, setLanguage] = useState("es");
  const [savingProfile, setSavingProfile] = useState(false);

  // seguridad
  const [currentPw, setCurrentPw] = useState("");
  const [nextPw, setNextPw] = useState("");
  const [twoFaDialog, setTwoFaDialog] = useState(false);
  const [twoFaSecret, setTwoFaSecret] = useState("");
  const [twoFaUri, setTwoFaUri] = useState("");
  const [twoFaQr, setTwoFaQr] = useState("");
  const [twoFaCode, setTwoFaCode] = useState("");
  const [disablePw, setDisablePw] = useState("");
  const [recovery, setRecovery] = useState("");
  const [mfaRecoveryPassword, setMfaRecoveryPassword] = useState("");
  const [mfaRecoveryTotp, setMfaRecoveryTotp] = useState("");
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState<string[]>([]);
  const [mfaRecoveryCodesOpen, setMfaRecoveryCodesOpen] = useState(false);
  const [generatingMfaRecoveryCodes, setGeneratingMfaRecoveryCodes] = useState(false);

  // eliminar cuenta
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePw, setDeletePw] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await api<{ user: Profile }>("/api/settings");
      setProfile(data.user);
      setName(data.user.name);
      setAvatarColor(data.user.avatarColor);
      setLanguage(data.user.language);
      setStorageAlertDraft(data.user.storageAlertThresholds);
      setUser(data.user);
      setStorageLoading(true);
      void api<{ storage: StorageSummary }>("/api/overview")
        .then((overview) => setStorageSummary(isReliableStorageSummary(overview.storage) ? overview.storage : null))
        .catch(() => setStorageSummary(null))
        .finally(() => setStorageLoading(false));
    } catch (err) {
      showErrorToast(err);
    }
  }, [setUser]);

  useEffect(() => { load(); }, [load]);

  async function saveProfile(extra: Record<string, unknown> = {}) {
    setSavingProfile(true);
    try {
      const res = await api<{ user: Profile }>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ name, avatarColor, language, ...extra }),
      });
      setProfile((prev) => (prev ? { ...prev, ...res.user } : prev));
      setUser((u) => (u ? { ...u, ...res.user } : u));
      toast.success("Ajustes guardados");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setSavingProfile(false);
    }
  }

  async function updateAppearance(patch: Record<string, string | boolean>) {
    try {
      const res = await api<{ user: Profile }>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) });
      setProfile((prev) => (prev ? { ...prev, ...res.user } : prev));
      setUser((u) => (u ? { ...u, ...res.user } : u));
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  function toggleStorageAlertThreshold(threshold: number) {
    setStorageAlertDraft((current) => {
      const selected = current ?? [...DEFAULT_STORAGE_ALERT_THRESHOLDS];
      return (selected.includes(threshold) ? selected.filter((value) => value !== threshold) : [...selected, threshold]).sort((a, b) => a - b);
    });
  }

  async function saveStorageAlerts() {
    if (!storageAlertDraft) return;
    setSavingStorageAlerts(true);
    try {
      const res = await api<{ user: { storageAlertThresholds: number[] } }>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ storageAlertThresholds: storageAlertDraft }),
      });
      setStorageAlertDraft(res.user.storageAlertThresholds);
      setProfile((prev) => prev ? { ...prev, storageAlertThresholds: res.user.storageAlertThresholds } : prev);
      setUser((current) => current ? { ...current, storageAlertThresholds: res.user.storageAlertThresholds } : current);
      toast.success("Avisos de almacenamiento guardados");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setSavingStorageAlerts(false);
    }
  }

  async function changePassword() {
    try {
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "change-password", current: currentPw, next: nextPw }) });
      toast.success("Contraseña actualizada");
      setCurrentPw("");
      setNextPw("");
      // Re-derivar clave local con la nueva contraseña
      if (profile) await setVaultKey(profile.id, nextPw);
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function start2FA() {
    try {
      const res = await api<{ secret: string; uri: string }>("/api/auth", { method: "POST", body: JSON.stringify({ action: "2fa-setup" }) });
      setTwoFaSecret(res.secret);
      setTwoFaUri(res.uri);
      const dataUrl = await QRCode.toDataURL(res.uri, { width: 200, margin: 1 });
      setTwoFaQr(dataUrl);
      setTwoFaDialog(true);
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function verify2FA() {
    try {
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "2fa-enable", code: twoFaCode }) });
      toast.success("2FA activada");
      setTwoFaDialog(false);
      setTwoFaCode("");
      load();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function disable2FA() {
    try {
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "2fa-disable", password: disablePw }) });
      toast.success("2FA desactivada");
      setDisablePw("");
      load();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function genRecovery() {
    if (profile?.hasRecoveryPhrase && !confirm("Generar una frase nueva reemplazará la anterior. La frase actual no se puede volver a consultar. ¿Continuar?")) return;
    try {
      const res = await api<{ phrase: string }>("/api/auth", { method: "POST", body: JSON.stringify({ action: "generate-recovery" }) });
      setRecovery(res.phrase);
      setProfile((current) => current ? { ...current, hasRecoveryPhrase: true } : current);
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function generateMfaRecoveryCodes() {
    if (profile && profile.mfaRecoveryCodesRemaining > 0 && !confirm("Esto reemplazará todos los códigos MFA actuales; dejarán de funcionar. ¿Continuar?")) return;
    setGeneratingMfaRecoveryCodes(true);
    try {
      const res = await api<{ codes: string[] }>("/api/auth", {
        method: "POST",
        body: JSON.stringify({ action: "generate-mfa-recovery-codes", password: mfaRecoveryPassword, totp: mfaRecoveryTotp }),
      });
      setMfaRecoveryCodes(res.codes);
      setProfile((current) => current ? { ...current, mfaRecoveryCodesRemaining: res.codes.length } : current);
      setMfaRecoveryCodesOpen(true);
      toast.success("Códigos MFA generados. Guárdalos ahora en un lugar seguro.");
    } catch (err) {
      showErrorToast(err);
    } finally {
      setMfaRecoveryPassword("");
      setMfaRecoveryTotp("");
      setGeneratingMfaRecoveryCodes(false);
    }
  }

  async function deleteAccount() {
    try {
      await api("/api/settings", { method: "DELETE", body: JSON.stringify({ password: deletePw }) });
      clearVaultKey();
      toast.success("Cuenta eliminada. Adiós.");
      router.refresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  if (!profile) return null;
  const currentPalette = THEME_PALETTES[profile.themePalette] ?? THEME_PALETTES.blue;
  const selectedStorageThresholds = storageAlertDraft ?? profile.storageAlertThresholds ?? [];
  const storagePercent = storageUsagePercent(storageSummary);
  const storageAlertsChanged = JSON.stringify([...selectedStorageThresholds].sort((a, b) => a - b)) !== JSON.stringify([...(profile.storageAlertThresholds ?? [])].sort((a, b) => a - b));

  return (
    <div className="space-y-6">
      <SectionTitle title="Ajustes" subtitle="Cuenta, apariencia, seguridad, privacidad y datos" />

      <Tabs defaultValue="cuenta" className="w-full">
        <TabsList className="w-full justify-start overflow-x-auto h-auto flex-nowrap">
          <TabsTrigger value="cuenta"><User className="w-4 h-4 mr-1" /> Cuenta</TabsTrigger>
          <TabsTrigger value="almacenamiento"><HardDrive className="w-4 h-4 mr-1" /> Almacenamiento</TabsTrigger>
          <TabsTrigger value="apariencia"><Palette className="w-4 h-4 mr-1" /> Apariencia</TabsTrigger>
          <TabsTrigger value="seguridad"><ShieldCheck className="w-4 h-4 mr-1" /> Seguridad</TabsTrigger>
          <TabsTrigger value="datos"><DatabaseBackup className="w-4 h-4 mr-1" /> Datos y privacidad</TabsTrigger>
        </TabsList>

        {/* ===== CUENTA ===== */}
        <TabsContent value="cuenta" className="space-y-4 mt-4">
          <div className="av-card space-y-4 max-w-xl">
            <div className="flex items-center gap-4">
              <AvatarInitials name={name || profile.name} color={avatarColor} size={56} />
              <div className="flex-1 min-w-0">
                <p className="font-semibold">{profile.email}</p>
                <p className="text-xs text-muted-foreground">Plan {PLANS[profile.plan as keyof typeof PLANS]?.label ?? profile.plan} · límite {formatBytes(profile.storageLimit)} · miembro desde {new Date(profile.createdAt).toLocaleDateString("es-MX")}</p>
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="s-name">Nombre</Label>
                <Input id="s-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div>
                <Label>Idioma</Label>
                <Select value={language} onValueChange={setLanguage}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="es">Español</SelectItem>
                    <SelectItem value="en">English (próximamente)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Color de avatar</Label>
              <div className="flex flex-wrap gap-2 mt-1.5">
                {ACCENT_PRESETS.map((c) => (
                  <button key={c} onClick={() => setAvatarColor(c)} className={`w-7 h-7 rounded-full border-2 transition-transform ${avatarColor === c ? "scale-110" : ""}`}
                    style={{ background: c, borderColor: avatarColor === c ? "var(--av-text)" : "transparent" }} aria-label={`Color ${c}`} />
                ))}
              </div>
            </div>
            <Button onClick={() => saveProfile()} disabled={savingProfile} style={{ background: "var(--av-accent)" }}>
              {savingProfile ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <Check className="w-4 h-4 mr-1" />} Guardar cambios
            </Button>
          </div>
        </TabsContent>

        {/* ===== ALMACENAMIENTO ===== */}
        <TabsContent value="almacenamiento" className="space-y-4 mt-4">
          <div className="av-card space-y-4 max-w-2xl">
            <div>
              <h3 className="font-semibold flex items-center gap-2"><HardDrive className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Uso actual</h3>
              <p className="text-xs text-muted-foreground mt-1">La alerta se calcula solo con el uso y el límite reales de tu cuenta.</p>
            </div>
            {storageLoading ? (
              <p className="text-sm text-muted-foreground">Consultando almacenamiento…</p>
            ) : isReliableStorageSummary(storageSummary) ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span><strong>{formatBytes(storageSummary.used)}</strong> de {formatBytes(storageSummary.limit)} usados</span>
                  <span className="font-semibold">{storagePercent}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Uso de almacenamiento" aria-valuemin={0} aria-valuemax={100} aria-valuenow={storagePercent ?? 0}>
                  <div className="h-full rounded-full" style={{ width: `${storagePercent ?? 0}%`, background: "var(--av-accent)" }} />
                </div>
                <StorageAlertNotice storage={storageSummary} thresholds={selectedStorageThresholds} onManage={() => setView("files")} actionLabel="Revisar archivos" />
              </div>
            ) : (
              <p className="rounded-lg border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">No hay una medición fiable de cuota en este momento; no mostraremos avisos hasta poder calcularla.</p>
            )}
          </div>

          <div className="av-card space-y-4 max-w-2xl">
            <div>
              <h3 className="font-semibold">Avisos dentro de la app</h3>
              <p className="text-xs text-muted-foreground mt-1">Elige los porcentajes en los que quieres ver una recomendación. Puedes seleccionar varios o desactivarlos todos. No se envían correos ni notificaciones externas.</p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {STORAGE_ALERT_THRESHOLDS.map((threshold) => (
                <label key={threshold} htmlFor={`storage-alert-${threshold}`} className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm hover:bg-accent">
                  <Checkbox id={`storage-alert-${threshold}`} checked={selectedStorageThresholds.includes(threshold)} onCheckedChange={() => toggleStorageAlertThreshold(threshold)} />
                  <span>{threshold}% usado</span>
                </label>
              ))}
            </div>
            <Button onClick={saveStorageAlerts} disabled={savingStorageAlerts || !storageAlertsChanged} style={{ background: "var(--av-accent)" }}>
              {savingStorageAlerts ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <Check className="w-4 h-4 mr-1" />} Guardar avisos
            </Button>
          </div>
        </TabsContent>

        {/* ===== APARIENCIA ===== */}
        <TabsContent value="apariencia" className="space-y-4 mt-4">
          <div className="av-card space-y-5">
            <div>
              <h3 className="font-semibold mb-3 flex items-center gap-2"><Paintbrush className="w-4 h-4" /> Tema</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {Object.entries(THEME_PALETTES).map(([key, p]) => (
                  <button
                    key={key}
                    onClick={() => updateAppearance({ themePalette: key, themeAccent: "" })}
                    className={`rounded-xl border-2 p-3 text-left transition-all hover:shadow-sm ${profile.themePalette === key && !profile.themeAccent ? "" : "border-border"}`}
                    style={profile.themePalette === key && !profile.themeAccent ? { borderColor: p.primary } : undefined}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <span className="w-6 h-6 rounded-lg" style={{ background: p.primary }} />
                      <span className="w-6 h-6 rounded-lg border" style={{ background: p.bg }} />
                      <span className="w-6 h-6 rounded-lg border" style={{ background: p.surface }} />
                      {profile.themePalette === key && !profile.themeAccent && <Check className="w-4 h-4 ml-auto" style={{ color: p.primary }} />}
                    </div>
                    <p className="text-sm font-semibold">{p.name}</p>
                    <p className="text-[11px] text-muted-foreground">{key === "midnight" ? "Modo oscuro permanente" : "Tema claro"}</p>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold mb-2">Modo</h3>
              <div className="flex flex-wrap gap-2">
                {[
                  { v: "light", label: "Claro" },
                  { v: "dark", label: "Oscuro" },
                  { v: "auto", label: "Automático (según sistema)" },
                ].map((m) => (
                  <button key={m.v} onClick={() => updateAppearance({ themeMode: m.v })}
                    className={`rounded-lg border px-4 py-2 text-sm font-medium transition-colors ${profile.themeMode === m.v ? "text-primary-foreground" : "hover:bg-accent"}`}
                    style={profile.themeMode === m.v ? { background: "var(--av-accent)" } : undefined}>
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold mb-2">Color de acento personalizado</h3>
              <p className="text-xs text-muted-foreground mb-2">Sustituye el color principal del tema elegido. Vacío = usar el color del tema.</p>
              <div className="flex flex-wrap items-center gap-2">
                <button onClick={() => updateAppearance({ themeAccent: "" })}
                  className={`rounded-lg border px-3 py-2 text-sm ${!profile.themeAccent ? "font-semibold" : "hover:bg-accent"}`}>
                  Color del tema
                </button>
                {ACCENT_PRESETS.map((c) => (
                  <button key={c} onClick={() => updateAppearance({ themeAccent: c })}
                    className={`w-8 h-8 rounded-full border-2 transition-transform ${profile.themeAccent === c ? "scale-110" : ""}`}
                    style={{ background: c, borderColor: profile.themeAccent === c ? "var(--av-text)" : "transparent" }}
                    aria-label={`Acento ${c}`} />
                ))}
                <Popover>
                  <PopoverTrigger asChild>
                    <button className="rounded-lg border px-3 py-2 text-sm flex items-center gap-2 hover:bg-accent">
                      <span className="w-4 h-4 rounded-full border" style={{ background: profile.themeAccent || currentPalette.primary }} /> HEX
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-56">
                    <HexAccentInput current={profile.themeAccent} onApply={(hex) => updateAppearance({ themeAccent: hex })} />
                  </PopoverContent>
                </Popover>
              </div>
            </div>

            <div>
              <h3 className="font-semibold mb-2">Densidad visual</h3>
              <div className="flex gap-2">
                {[
                  { v: "comoda", label: "Cómoda" },
                  { v: "compacta", label: "Compacta" },
                ].map((d) => (
                  <button key={d.v} onClick={() => updateAppearance({ density: d.v })}
                    className={`rounded-lg border px-4 py-2 text-sm font-medium ${profile.density === d.v ? "text-primary-foreground" : "hover:bg-accent"}`}
                    style={profile.density === d.v ? { background: "var(--av-accent)" } : undefined}>
                    {d.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold mb-2 flex items-center gap-2"><Type className="w-4 h-4" /> Tamaño de fuente</h3>
              <div className="flex gap-2">
                {[
                  { v: "normal", label: "Normal" },
                  { v: "grande", label: "Grande" },
                  { v: "xgrande", label: "Muy grande" },
                ].map((f) => (
                  <button key={f.v} onClick={() => updateAppearance({ fontSize: f.v })}
                    className={`rounded-lg border px-4 py-2 text-sm font-medium ${profile.fontSize === f.v ? "text-primary-foreground" : "hover:bg-accent"}`}
                    style={profile.fontSize === f.v ? { background: "var(--av-accent)" } : undefined}>
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between max-w-sm">
              <div>
                <p className="text-sm font-medium">Animaciones decorativas</p>
                <p className="text-xs text-muted-foreground">Desactiva si prefieres una interfaz más estática</p>
              </div>
              <Switch checked={profile.animations} onCheckedChange={(v) => updateAppearance({ animations: v })} aria-label="Animaciones" />
            </div>

            <div className="flex flex-wrap gap-2 border-t pt-4">
              <Button variant="outline" onClick={() => {
                const theme = { palette: profile.themePalette, mode: profile.themeMode, accent: profile.themeAccent, density: profile.density, fontSize: profile.fontSize, animations: profile.animations };
                const blob = new Blob([JSON.stringify(theme, null, 2)], { type: "application/json" });
                const a = document.createElement("a");
                a.href = URL.createObjectURL(blob);
                a.download = "aegis-tema.json";
                a.click();
                toast.success("Tema exportado");
              }}>
                <Download className="w-4 h-4 mr-1" /> Exportar tema
              </Button>
              <label className="cursor-pointer rounded-lg border px-4 py-2 text-sm font-medium hover:bg-accent inline-flex items-center">
                <RefreshCw className="w-4 h-4 mr-1" /> Importar tema
                <input type="file" accept="application/json" className="hidden" onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  try {
                    const theme = JSON.parse(await file.text());
                    await updateAppearance({
                      themePalette: String(theme.palette ?? "blue"),
                      themeMode: String(theme.mode ?? "light"),
                      themeAccent: String(theme.accent ?? ""),
                      density: String(theme.density ?? "comoda"),
                      fontSize: String(theme.fontSize ?? "normal"),
                      animations: Boolean(theme.animations),
                    });
                    toast.success("Tema importado");
                  } catch {
                    showErrorToast(new Error("Archivo de tema inválido"));
                  }
                  e.target.value = "";
                }} />
              </label>
              <Button variant="ghost" onClick={() => updateAppearance({ themePalette: "blue", themeMode: "light", themeAccent: "", density: "comoda", fontSize: "normal", animations: true })}>
                Restaurar apariencia original
              </Button>
            </div>
          </div>
        </TabsContent>

        {/* ===== SEGURIDAD ===== */}
        <TabsContent value="seguridad" className="space-y-4 mt-4">
          <div className="av-card space-y-4 max-w-xl">
            <h3 className="font-semibold flex items-center gap-2"><KeyRound className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Cambiar contraseña</h3>
            <div>
              <Label>Contraseña actual</Label>
              <Input type="password" value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} autoComplete="current-password" />
            </div>
            <div>
              <Label>Nueva contraseña (mínimo 8 caracteres)</Label>
              <Input type="password" value={nextPw} onChange={(e) => setNextPw(e.target.value)} autoComplete="new-password" />
            </div>
            <Button onClick={changePassword} disabled={!currentPw || !nextPw} style={{ background: "var(--av-accent)" }}>Actualizar contraseña</Button>
          </div>

          <div className="av-card space-y-4 max-w-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-semibold">Autenticación de dos factores (2FA)</h3>
                <p className="text-xs text-muted-foreground">Código de 6 dígitos desde tu app autenticadora al iniciar sesión</p>
              </div>
              <Badge variant={profile.twoFactorEnabled ? "default" : "secondary"} className={profile.twoFactorEnabled ? "bg-emerald-500" : ""}>
                {profile.twoFactorEnabled ? "Activada" : "Desactivada"}
              </Badge>
            </div>
            {!profile.twoFactorEnabled ? (
              <Button onClick={start2FA} style={{ background: "var(--av-accent)" }}><ShieldCheck className="w-4 h-4 mr-1" /> Configurar 2FA</Button>
            ) : (
              <div className="space-y-2">
                <Input type="password" placeholder="Confirma tu contraseña para desactivar" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} />
                <Button variant="destructive" onClick={disable2FA} disabled={!disablePw}>Desactivar 2FA</Button>
              </div>
            )}
          </div>

          {profile.twoFactorEnabled && (
            <div className="av-card space-y-3 max-w-xl">
              <h3 className="font-semibold flex items-center gap-2"><ShieldCheck className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Códigos de recuperación de 2FA</h3>
              <p className="text-xs text-muted-foreground">
                Cada código se puede usar una sola vez si no tienes acceso a tu app autenticadora. Quedan {profile.mfaRecoveryCodesRemaining} de 10. Solo guardamos hashes: tú eres responsable de guardar los códigos cuando se muestren.
              </p>
              <div>
                <Label htmlFor="mfa-recovery-password">Confirma tu contraseña</Label>
                <Input id="mfa-recovery-password" type="password" autoComplete="current-password" value={mfaRecoveryPassword} onChange={(e) => setMfaRecoveryPassword(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="mfa-recovery-totp">Código actual de tu app autenticadora</Label>
                <Input id="mfa-recovery-totp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={mfaRecoveryTotp} onChange={(e) => setMfaRecoveryTotp(e.target.value.replace(/\D/g, ""))} className="font-mono tracking-widest" />
              </div>
              <Button variant="outline" onClick={generateMfaRecoveryCodes} disabled={generatingMfaRecoveryCodes || !mfaRecoveryPassword || mfaRecoveryTotp.length !== 6}>
                {generatingMfaRecoveryCodes ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-1" />}
                {profile.mfaRecoveryCodesRemaining > 0 ? "Reemplazar códigos" : "Generar códigos"}
              </Button>
            </div>
          )}

          <div className="av-card space-y-3 max-w-xl">
            <h3 className="font-semibold flex items-center gap-2"><Lock className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Frase de recuperación (12 palabras)</h3>
            <p className="text-xs text-muted-foreground">
              Se genera en el servidor y se muestra solo en esta respuesta. Guárdala fuera de la app: por seguridad, después no puede volver a consultarse desde Ajustes.
            </p>
            {profile.hasRecoveryPhrase && !recovery && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">Ya hay una frase registrada. No se muestra ni se envía desde esta pantalla.</p>}
            {!profile.hasRecoveryPhrase && !recovery && <Button variant="outline" onClick={genRecovery}>Generar frase de recuperación</Button>}
            {recovery && (
              <div className="space-y-2 rounded-xl border-2 p-3.5" style={{ borderColor: "var(--av-accent)" }}>
                <p className="text-xs font-semibold">Guárdala ahora: no volverá a aparecer después de salir de esta pantalla.</p>
                <div className="font-mono text-sm leading-relaxed">{recovery}</div>
                <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(recovery); toast.success("Frase copiada"); }}><Copy className="w-3.5 h-3.5 mr-1" /> Copiar frase</Button>
              </div>
            )}
            {profile.hasRecoveryPhrase && !recovery && <Button variant="outline" size="sm" onClick={genRecovery}><RefreshCw className="w-3.5 h-3.5 mr-1" /> Reemplazar frase</Button>}
          </div>
        </TabsContent>

        {/* ===== DATOS ===== */}
        <TabsContent value="datos" className="space-y-4 mt-4">
          <div className="av-card space-y-3 max-w-xl">
            <h3 className="font-semibold flex items-center gap-2"><Download className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Copia de seguridad y exportación</h3>
            <p className="text-xs text-muted-foreground">Descarga una copia JSON con tus metadatos, notas y credenciales (las contraseñas van cifradas). Última copia registrada se muestra en el centro de seguridad.</p>
            <div className="flex flex-wrap gap-2">
              <a href="/api/backup?mode=backup" className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium text-white" style={{ background: "var(--av-accent)" }}>
                <DatabaseBackup className="w-4 h-4" /> Crear copia de seguridad
              </a>
              <a href="/api/backup?mode=export" className="inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm font-medium hover:bg-accent">
                <Download className="w-4 h-4" /> Exportar mis datos
              </a>
            </div>
          </div>

          <div className="rounded-2xl border-2 border-red-200 dark:border-red-900 p-5 space-y-3 max-w-xl av-fade-up">
            <h3 className="font-semibold flex items-center gap-2 text-red-600"><AlertTriangle className="w-4 h-4" /> Zona de peligro</h3>
            <p className="text-xs text-muted-foreground">Eliminar tu cuenta borra permanentemente todos tus archivos, notas, bóvedas, credenciales y sesiones. Esta acción no se puede deshacer.</p>
            <Button variant="destructive" onClick={() => setDeleteOpen(true)}><Trash2 className="w-4 h-4 mr-1" /> Eliminar mi cuenta</Button>
          </div>
        </TabsContent>
      </Tabs>

      {/* Diálogo 2FA */}
      <Dialog open={twoFaDialog} onOpenChange={setTwoFaDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Configurar 2FA</DialogTitle>
            <DialogDescription>Escanea el código QR con tu app autenticadora (Google Authenticator, Authy, 1Password...) o escribe el secreto manualmente.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center gap-3">
            {twoFaQr && <img src={twoFaQr} alt="Código QR de 2FA" className="rounded-xl border" width={200} height={200} />}
            <button
              className="font-mono text-xs rounded-lg border px-3 py-1.5 hover:bg-accent flex items-center gap-1.5"
              onClick={async () => { try { await navigator.clipboard.writeText(twoFaSecret); toast.success("Secreto copiado"); } catch { /* noop */ } }}
            >
              <Copy className="w-3 h-3" /> {twoFaSecret}
            </button>
            <Input placeholder="Código de 6 dígitos" inputMode="numeric" maxLength={6} value={twoFaCode} onChange={(e) => setTwoFaCode(e.target.value.replace(/\D/g, ""))} className="text-center font-mono tracking-widest" />
            <Button className="w-full" onClick={verify2FA} disabled={twoFaCode.length !== 6} style={{ background: "var(--av-accent)" }}>Verificar y activar</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Códigos MFA: respuesta efímera, no se copia al portapapeles */}
      <Dialog open={mfaRecoveryCodesOpen} onOpenChange={(open) => {
        setMfaRecoveryCodesOpen(open);
        if (!open) setMfaRecoveryCodes([]);
      }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Guarda tus códigos de recuperación</DialogTitle>
            <DialogDescription>
              Se muestran una sola vez y no se han copiado automáticamente. Guárdalos fuera de AEGIS VAULT; cerrar esta ventana los quitará de la pantalla. Si los pierdes, puedes generar otro conjunto y estos quedarán invalidados.
            </DialogDescription>
          </DialogHeader>
          <ol className="grid grid-cols-1 sm:grid-cols-2 gap-2" aria-label="Códigos de recuperación de MFA">
            {mfaRecoveryCodes.map((code, index) => (
              <li key={`${index}-${code}`} className="rounded-lg border bg-muted/30 px-3 py-2 font-mono text-sm tracking-wide">
                <span className="mr-2 text-xs text-muted-foreground">{String(index + 1).padStart(2, "0")}</span>{code}
              </li>
            ))}
          </ol>
          <Button className="w-full" variant="outline" onClick={() => setMfaRecoveryCodesOpen(false)}>Cerrar y ocultar códigos</Button>
        </DialogContent>
      </Dialog>

      {/* Diálogo eliminar cuenta */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-600">Eliminar cuenta permanentemente</DialogTitle>
            <DialogDescription>Se borrarán todos tus archivos, notas, bóvedas, credenciales y sesiones. Escribe tu contraseña para confirmar.</DialogDescription>
          </DialogHeader>
          <Input type="password" placeholder="Tu contraseña" value={deletePw} onChange={(e) => setDeletePw(e.target.value)} />
          <Button variant="destructive" className="w-full" onClick={deleteAccount} disabled={!deletePw}>
            <EyeOff className="w-4 h-4 mr-1" /> Entiendo las consecuencias, eliminar
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function HexAccentInput({ current, onApply }: { current: string; onApply: (hex: string) => void }) {
  const [hex, setHex] = useState(current || "#315EFB");
  const valid = /^#[0-9A-Fa-f]{6}$/.test(hex);
  return (
    <div className="space-y-2">
      <Label htmlFor="hex-accent">Código HEX</Label>
      <div className="flex gap-2">
        <input type="color" value={hex} onChange={(e) => setHex(e.target.value)} className="w-9 h-9 rounded-lg border cursor-pointer" aria-label="Selector de color" />
        <Input id="hex-accent" value={hex} onChange={(e) => setHex(e.target.value)} className="font-mono" />
      </div>
      <Button size="sm" className="w-full" disabled={!valid} onClick={() => onApply(hex)} style={{ background: "var(--av-accent)" }}>Aplicar acento</Button>
    </div>
  );
}
