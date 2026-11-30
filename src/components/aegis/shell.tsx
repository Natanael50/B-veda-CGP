"use client";

/* Aplicación principal de AEGIS VAULT: shell, sidebar, topbar, búsqueda y vistas */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAegis, type View, type VaultContext } from "./store";
import { api, showErrorToast } from "./api-client";
import { clearVaultKey, setVaultKey } from "./crypto";
import { AegisLogo, AegisMark } from "./logo";
import { AvatarInitials } from "./ui-shared";
import DashboardView from "./views/dashboard";
import FilesView from "./views/files";
import NotesView from "./views/notes";
import PasswordsView from "./views/passwords";
import VaultsView from "./views/vaults";
import SharedView from "./views/shared";
import TrashView from "./views/trash";
import SecurityView from "./views/security";
import ActivityView from "./views/activity";
import SettingsView from "./views/settings";
import HelpView from "./views/help";
import TransfersView from "./views/transfers";
import DuplicateReviewView from "./views/duplicate-review";
import UploadRequestsView from "./views/upload-requests";
import { SearchDialog } from "./search-dialog";
import { NotificationsPopover } from "./notifications";
import { formatBytes, PLANS } from "@/lib/aegis";
import { isReliableStorageSummary, storageUsagePercent, type StorageSummary } from "@/lib/storage-alerts";
import { getDirectoryUploadFolderPath } from "@/lib/upload-path";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Home, FolderOpen, Images, FileText, StickyNote, KeyRound, Vault, Share2,
  Star, Clock, Trash2, ShieldCheck, Activity, Settings, CircleHelp, Inbox,
  Upload, FolderUp, Lock, Plus, Menu, X, ChevronDown, LogOut, Zap, LayoutGrid, ArrowDownUp, CopyCheck,
  Image as ImageIcon, Loader2,
} from "lucide-react";
import { toast } from "sonner";

const NAV: { section: string; items: { id: View; label: string; icon: React.ComponentType<{ className?: string }> }[] }[] = [
  {
    section: "General",
    items: [
      { id: "dashboard", label: "Inicio", icon: Home },
      { id: "files", label: "Mis archivos", icon: FolderOpen },
      { id: "transfers", label: "Transferencias", icon: ArrowDownUp },
      { id: "uploadRequests", label: "Solicitudes de archivos", icon: Inbox },
      { id: "media", label: "Fotos y vídeos", icon: Images },
      { id: "documents", label: "Documentos", icon: FileText },
      { id: "notes", label: "Notas privadas", icon: StickyNote },
      { id: "passwords", label: "Contraseñas", icon: KeyRound },
      { id: "vaults", label: "Bóvedas", icon: Vault },
    ],
  },
  {
    section: "Organización",
    items: [
      { id: "shared", label: "Compartidos", icon: Share2 },
      { id: "favorites", label: "Favoritos", icon: Star },
      { id: "recent", label: "Recientes", icon: Clock },
      { id: "trash", label: "Papelera", icon: Trash2 },
      { id: "duplicates", label: "Revisar duplicados", icon: CopyCheck },
    ],
  },
  {
    section: "Seguridad",
    items: [
      { id: "security", label: "Centro de seguridad", icon: ShieldCheck },
      { id: "activity", label: "Actividad", icon: Activity },
    ],
  },
];

const FOOTER_NAV: { id: View; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "settings", label: "Ajustes", icon: Settings },
  { id: "help", label: "Ayuda", icon: CircleHelp },
];

const MOBILE_NAV: { id: View; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "dashboard", label: "Inicio", icon: Home },
  { id: "files", label: "Archivos", icon: FolderOpen },
  { id: "vaults", label: "Bóvedas", icon: Vault },
  { id: "notes", label: "Notas", icon: StickyNote },
  { id: "settings", label: "Ajustes", icon: Settings },
];

