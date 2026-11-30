"use client";

/* Gestor de contraseñas: credenciales cifradas en el cliente (AES-256-GCM), generador y auditoría */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAegis } from "../store";
import { api, showErrorToast } from "../api-client";
import { encryptSecret, decryptSecret, hasVaultKey, setVaultKey, clearVaultKey } from "../crypto";
import { MAX_CREDENTIAL_IMPORT_BYTES, makeCredentialImportDuplicateKey, parseCredentialImport, type ImportedCredential } from "@/lib/credential-import";
import { passwordStrength, generatePasswordClient } from "@/lib/aegis";
import { auditEncryptedCredentials, type PasswordAuditSummary } from "@/lib/password-audit";
import { EmptyState, SkeletonList, SectionTitle } from "../ui-shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Plus, Search, KeyRound, Eye, EyeOff, Copy, MoreVertical, Pencil, Trash2, Star,
  RefreshCw, Wand2, ShieldAlert, Lock, Globe, Check, AlertTriangle, Upload, FileText,
} from "lucide-react";
import { toast } from "sonner";

type Credential = {
  id: string; serviceName: string; username: string; passwordEnc: string; url: string;
  category: string; notes: string; isFavorite: boolean; vaultId: string | null; updatedAt: string;
};

type ImportPreviewRow = ImportedCredential & { index: number; duplicate: "existing" | "file" | null };

const CATEGORIES = ["general", "redes", "bancos", "trabajo", "correo", "entretenimiento"];

const CATEGORY_COLORS: Record<string, string> = {
  general: "#737D90", redes: "#8B5CF6", bancos: "#159B78", trabajo: "#315EFB", correo: "#F59E0B", entretenimiento: "#EC4899",
};