/* ---------- Motor de tema ---------- */
function applyTheme(u: { themePalette: string; themeMode: string; themeAccent: string; density: string; fontSize: string; animations: boolean }) {
  const root = document.documentElement;
  root.dataset.palette = u.themePalette;
  const dark = u.themeMode === "dark" || (u.themeMode === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.mode = dark ? "dark" : "light";
  root.dataset.density = u.density;
  root.dataset.fs = u.fontSize;
  if (u.animations) root.removeAttribute("data-no-anim");
  else root.dataset.noAnim = "1";
  if (u.themeAccent && /^#[0-9A-Fa-f]{6}$/.test(u.themeAccent)) {
    root.style.setProperty("--av-accent", u.themeAccent);
  } else {
    root.style.removeProperty("--av-accent");
  }
}

export default function AppShell() {
  const router = useRouter();
  const { view, setView, user, setUser, refreshKey, bumpRefresh, searchOpen, setSearchOpen, uploadOpen, setUploadOpen, uploadVault, setUploadVault, uploadFolderId, setUploadFolderId, activeVault, setActiveVault, locked, setLocked } = useAegis();
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [lockPw, setLockPw] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const lastActivity = useRef(Date.now());
  const fileInputRef = useRef<HTMLInputElement>(null);

  function openUpload(vault: VaultContext | null = null) {
    if (view !== "files") setUploadFolderId(null);
    setUploadVault(vault);
    setUploadOpen(true);
  }

  /* Cargar usuario y aplicar tema */
  useEffect(() => {
    api<{ user: never }>("/api/settings")
      .then((data) => {
        setUser(data.user);
        applyTheme(data.user);
      })
      .catch(() => router.refresh());
  }, [setUser, router]);

  /* Modo automático del sistema */
  useEffect(() => {
    if (!user || user.themeMode !== "auto") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const fn = () => applyTheme(user);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, [user]);

  /* Aplicar tema en vivo cuando cambian los ajustes de apariencia */
  useEffect(() => {
    if (user) applyTheme(user);
  }, [user?.themePalette, user?.themeMode, user?.themeAccent, user?.density, user?.fontSize, user?.animations, user]);

  /* Almacenamiento */
  const loadStorage = useCallback(() => {
    api<{ storage: { used: number; limit: number } }>("/api/overview")
      .then((d) => setStorage(isReliableStorageSummary(d.storage) ? d.storage : null))
      .catch(() => setStorage(null));
  }, []);
  useEffect(() => { loadStorage(); }, [loadStorage, refreshKey]);

  /* Atajos de teclado */
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "u") {
        e.preventDefault();
        if (view !== "files") setUploadFolderId(null);
        setUploadVault(view === "files" ? activeVault : null);
        setUploadOpen(true);
      }
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, [setSearchOpen, setUploadOpen, setUploadVault, view, activeVault]);

  /* Bloqueo por inactividad (15 min) */
  useEffect(() => {
    const bump = () => { lastActivity.current = Date.now(); };
    ["mousemove", "keydown", "click", "touchstart"].forEach((ev) => window.addEventListener(ev, bump, { passive: true }));
    const t = setInterval(() => {
      if (Date.now() - lastActivity.current > 15 * 60 * 1000) setLocked(true);
    }, 30_000);
    return () => {
      ["mousemove", "keydown", "click", "touchstart"].forEach((ev) => window.removeEventListener(ev, bump));
      clearInterval(t);
    };
  }, [setLocked]);

  useEffect(() => {
    if (!locked) return;
    clearVaultKey();
    setLockPw("");
    setSearchOpen(false);
  }, [locked, setSearchOpen]);

  async function handleUnlock() {
    if (!user) return;
    setUnlocking(true);
    try {
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "login", email: user.email, password: lockPw }) });
      await setVaultKey(user.id, lockPw);
      setLocked(false);
      setLockPw("");
      lastActivity.current = Date.now();
      toast.success("Espacio desbloqueado");
    } catch (err) {
      showErrorToast(err);
    } finally {
      setUnlocking(false);
    }
  }

  async function handleLogout() {
    try {
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "logout" }) });
      clearVaultKey();
      router.refresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function panicMode() {
    try {
      await api("/api/security", { method: "POST", body: JSON.stringify({ action: "revoke-others" }) });
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "logout" }) });
      clearVaultKey();
      toast.error("Modo pánico: sesiones cerradas y contenido oculto");
      router.refresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  const storagePct = storageUsagePercent(storage);
  const currentTitle = view === "files" && activeVault?.name
    ? activeVault.name
    : [...NAV.flatMap((group) => group.items), ...FOOTER_NAV].find((item) => item.id === view)?.label ?? "Inicio";

  const currentView = useMemo(() => {
    switch (view) {
      case "dashboard": return <DashboardView />;
      case "files": return <FilesView mode="files" storage={storage} />;
      case "duplicates": return <DuplicateReviewView />;
      case "media": return <FilesView mode="media" />;
      case "documents": return <FilesView mode="documents" />;
      case "favorites": return <FilesView mode="favorites" />;
      case "recent": return <FilesView mode="recent" />;
      case "transfers": return <TransfersView />;
      case "uploadRequests": return <UploadRequestsView />;
      case "notes": return <NotesView />;
      case "passwords": return <PasswordsView />;
      case "vaults": return <VaultsView />;
      case "shared": return <SharedView />;
      case "trash": return <TrashView />;
      case "security": return <SecurityView />;
      case "activity": return <ActivityView />;
      case "settings": return <SettingsView />;
      case "help": return <HelpView />;
      default: return <DashboardView />;
    }
  }, [view, storage]);

  const navItem = (item: { id: View; label: string; icon: React.ComponentType<{ className?: string }> }) => {
    const active = view === item.id;
    const Icon = item.icon;
    return (
      <button
        key={item.id}
        onClick={() => { if (item.id === "files") setActiveVault(null); setView(item.id); setMobileNavOpen(false); }}
        className={`av-nav-link w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all ${active ? "is-active" : "text-foreground/75 hover:bg-accent hover:text-foreground"}`}
        style={active ? { "--nav-active": "var(--av-accent)" } as React.CSSProperties : undefined}
        aria-current={active ? "page" : undefined}
      >
        <Icon className="w-4.5 h-4.5 shrink-0" />
        <span className="truncate">{item.label}</span>
      </button>
    );
  };

  return (
      <div className="av-app min-h-screen flex flex-col" style={{ background: "var(--av-bg)" }}>
      <div className="flex flex-1 min-h-0">
        {/* Sidebar escritorio */}
        <aside className="av-sidebar hidden lg:flex flex-col w-64 xl:w-72 shrink-0 border-r sticky top-0 h-screen">
          <div className="px-5 pt-6 pb-5">
            <AegisLogo tagline="Tu espacio digital. Bajo tu control." size={30} />
          </div>
          <div className="px-4 pb-3">
            <button
              onClick={() => setSearchOpen(true)}
              className="av-search-shortcut w-full flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm text-muted-foreground hover:bg-accent transition-colors"
            >
              <SearchIconSmall />
              <span className="text-xs">Buscar en tu espacio</span>
              <kbd className="ml-auto text-[10px] border rounded-md px-1.5 py-0.5 bg-background">⌘K</kbd>
            </button>
          </div>
          <div className="px-4 pb-2">
            <Button className="w-full justify-center rounded-xl h-10 font-semibold" style={{ background: "var(--av-accent)" }} onClick={() => openUpload(null)}>
              <Upload className="w-4 h-4 mr-2" /> Subir archivo
            </Button>
          </div>
          <nav className="flex-1 overflow-y-auto av-scroll px-3 pb-3" aria-label="Navegación principal">
            {NAV.map((group) => (
                <div key={group.section} className="mb-5">
                  <p className="px-3 mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground/65">{group.section}</p>
                  <div className="space-y-1">{group.items.map(navItem)}</div>
                </div>
              ))}
            <div className="mb-4">
              <div className="space-y-1">{FOOTER_NAV.map(navItem)}</div>
            </div>
          </nav>
          <div className="px-3 pb-3">
            {storage && storagePct !== null && (
              <div className="av-storage-card rounded-2xl border p-4 mb-3">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="font-semibold">Almacenamiento</span>
                  <span className="text-muted-foreground">{storagePct}%</span>
                </div>
                <Progress value={storagePct} className="h-1.5" />
                <p className="text-[11px] text-muted-foreground mt-2">{formatBytes(storage.used)} de {formatBytes(storage.limit)}</p>
                <button className="mt-2 text-[11px] font-medium hover:underline" style={{ color: "var(--av-primary)" }} onClick={() => { setActiveVault(null); setView("files"); }}>Gestionar almacenamiento →</button>
              </div>
            )}
            <UserCard onLogout={handleLogout} onPanic={panicMode} />
          </div>
        </aside>

        {/* Columna principal */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Topbar */}
          <header className="av-topbar sticky top-0 z-30 border-b backdrop-blur-xl">
            <div className="flex items-center gap-3 px-4 md:px-6 py-3 max-w-[1680px] mx-auto w-full">
              <button className="lg:hidden grid h-10 w-10 shrink-0 place-items-center rounded-xl hover:bg-accent" onClick={() => setMobileNavOpen(true)} aria-label="Abrir menú">
                <Menu className="w-5 h-5" />
              </button>
              <div className="lg:hidden flex items-center gap-2 min-w-0"><AegisMark size={26} /><span className="max-w-[7.5rem] truncate text-xs font-semibold">{currentTitle}</span></div>
              <div className="hidden lg:block min-w-[130px]">
                <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-muted-foreground">Tu espacio</p>
                <p className="text-sm font-semibold leading-tight">{currentTitle}</p>
              </div>
              <button
                onClick={() => setSearchOpen(true)}
                className="av-search-shortcut hidden md:flex flex-1 max-w-2xl items-center gap-3 rounded-full border px-4 py-2.5 text-sm text-muted-foreground hover:bg-accent transition-colors"
              >
                <SearchIconSmall /> Buscar archivos, notas, carpetas y bóvedas...
                <kbd className="ml-auto text-[10px] border rounded-md px-1.5 py-0.5 bg-background">Ctrl K</kbd>
              </button>
              <div className="flex-1 md:hidden" />
              <button className="md:hidden grid h-10 w-10 shrink-0 place-items-center rounded-xl border bg-card text-muted-foreground" onClick={() => setSearchOpen(true)} aria-label="Buscar en tu espacio">
                <SearchIconSmall />
              </button>
              <Button size="sm" className="h-10 hidden sm:inline-flex rounded-xl" style={{ background: "var(--av-accent)" }} onClick={() => openUpload(view === "files" ? activeVault : null)}>
                <Upload className="w-4 h-4 mr-1.5" /> Subir
              </Button>
              <Button size="sm" variant="outline" className="h-10 hidden xl:inline-flex rounded-xl" onClick={() => setView("vaults")}>
                <Vault className="w-4 h-4 mr-1.5" /> Bóvedas
              </Button>
              <NotificationsPopover />
              <UserMenu onLogout={handleLogout} onPanic={panicMode} />
            </div>
          </header>

          {/* Contenido */}
          <main className="av-main flex-1 px-4 md:px-7 xl:px-10 py-6 md:py-8 pb-28 lg:pb-8 av-scroll" id="main-content">
            <div key={view} className="av-fade-up max-w-[1440px] mx-auto">
              {!locked && currentView}
            </div>
          </main>

          <footer className="hidden lg:flex mt-auto border-t bg-card px-6 py-3 text-xs text-muted-foreground items-center justify-between">
            <span>AEGIS VAULT · Tu espacio digital, bajo tu control.</span>
            <span>Plan {PLANS[user?.plan as keyof typeof PLANS]?.label ?? user?.plan}</span>
          </footer>
        </div>
      </div>

      {/* Navegación móvil inferior */}
      <nav className="av-mobile-nav lg:hidden fixed bottom-0 inset-x-0 z-40 border-t bg-card" aria-label="Navegación móvil">
        <div className="grid grid-cols-5">
          {MOBILE_NAV.map((item) => {
            const active = view === item.id;
            const Icon = item.icon;
            return (
              <button key={item.id} onClick={() => { if (item.id === "files") setActiveVault(null); setView(item.id); }} className={`flex flex-col items-center gap-1 px-1 py-2.5 text-[10px] font-medium ${active ? "text-primary" : "text-muted-foreground"}`} aria-current={active ? "page" : undefined}>
                <span className={`grid place-items-center w-9 h-7 rounded-full transition-colors ${active ? "bg-accent" : ""}`}><Icon className="w-5 h-5" /></span>
                {item.label}
              </button>
            );
          })}
        </div>
      </nav>
      {/* Botón acción rápida móvil */}
      <button
        onClick={() => openUpload(view === "files" ? activeVault : null)}
        className="lg:hidden fixed bottom-[calc(5.3rem+env(safe-area-inset-bottom))] right-4 z-40 w-14 h-14 rounded-2xl shadow-lg text-white flex items-center justify-center"
        style={{ background: "var(--av-accent)" }}
        aria-label="Subir archivo"
      >
        <Plus className="w-6 h-6" />
      </button>

      {/* Menú móvil lateral */}
      {mobileNavOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMobileNavOpen(false)} />
          <div className="relative w-72 max-w-[85vw] h-full bg-card border-r flex flex-col av-fade-up">
            <div className="flex items-center justify-between px-4 pt-5 pb-4">
              <AegisLogo size={26} />
              <button className="p-2 rounded-lg hover:bg-accent" onClick={() => setMobileNavOpen(false)} aria-label="Cerrar menú"><X className="w-5 h-5" /></button>
            </div>
            <div className="px-3 pb-3">
              <button onClick={() => { setSearchOpen(true); setMobileNavOpen(false); }} className="w-full flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                <SearchIconSmall /> Buscar...
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto av-scroll px-3 pb-3">
              {NAV.map((group) => (
                <div key={group.section} className="mb-4">
                  <p className="px-3 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">{group.section}</p>
                  <div className="space-y-0.5">{group.items.map(navItem)}</div>
                </div>
              ))}
              <div className="space-y-0.5">{FOOTER_NAV.map(navItem)}</div>
            </nav>
            <div className="px-3 pb-4"><UserCard onLogout={handleLogout} onPanic={panicMode} /></div>
          </div>
        </div>
      )}

      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
      <UploadDialog open={uploadOpen} onOpenChange={(open) => { setUploadOpen(open); if (!open) { setUploadVault(null); setUploadFolderId(null); } }} vault={uploadVault} folderId={uploadFolderId} onAdded={() => { setUploadOpen(false); setUploadVault(null); setUploadFolderId(null); setView("transfers"); }} />

      {/* Pantalla de bloqueo por inactividad / recarga */}
      {locked && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" style={{ background: "rgba(8,10,16,0.75)", backdropFilter: "blur(10px)" }}>
          <div className="w-full max-w-sm rounded-2xl border bg-card p-6 text-center av-fade-up">
            <div className="flex justify-center mb-4"><AegisMark size={56} /></div>
            <h2 className="text-lg font-bold">Espacio bloqueado</h2>
            <p className="text-sm text-muted-foreground mt-1">Por tu seguridad, escribe tu contraseña para volver a entrar.</p>
            <form className="mt-5 space-y-3" onSubmit={(e) => { e.preventDefault(); handleUnlock(); }}>
              <Input type="password" placeholder="Tu contraseña" value={lockPw} onChange={(e) => setLockPw(e.target.value)} className="h-11" autoFocus />
              <Button type="submit" className="w-full h-11 font-semibold" style={{ background: "var(--av-accent)" }} disabled={unlocking || !lockPw}>
                <Lock className="w-4 h-4 mr-1" /> {unlocking ? "Desbloqueando..." : "Desbloquear"}
              </Button>
              <Button type="button" variant="ghost" className="w-full" onClick={handleLogout}>Cerrar sesión</Button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function SearchIconSmall() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function UserCard({ onLogout, onPanic }: { onLogout: () => void; onPanic: () => void }) {
  const { user, setView } = useAegis();
  if (!user) return null;
  const planLabel = PLANS[user.plan as keyof typeof PLANS]?.label ?? user.plan;
  return (
    <div className="rounded-xl border p-3 flex items-center gap-2.5">
      <AvatarInitials name={user.name} color={user.avatarColor} size={34} />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold truncate">{user.name}</p>
        <p className="text-[11px] text-muted-foreground truncate">Plan {planLabel}</p>
      </div>
      <Popover>
        <PopoverTrigger asChild>
          <button className="p-1.5 rounded-lg hover:bg-accent" aria-label="Más opciones de cuenta"><ChevronDown className="w-4 h-4" /></button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" className="w-44 p-1.5">
          <button className="w-full text-left text-sm rounded-lg px-2.5 py-2 hover:bg-accent flex items-center gap-2" onClick={() => setView("settings")}><Settings className="w-4 h-4" /> Ajustes</button>
          <button className="w-full text-left text-sm rounded-lg px-2.5 py-2 hover:bg-accent flex items-center gap-2 text-red-600" onClick={onPanic}><Zap className="w-4 h-4" /> Modo pánico</button>
          <button className="w-full text-left text-sm rounded-lg px-2.5 py-2 hover:bg-accent flex items-center gap-2" onClick={onLogout}><LogOut className="w-4 h-4" /> Cerrar sesión</button>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function UserMenu({ onLogout, onPanic }: { onLogout: () => void; onPanic: () => void }) {
  const { user, setView } = useAegis();
  if (!user) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className="flex items-center gap-2 rounded-full pl-1 pr-2 py-1 hover:bg-accent transition-colors" aria-label="Menú de usuario">
          <AvatarInitials name={user.name} color={user.avatarColor} size={30} />
          <span className="hidden xl:block text-sm font-medium max-w-[120px] truncate">{user.name.split(" ")[0]}</span>
          <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 p-1.5">
        <div className="px-2.5 py-2 border-b mb-1.5">
          <p className="text-sm font-semibold truncate">{user.name}</p>
          <p className="text-xs text-muted-foreground truncate">{user.email}</p>
        </div>
        <button className="w-full text-left text-sm rounded-lg px-2.5 py-2 hover:bg-accent flex items-center gap-2" onClick={() => setView("settings")}><Settings className="w-4 h-4" /> Ajustes</button>
        <button className="w-full text-left text-sm rounded-lg px-2.5 py-2 hover:bg-accent flex items-center gap-2" onClick={() => setView("security")}><ShieldCheck className="w-4 h-4" /> Centro de seguridad</button>
        <button className="w-full text-left text-sm rounded-lg px-2.5 py-2 hover:bg-accent flex items-center gap-2 text-red-600" onClick={onPanic}><Zap className="w-4 h-4" /> Modo pánico</button>
        <button className="w-full text-left text-sm rounded-lg px-2.5 py-2 hover:bg-accent flex items-center gap-2" onClick={onLogout}><LogOut className="w-4 h-4" /> Cerrar sesión</button>
      </PopoverContent>
    </Popover>
  );
}

/* Diálogo de subida */
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { queueFiles, refreshUploadPolicy } from "./transfer-engine";
import { useTransferStore } from "./transfer-store";
import {
  chooseImageUploadFile, isLocallyOptimizableImage, optimizeImageLocally,
  type ImageOptimizationChoice, type ImageOptimizationResult,
} from "@/lib/image-optimization";

type UploadDraft = {
  id: string;
  original: File;
  folderPath: string | null;
  optimization: ImageOptimizationResult | null;
  choice: ImageOptimizationChoice | null;
  processing: boolean;
};

function UploadImageReview({
  draft,
  onChoose,
}: {
  draft: UploadDraft;
  onChoose: (choice: ImageOptimizationChoice) => void;
}) {
  const [previewUrls, setPreviewUrls] = useState<{ original: string; optimized: string | null } | null>(null);
  const optimizedFile = draft.optimization?.optimizedFile ?? null;

  useEffect(() => {
    const originalUrl = URL.createObjectURL(draft.original);
    const optimizedUrl = optimizedFile ? URL.createObjectURL(optimizedFile) : null;
    const frame = window.requestAnimationFrame(() => setPreviewUrls({ original: originalUrl, optimized: optimizedUrl }));
    return () => {
      window.cancelAnimationFrame(frame);
      URL.revokeObjectURL(originalUrl);
      if (optimizedUrl) URL.revokeObjectURL(optimizedUrl);
    };
  }, [draft.original, optimizedFile]);

  const result = draft.optimization;
  const savingsPercent = result?.savingsPercent.toLocaleString("es-MX", { maximumFractionDigits: 1 });

  return (
    <article className="rounded-xl border bg-card p-3" aria-label={`Revisión de imagen ${draft.original.name}`}>
      <div className="flex min-w-0 items-start gap-2">
        <ImageIcon className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={draft.original.name}>{draft.original.name}</p>
          <p className="text-xs text-muted-foreground">
            Original: {formatBytes(draft.original.size)} ({draft.original.size.toLocaleString("es-MX")} bytes)
          </p>
        </div>
        {draft.processing && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" role="status"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Optimizando aquí…</span>}
      </div>

      <div className={`mt-3 grid gap-3 ${optimizedFile ? "sm:grid-cols-2" : "sm:grid-cols-1"}`}>
        <div className="overflow-hidden rounded-lg border bg-muted/30 p-2">
          <div className="grid h-36 place-items-center overflow-hidden rounded-md bg-background">
            {previewUrls?.original && <img src={previewUrls.original} alt={`Vista previa original de ${draft.original.name}`} className="h-full w-full object-contain" />}
          </div>
          <p className="mt-2 text-xs font-medium">Original intacto</p>
        </div>
        {optimizedFile && (
          <div className="overflow-hidden rounded-lg border border-primary/30 bg-primary/5 p-2">
            <div className="grid h-36 place-items-center overflow-hidden rounded-md bg-background">
              {previewUrls?.optimized && <img src={previewUrls.optimized} alt={`Vista previa optimizada de ${draft.original.name}`} className="h-full w-full object-contain" />}
            </div>
            <p className="mt-2 truncate text-xs font-medium" title={optimizedFile.name}>Optimizada: {optimizedFile.name}</p>
            <p className="text-xs text-muted-foreground">
              {formatBytes(optimizedFile.size)} ({optimizedFile.size.toLocaleString("es-MX")} bytes) · Ahorro real {formatBytes(result?.savedBytes ?? 0)} ({savingsPercent}%)
            </p>
          </div>
        )}
      </div>

      {result?.status === "optimized" ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant={draft.choice === "optimized" ? "default" : "outline"} className="min-h-10" aria-pressed={draft.choice === "optimized"} onClick={() => onChoose("optimized")}>
            Usar optimizada
          </Button>
          <Button type="button" size="sm" variant={draft.choice === "original" ? "secondary" : "outline"} className="min-h-10" aria-pressed={draft.choice === "original"} onClick={() => onChoose("original")}>
            Conservar original
          </Button>
          <span className="self-center text-xs text-muted-foreground">Elige cuál se enviará.</span>
        </div>
      ) : result?.reason === "no-savings" ? (
        <p className="mt-2 text-xs text-muted-foreground" role="status">La nueva codificación ocupa más; se conservará el original, sin mostrar un ahorro ficticio.</p>
      ) : result?.reason === "failed" ? (
        <p className="mt-2 text-xs text-muted-foreground" role="status">No se pudo procesar en este navegador; se conservará el original.</p>
      ) : null}
    </article>
  );
}

function UploadDialog({ open, onOpenChange, vault, folderId, onAdded }: { open: boolean; onOpenChange: (b: boolean) => void; vault: VaultContext | null; folderId: string | null; onAdded: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const directoryInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [drafts, setDrafts] = useState<UploadDraft[]>([]);
  const draftGeneration = useRef(0);
  const optimizationQueue = useRef<Promise<void>>(Promise.resolve());
  const resetDrafts = useCallback(() => {
    draftGeneration.current += 1;
    setDrafts([]);
    if (inputRef.current) inputRef.current.value = "";
    if (directoryInputRef.current) directoryInputRef.current.value = "";
  }, []);
  const handleOpenChange = useCallback((next: boolean) => {
    if (!next) resetDrafts();
    onOpenChange(next);
  }, [onOpenChange, resetDrafts]);
  const supportsDirectoryPicker = typeof window !== "undefined" && "webkitdirectory" in HTMLInputElement.prototype;
  const policy = useTransferStore((state) => state.policy);
  const policyError = useTransferStore((state) => state.policyError);

  useEffect(() => {
    const input = directoryInputRef.current;
    if (!input) return;
    input.setAttribute("webkitdirectory", "");
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshUploadPolicy().catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!vault?.expiresAt) return;
    const expiresAt = Date.parse(vault.expiresAt);
    if (!Number.isFinite(expiresAt)) return;
    const timeout = window.setTimeout(() => {
      handleOpenChange(false);
      toast.error("El acceso temporal venció. Desbloquea la bóveda para continuar.");
    }, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [open, vault, handleOpenChange]);

  const uploadSelected = useCallback((fileList: FileList | File[]) => {
    const selected = Array.from(fileList).map((file) => ({ file, path: getDirectoryUploadFolderPath(file) }));
    if (selected.length === 0) return;
    const invalidCount = selected.filter(({ path }) => !path.ok).length;
    const additions = selected.flatMap(({ file, path }) => {
      if (!path.ok) return [];
      const processing = isLocallyOptimizableImage(file);
      return [{
        id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `upload-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        original: file,
        folderPath: path.folderPath,
        optimization: null,
        choice: processing ? null : "original",
        processing,
      } satisfies UploadDraft];
    });
    if (invalidCount > 0) toast.error(`${invalidCount} archivo(s) se omitieron porque su ruta de carpeta no era válida.`);
    if (additions.length === 0) return;
    setDrafts((current) => [...current, ...additions]);

    const generation = draftGeneration.current;
    for (const draft of additions.filter((item) => item.processing)) {
      const next = optimizationQueue.current.then(async () => {
        if (generation !== draftGeneration.current) return;
        const optimization = await optimizeImageLocally(draft.original);
        if (generation !== draftGeneration.current) return;
        setDrafts((current) => current.map((item) => item.id === draft.id
          ? { ...item, optimization, processing: false, choice: optimization.status === "optimized" ? null : "original" }
          : item));
      });
      optimizationQueue.current = next.catch(() => {});
    }
  }, []);

  const needsImageChoice = drafts.some((draft) => draft.optimization?.status === "optimized" && draft.choice === null);
  const isProcessingImages = drafts.some((draft) => draft.processing);
  const canQueueDrafts = drafts.length > 0 && !isProcessingImages && !needsImageChoice;

  function chooseDraft(id: string, choice: ImageOptimizationChoice) {
    setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, choice } : draft));
  }

  function queueDrafts() {
    if (!canQueueDrafts) return;
    const files = drafts.map((draft) => chooseImageUploadFile(draft.original, draft.optimization?.optimizedFile ?? null, draft.choice ?? "original"));
    const folderPaths = drafts.map((draft) => draft.folderPath);
    const count = queueFiles(files, { folderId, vaultId: vault?.id ?? null }, folderPaths);
    resetDrafts();
    onAdded();
    toast.success(`${count} archivo${count === 1 ? " añadido" : "s añadidos"} al Centro de transferencias`);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto av-scroll sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{vault ? `Subir a ${vault.name}` : "Subir archivos"}</DialogTitle>
          <DialogDescription>
            {vault ? "Los archivos y carpetas se guardarán en esta bóveda." : folderId ? "Los archivos y carpetas se guardarán dentro de la carpeta actual." : "Elige archivos o una carpeta completa; revisa las imágenes antes de añadirlas al Centro de transferencias."}
            {policy ? ` Máximo ${formatBytes(policy.resumableMaxFileBytes)} por archivo, en fragmentos de hasta ${formatBytes(policy.chunkMaxBytes)}.` : " Consultando los límites reales del servidor…"}
          </DialogDescription>
        </DialogHeader>
        <div
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); uploadSelected(e.dataTransfer.files); }}
          onClick={() => inputRef.current?.click()}
          className={`cursor-pointer rounded-xl border-2 border-dashed p-8 text-center transition-colors ${dragOver ? "border-primary bg-accent" : "border-border hover:bg-accent/50"}`}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") inputRef.current?.click(); }}
          aria-label="Zona para soltar archivos"
        >
          <Upload className="w-8 h-8 mx-auto mb-2" style={{ color: "var(--av-primary)" }} />
          <p className="text-sm font-medium">Suelta tus archivos aquí</p>
          <p className="text-xs text-muted-foreground mt-1">o haz clic para seleccionarlos · Se procesan en cola, uno a la vez</p>
        </div>
        <input ref={inputRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) uploadSelected(e.target.files); e.target.value = ""; }} />
        <input ref={directoryInputRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) uploadSelected(e.target.files); e.target.value = ""; }} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" className="min-h-10" disabled={!supportsDirectoryPicker} onClick={() => directoryInputRef.current?.click()}>
            <FolderUp className="mr-1.5 h-4 w-4" /> Elegir carpeta completa
          </Button>
          {!supportsDirectoryPicker && <span className="text-xs text-muted-foreground">Tu navegador no ofrece selección de carpetas; puedes elegir varios archivos.</span>}
        </div>
        {policyError && <p className="text-xs text-amber-700 dark:text-amber-300" role="status">{policyError} <button className="ml-1 underline" onClick={() => void refreshUploadPolicy().catch(() => {})}>Reintentar consulta</button></p>}
        {!policy && <p className="text-xs text-muted-foreground">La cuota total de tu cuenta no cambia; el servidor seguirá validando permisos, capacidad y espacio antes de reservar cada archivo.</p>}
        {drafts.length > 0 && (
          <section className="space-y-3 rounded-2xl border bg-muted/20 p-3 sm:p-4" aria-label="Revisión previa de archivos">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">Revisa antes de subir ({drafts.length})</h2>
                <p className="mt-1 text-xs text-muted-foreground">Las imágenes JPEG y PNG se comparan con su original. Las demás se conservan sin cambios.</p>
              </div>
              <Button type="button" size="sm" variant="ghost" className="min-h-10" onClick={resetDrafts}>Vaciar selección</Button>
            </div>
            <div className="max-h-[45vh] space-y-2 overflow-y-auto av-scroll pr-1">
              {drafts.map((draft) => draft.processing || draft.optimization ? (
                <UploadImageReview key={draft.id} draft={draft} onChoose={(choice) => chooseDraft(draft.id, choice)} />
              ) : (
                <article key={draft.id} className="flex min-w-0 items-center gap-2 rounded-xl border bg-card p-3">
                  <ImageIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={draft.original.name}>{draft.original.name}</p>
                    <p className="text-xs text-muted-foreground">{formatBytes(draft.original.size)} · {draft.original.type.startsWith("image/") ? "Formato no optimizado aquí; se conservará original" : "Se subirá sin cambios"}</p>
                  </div>
                  {draft.processing && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                </article>
              ))}
            </div>
            <div className="rounded-xl border border-primary/15 bg-primary/5 p-3 text-xs text-muted-foreground">
              La optimización de JPEG/PNG ocurre solo en este navegador: no se envía nada al servidor hasta que confirmes la cola. Una copia recodificada elimina metadatos como EXIF; WebP mantiene la transparencia de PNG. GIF, WebP y otros formatos se dejan intactos para evitar perder animación o contenido. El original nunca se modifica. El máximo por archivo y la cuota siguen validándose con la política real del servidor.
            </div>
            {needsImageChoice && <p className="text-xs text-primary" role="status">Elige si usar la copia optimizada o conservar el original en cada imagen reducida.</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" className="min-h-10 rounded-xl" disabled={!canQueueDrafts} onClick={queueDrafts} style={{ background: "var(--av-accent)" }}>
                {isProcessingImages ? "Preparando imágenes…" : `Añadir ${drafts.length} archivo${drafts.length === 1 ? "" : "s"} a transferencias`}
              </Button>
            </div>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