export default function PasswordsView() {
  const { user, refreshKey, bumpRefresh, setView, passwordsTargetId, setPasswordsTargetId } = useAegis();
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [loading, setLoading] = useState(true);
  const [audit, setAudit] = useState<PasswordAuditSummary | null>(null);
  const [auditRunning, setAuditRunning] = useState(false);
  const [highlightedCredentialId, setHighlightedCredentialId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [catFilter, setCatFilter] = useState("all");
  const [keyReady, setKeyReady] = useState(user ? hasVaultKey(user.id) : false);
  const [importOpen, setImportOpen] = useState(false);
  const [importRows, setImportRows] = useState<ImportPreviewRow[]>([]);
  const [importSelected, setImportSelected] = useState<number[]>([]);
  const [importFileName, setImportFileName] = useState("");
  const [importError, setImportError] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  // clave de cifrado
  const [keyPw, setKeyPw] = useState("");
  const [deriving, setDeriving] = useState(false);

  // diálogo de edición
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<{ id?: string; serviceName: string; username: string; password: string; url: string; category: string; notes: string } | null>(null);
  const [showPwInForm, setShowPwInForm] = useState(false);

  // generador
  const [genLen, setGenLen] = useState(16);
  const [genLetters, setGenLetters] = useState(true);
  const [genNumbers, setGenNumbers] = useState(true);
  const [genSymbols, setGenSymbols] = useState(true);
  const [generated, setGenerated] = useState("");
  const [genCopied, setGenCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ credentials: Credential[] }>("/api/credentials");
      setCredentials(data.credentials);
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => { setKeyReady(user ? hasVaultKey(user.id) : false); }, [user]);

  useEffect(() => {
    if (!keyReady) {
      setAudit(null);
      setAuditRunning(false);
      return;
    }
    const controller = new AbortController();
    setAuditRunning(true);
    void auditEncryptedCredentials(credentials, decryptSecret, controller.signal)
      .then(setAudit)
      .catch((error) => { if (!controller.signal.aborted) showErrorToast(error); })
      .finally(() => { if (!controller.signal.aborted) setAuditRunning(false); });
    return () => controller.abort();
  }, [credentials, keyReady]);

  useEffect(() => {
    if (!passwordsTargetId || loading || !keyReady) return;
    const target = credentials.find((credential) => credential.id === passwordsTargetId);
    if (!target) {
      toast.error("No se encontró esa credencial entre las disponibles en esta sesión.");
      setPasswordsTargetId(null);
      return;
    }
    setHighlightedCredentialId(target.id);
    requestAnimationFrame(() => document.getElementById(`credential-${target.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
    setPasswordsTargetId(null);
  }, [passwordsTargetId, loading, keyReady, credentials, setPasswordsTargetId]);

  useEffect(() => {
    if (!highlightedCredentialId) return;
    const timeout = window.setTimeout(() => setHighlightedCredentialId(null), 4_000);
    return () => window.clearTimeout(timeout);
  }, [highlightedCredentialId]);

  async function deriveKey() {
    if (!user) return;
    setDeriving(true);
    try {
      // Verificamos la contraseña contra el servidor (login) y derivamos la clave local
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "login", email: user.email, password: keyPw }) });
      await setVaultKey(user.id, keyPw);
      setKeyReady(true);
      setKeyPw("");
      toast.success("Clave de cifrado lista en este dispositivo");
    } catch (err) {
      showErrorToast(err);
    } finally {
      setDeriving(false);
    }
  }

  const shown = useMemo(() => {
    let list = credentials;
    if (catFilter !== "all") list = list.filter((c) => c.category === catFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((c) => c.serviceName.toLowerCase().includes(q) || c.username.toLowerCase().includes(q) || c.url.toLowerCase().includes(q));
    }
    return list;
  }, [credentials, search, catFilter]);

  const findingsByCredentialId = useMemo(
    () => new Map((audit?.findings ?? []).map((finding) => [finding.credentialId, finding])),
    [audit],
  );

  function openNew() {
    setEditing({ serviceName: "", username: "", password: generated || "", url: "", category: "general", notes: "" });
    setShowPwInForm(false);
    setEditOpen(true);
  }

  async function openEdit(c: Credential) {
    try {
      const plain = await decryptSecret(c.passwordEnc);
      setEditing({ id: c.id, serviceName: c.serviceName, username: c.username, password: plain, url: c.url, category: c.category, notes: c.notes });
      setShowPwInForm(false);
      setEditOpen(true);
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function saveCredential() {
    if (!editing || !editing.serviceName.trim()) return;
    if (!editing.password) { showErrorToast(new Error("La contraseña no puede estar vacía")); return; }
    try {
      const passwordEnc = await encryptSecret(editing.password);
      const payload = { serviceName: editing.serviceName, username: editing.username, passwordEnc, url: editing.url, category: editing.category, notes: editing.notes };
      if (editing.id) {
        await api("/api/credentials", { method: "PATCH", body: JSON.stringify({ id: editing.id, ...payload }) });
        toast.success("Credencial actualizada");
      } else {
        await api("/api/credentials", { method: "POST", body: JSON.stringify(payload) });
        toast.success("Credencial añadida");
      }
      setEditOpen(false);
      setEditing(null);
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function reveal(c: Credential): Promise<string | null> {
    try {
      const plain = await decryptSecret(c.passwordEnc);
      return plain;
    } catch (err) {
      showErrorToast(err);
      return null;
    }
  }

  async function copyField(c: Credential, field: "password" | "username") {
    if (field === "username") {
      try { await navigator.clipboard.writeText(c.username); toast.success("Usuario copiado"); } catch { showErrorToast(new Error("No se pudo copiar")); }
      return;
    }
    const plain = await reveal(c);
    if (plain !== null) {
      try {
        await navigator.clipboard.writeText(plain);
        toast.success("Contraseña copiada — se limpiará en 20 s");
        setTimeout(() => navigator.clipboard.writeText("").catch(() => {}), 20_000);
      } catch { showErrorToast(new Error("No se pudo copiar")); }
    }
  }

  async function toggleFavorite(c: Credential) {
    try {
      await api("/api/credentials", { method: "PATCH", body: JSON.stringify({ id: c.id, isFavorite: !c.isFavorite }) });
      setCredentials((prev) => prev.map((x) => (x.id === c.id ? { ...x, isFavorite: !x.isFavorite } : x)));
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function deleteCredential(c: Credential) {
    if (!confirm(`¿Eliminar la credencial "${c.serviceName}"? Esta acción es permanente.`)) return;
    try {
      await api("/api/credentials", { method: "DELETE", body: JSON.stringify({ id: c.id }) });
      toast.success("Credencial eliminada");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  function runGenerator() {
    setGenerated(generatePasswordClient(genLen, genLetters, genNumbers, genSymbols));
    setGenCopied(false);
  }

  useEffect(() => { setGenerated(generatePasswordClient(genLen, genLetters, genNumbers, genSymbols)); }, [genLen, genLetters, genNumbers, genSymbols]);

  function closeImport() {
    setImportOpen(false);
    setImportRows([]);
    setImportSelected([]);
    setImportFileName("");
    setImportError("");
    if (importInputRef.current) importInputRef.current.value = "";
  }

  async function readImportFile(file: File) {
    setImportRows([]);
    setImportSelected([]);
    setImportFileName(file.name);
    setImportError("");
    if (!/\.(csv|json)$/i.test(file.name)) {
      setImportError("Elige un archivo CSV o JSON.");
      return;
    }
    if (file.size > MAX_CREDENTIAL_IMPORT_BYTES) {
      setImportError("El archivo supera el límite de 5 MiB.");
      return;
    }
    try {
      const result = parseCredentialImport(await file.text(), file.name);
      if (result.error) {
        setImportError(result.error);
        return;
      }
      const existingKeys = new Set(credentials.map((credential) => makeCredentialImportDuplicateKey(credential.serviceName, credential.username)));
      const seenKeys = new Set<string>();
      const preview = result.rows.map((row, index): ImportPreviewRow => {
        let duplicate: ImportPreviewRow["duplicate"] = null;
        if (row.errors.length === 0) {
          const key = makeCredentialImportDuplicateKey(row.serviceName, row.username);
          if (seenKeys.has(key)) duplicate = "file";
          else {
            seenKeys.add(key);
            if (existingKeys.has(key)) duplicate = "existing";
          }
        }
        return { ...row, index, duplicate };
      });
      setImportRows(preview);
      setImportSelected(preview.filter((row) => row.errors.length === 0 && row.duplicate === null).map((row) => row.index));
    } catch {
      setImportError("No se pudo leer el archivo. Vuelve a seleccionarlo e inténtalo de nuevo.");
    }
  }

  async function saveImportedCredentials() {
    const selectedRows = importRows.filter((row) => importSelected.includes(row.index) && row.errors.length === 0 && row.duplicate === null);
    if (!selectedRows.length) return;
    setImportBusy(true);
    try {
      const encryptedRows = await Promise.all(selectedRows.map(async (row) => ({
        serviceName: row.serviceName,
        username: row.username,
        passwordEnc: await encryptSecret(row.password),
        url: row.url,
        category: row.category,
        notes: row.notes,
        isFavorite: row.isFavorite,
      })));
      const result = await api<{ imported: number; duplicates: number }>("/api/credentials/import", {
        method: "POST",
        body: JSON.stringify({ credentials: encryptedRows }),
      });
      if (result.duplicates > 0) {
        toast.success(`Importadas ${result.imported}; omitidas ${result.duplicates} duplicadas. No se sobrescribió ninguna credencial.`);
      } else {
        toast.success(`Se importaron ${result.imported} credencial(es).`);
      }
      closeImport();
      await load();
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setImportBusy(false);
    }
  }

  if (!keyReady && user) {
    return (
      <div className="space-y-5">
        <SectionTitle title="Contraseñas" subtitle="Tu gestor de credenciales cifradas" />
        <div className="max-w-md mx-auto av-card text-center">
          <div className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center mb-4" style={{ background: "color-mix(in srgb, var(--av-primary) 10%, transparent)" }}>
            <Lock className="w-7 h-7" style={{ color: "var(--av-primary)" }} />
          </div>
          <h2 className="font-bold text-lg">Confirma tu identidad</h2>
          <p className="text-sm text-muted-foreground mt-1.5">
            Tus contraseñas se cifran y descifran en este dispositivo (AES-256-GCM). Escribe tu contraseña de cuenta para derivar la clave de descifrado. Nunca se envía al servidor.
          </p>
          <form className="mt-5 space-y-3" onSubmit={(e) => { e.preventDefault(); deriveKey(); }}>
            <Input type="password" placeholder="Tu contraseña de cuenta" value={keyPw} onChange={(e) => setKeyPw(e.target.value)} className="h-11" autoFocus />
            <Button type="submit" className="w-full h-11" style={{ background: "var(--av-accent)" }} disabled={deriving || !keyPw}>
              {deriving ? "Verificando..." : "Desbloquear gestor"}
            </Button>
            <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={clearVaultKey}>Borrar clave de la memoria</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Contraseñas"
        subtitle="Cifrado de extremo a extremo en tu dispositivo — el servidor nunca ve tus contraseñas"
        right={<div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => setImportOpen(true)}><Upload className="w-4 h-4 mr-1" /> Importar</Button><Button onClick={openNew} style={{ background: "var(--av-accent)" }}><Plus className="w-4 h-4 mr-1" /> Añadir contraseña</Button></div>}
      />

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4">
        <div className="space-y-4">
          {/* Filtros */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-52 max-w-xs">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
              <Input placeholder="Buscar credencial..." className="pl-8 h-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button onClick={() => setCatFilter("all")}><Badge variant={catFilter === "all" ? "default" : "secondary"}>Todas</Badge></button>
              {CATEGORIES.map((c) => (
                <button key={c} onClick={() => setCatFilter(c)}><Badge variant={catFilter === c ? "default" : "secondary"} className="capitalize">{c}</Badge></button>
              ))}
            </div>
          </div>

          {/* Resultado de auditoría local; no se envían contraseñas ni se muestran en esta lista. */}
          {auditRunning && <p className="text-xs text-muted-foreground" role="status">Revisando fortaleza y reutilización localmente…</p>}
          {audit && audit.findings.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-900 px-4 py-2.5 text-sm text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              Revisión local: hay recomendaciones para {audit.findings.length} credencial(es). <button className="underline font-medium" onClick={() => setView("security")}>Ver en el Centro de seguridad</button>.
            </div>
          )}
          {audit && audit.unreadableCount > 0 && <p className="text-xs text-amber-700 dark:text-amber-300" role="status">{audit.unreadableCount} credencial(es) no se pudieron revisar; no se consideran seguras.</p>}

          {loading ? (
            <SkeletonList rows={5} />
          ) : shown.length === 0 ? (
            <EmptyState
              title="Sin credenciales"
              subtitle="Añade tu primera contraseña. Se cifra en tu dispositivo antes de guardarse."
              action={<Button onClick={openNew} style={{ background: "var(--av-accent)" }}><Plus className="w-4 h-4 mr-1" /> Añadir contraseña</Button>}
            />
          ) : (
            <ul className="space-y-2">
              {shown.map((c) => {
                const finding = findingsByCredentialId.get(c.id);
                return (
                  <li id={`credential-${c.id}`} key={c.id} className={`flex items-center gap-3 rounded-xl border bg-card px-3.5 py-3 hover:bg-accent/50 transition-colors av-fade-up ${highlightedCredentialId === c.id ? "ring-2 ring-primary/60 border-primary bg-accent/30" : ""}`}>
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: `color-mix(in srgb, ${CATEGORY_COLORS[c.category] ?? "#737D90"} 14%, transparent)` }}>
                      <KeyRound className="w-5 h-5" style={{ color: CATEGORY_COLORS[c.category] ?? "#737D90" }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-semibold truncate">{c.serviceName}</p>
                        {finding?.weak && <Badge variant="outline" className="text-[9px] text-amber-600 border-amber-400 px-1 py-0">débil</Badge>}
                        {finding?.reused && <Badge variant="outline" className="text-[9px] text-amber-600 border-amber-400 px-1 py-0">repetida</Badge>}
                      </div>
                      <p className="text-xs text-muted-foreground truncate flex items-center gap-1">
                        {c.url && <Globe className="w-3 h-3" />} {c.username || "sin usuario"}
                      </p>
                    </div>
                    <div className="flex items-center gap-0.5">
                      <button className="p-2 rounded-lg hover:bg-accent" onClick={() => copyField(c, "username")} aria-label={`Copiar usuario de ${c.serviceName}`} title="Copiar usuario">
                        <Copy className="w-4 h-4" />
                      </button>
                      <button className="p-2 rounded-lg hover:bg-accent" onClick={() => copyField(c, "password")} aria-label={`Copiar contraseña de ${c.serviceName}`} title="Copiar contraseña">
                        <Copy className="w-4 h-4" style={{ color: "var(--av-primary)" }} />
                      </button>
                      <button className="p-2 rounded-lg hover:bg-accent" onClick={() => toggleFavorite(c)} aria-label="Favorito">
                        <Star className={`w-4 h-4 ${c.isFavorite ? "text-amber-400 fill-amber-400" : "text-muted-foreground"}`} />
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><button className="p-2 rounded-lg hover:bg-accent" aria-label="Más acciones"><MoreVertical className="w-4 h-4" /></button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => openEdit(c)}><Pencil className="w-4 h-4 mr-2" /> Editar</DropdownMenuItem>
                          <DropdownMenuContent hidden />
                          <DropdownMenuItem className="text-red-600" onClick={() => deleteCredential(c)}><Trash2 className="w-4 h-4 mr-2" /> Eliminar</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Generador */}
        <div className="av-card h-fit xl:sticky xl:top-20">
          <h2 className="font-semibold flex items-center gap-2 mb-3"><Wand2 className="w-4 h-4" style={{ color: "var(--av-primary)" }} /> Generador de contraseñas</h2>
          <div className="flex items-center gap-2 rounded-xl border p-3 bg-muted/40">
            <span className="flex-1 font-mono text-sm break-all select-all" aria-live="polite">{generated}</span>
            <button
              className="p-2 rounded-lg hover:bg-accent shrink-0"
              onClick={async () => { try { await navigator.clipboard.writeText(generated); setGenCopied(true); toast.success("Contraseña generada copiada"); setTimeout(() => setGenCopied(false), 1500); } catch { showErrorToast(new Error("No se pudo copiar")); } }}
              aria-label="Copiar contraseña generada"
            >
              {genCopied ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>
          <div className="mt-4">
            <div className="flex justify-between text-sm mb-2">
              <span className="font-medium">Longitud</span>
              <span className="font-bold tabular-nums">{genLen}</span>
            </div>
            <Slider value={[genLen]} min={8} max={64} step={1} onValueChange={(v) => setGenLen(v[0])} aria-label="Longitud de la contraseña" />
          </div>
          <div className="mt-4 space-y-2.5">
            {[
              { label: "Letras", value: genLetters, set: setGenLetters },
              { label: "Números", value: genNumbers, set: setGenNumbers },
              { label: "Símbolos", value: genSymbols, set: setGenSymbols },
            ].map((r) => (
              <div key={r.label} className="flex items-center justify-between">
                <span className="text-sm">{r.label}</span>
                <Switch checked={r.value} onCheckedChange={(v) => r.set(v)} aria-label={`Incluir ${r.label.toLowerCase()}`} />
              </div>
            ))}
          </div>
          <Button className="w-full mt-4" variant="outline" onClick={runGenerator}><RefreshCw className="w-4 h-4 mr-1" /> Regenerar</Button>
          <div className="mt-3 flex items-center justify-center gap-2 text-xs">
            <span className="text-muted-foreground">Fortaleza estimada:</span>
            <Badge variant="secondary">{passwordStrength(generated).score}/100</Badge>
          </div>
          <button
            className="w-full mt-3 text-sm font-medium rounded-lg border py-2 hover:bg-accent transition-colors"
            onClick={() => { setEditing({ serviceName: "", username: "", password: generated, url: "", category: "general", notes: "" }); setShowPwInForm(false); setEditOpen(true); }}
          >
            Usar en nueva credencial
          </button>
        </div>
      </div>

      {/* Diálogo de credencial */}
      <Dialog open={Boolean(editing)} onOpenChange={(b) => { if (!b) { setEditing(null); setEditOpen(false); } else setEditOpen(true); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editing?.id ? "Editar credencial" : "Nueva credencial"}</DialogTitle>
            <DialogDescription>La contraseña se cifra en tu dispositivo con AES-256-GCM antes de enviarse.</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-3">
              <div>
                <Label>Nombre del servicio</Label>
                <Input value={editing.serviceName} onChange={(e) => setEditing({ ...editing, serviceName: e.target.value })} placeholder="Ej. Gmail, Banco Nacional" autoFocus />
              </div>
              <div>
                <Label>Usuario o correo</Label>
                <Input value={editing.username} onChange={(e) => setEditing({ ...editing, username: e.target.value })} placeholder="usuario@correo.com" />
              </div>
              <div>
                <Label>Contraseña</Label>
                <div className="relative">
                  <Input type={showPwInForm ? "text" : "password"} value={editing.password} onChange={(e) => setEditing({ ...editing, password: e.target.value })} className="pr-10 font-mono" />
                  <button type="button" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" onClick={() => setShowPwInForm(!showPwInForm)} aria-label={showPwInForm ? "Ocultar contraseña" : "Mostrar contraseña"}>
                    {showPwInForm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {editing.password && (
                  <div className="flex items-center gap-2 mt-1.5">
                    <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
                      <div className="h-full rounded-full transition-all" style={{ width: `${passwordStrength(editing.password).score}%`, background: passwordStrength(editing.password).score >= 80 ? "#159B78" : passwordStrength(editing.password).score >= 55 ? "#F59E0B" : "#DC2626" }} />
                    </div>
                    <span className="text-xs text-muted-foreground w-16">{passwordStrength(editing.password).label}</span>
                  </div>
                )}
              </div>
              <div>
                <Label>URL (opcional)</Label>
                <Input value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://..." />
              </div>
              <div>
                <Label>Categoría</Label>
                <Select value={editing.category} onValueChange={(v) => setEditing({ ...editing, category: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CATEGORIES.map((c) => <SelectItem key={c} value={c} className="capitalize">{c}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Notas privadas</Label>
                <Textarea value={editing.notes} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} placeholder="Notas sobre esta credencial" rows={2} />
              </div>
              <Button className="w-full" onClick={saveCredential} style={{ background: "var(--av-accent)" }}>
                <ShieldAlert className="w-4 h-4 mr-1" /> {editing.id ? "Guardar cambios" : "Añadir credencial"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={importOpen} onOpenChange={(open) => { if (open) setImportOpen(true); else if (!importBusy) closeImport(); }}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>Importar contraseñas</DialogTitle>
            <DialogDescription>
              El archivo se procesa solo en este dispositivo. Nunca se sube; las contraseñas se cifran aquí antes de guardarse. Las entradas duplicadas se omiten y no reemplazan las existentes.
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-xl border bg-muted/30 p-3 space-y-2">
            <Input
              ref={importInputRef}
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="hidden"
              aria-label="Seleccionar archivo CSV o JSON"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void readImportFile(file);
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => importInputRef.current?.click()} disabled={importBusy}>
                <FileText className="w-4 h-4 mr-1" /> Seleccionar CSV o JSON
              </Button>
              <span className="text-xs text-muted-foreground">Máximo 5 MiB y 500 registros{importFileName ? ` · ${importFileName}` : ""}</span>
            </div>
            {importError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{importError}</p>}
          </div>

          {importRows.length > 0 && (
            <div className="min-h-0 flex-1 space-y-3 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <p className="text-muted-foreground" role="status">
                  {importRows.filter((row) => row.errors.length === 0 && row.duplicate === null).length} listas · {importRows.filter((row) => row.duplicate !== null).length} duplicadas · {importRows.filter((row) => row.errors.length > 0).length} con errores
                </p>
                <Button type="button" variant="ghost" size="sm" onClick={() => setImportSelected(importRows.filter((row) => row.errors.length === 0 && row.duplicate === null).map((row) => row.index))}>
                  Seleccionar válidas
                </Button>
              </div>
              <ul className="max-h-[45vh] space-y-2 overflow-auto pr-1" aria-label="Vista previa de registros para importar">
                {importRows.map((row) => {
                  const disabled = row.errors.length > 0 || row.duplicate !== null;
                  const checked = importSelected.includes(row.index);
                  return (
                    <li key={`${row.sourceRow}-${row.index}`} className={`rounded-xl border p-3 ${disabled ? "bg-muted/30" : "bg-card"}`}>
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          className="mt-1 h-4 w-4 accent-[var(--av-accent)]"
                          aria-label={`Seleccionar ${row.serviceName || "registro sin nombre"}`}
                          checked={checked}
                          disabled={disabled || importBusy}
                          onChange={() => setImportSelected((previous) => checked ? previous.filter((index) => index !== row.index) : [...previous, row.index])}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium truncate">{row.serviceName || "Sin nombre de servicio"}</span>
                            {row.errors.length > 0 ? <Badge variant="destructive">Inválida</Badge> : row.duplicate ? <Badge variant="secondary">Duplicada</Badge> : <Badge variant="outline">Lista</Badge>}
                            <span className="text-xs text-muted-foreground">Fila {row.sourceRow}</span>
                          </div>
                          <p className="text-xs text-muted-foreground mt-1 truncate">{row.username || "Sin usuario"}{row.url ? ` · ${row.url}` : ""} · {row.category}</p>
                          <p className="text-xs text-muted-foreground mt-1">Contraseña detectada · su contenido permanece oculto</p>
                          {row.errors.length > 0 && <p className="text-xs text-red-600 dark:text-red-400 mt-1">{row.errors.join(" ")}</p>}
                          {row.duplicate === "existing" && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">Ya existe una credencial con el mismo servicio y usuario.</p>}
                          {row.duplicate === "file" && <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">Esta fila repite un servicio y usuario del mismo archivo.</p>}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={closeImport} disabled={importBusy}>Cancelar</Button>
            <Button type="button" onClick={saveImportedCredentials} disabled={importBusy || importSelected.length === 0} style={{ background: "var(--av-accent)" }}>
              {importBusy ? "Cifrando e importando…" : `Importar ${importSelected.length}`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
