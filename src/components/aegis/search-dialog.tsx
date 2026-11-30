"use client";

/* Búsqueda global (Ctrl+K): archivos, carpetas, notas, credenciales y bóvedas */
import { useCallback, useEffect, useState } from "react";
import { api, showErrorToast } from "./api-client";
import { useAegis, type View } from "./store";
import { hasVaultKey, encryptSecret, decryptSecret } from "./crypto";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "./ui-shared";
import { formatBytes, timeAgo } from "@/lib/aegis";
import { FileText, Folder, StickyNote, KeyRound, Vault, Search, BookmarkPlus, BookmarkCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";

type Result = { type: string; id: string; title: string; subtitle: string; date: string | null; size?: number; category?: string };
type SavedSearch = { id: string; query: string; createdAt: string };

type SavedSearchRecord = { id: string; encryptedPayload: string; createdAt: string };

const TYPE_TARGET: Record<string, View> = {
  file: "files",
  folder: "files",
  note: "notes",
  credential: "passwords",
  vault: "vaults",
};

export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (b: boolean) => void }) {
  const { setView, user } = useAegis();
  const userId = user?.id;
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [loading, setLoading] = useState(false);
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [savedLoading, setSavedLoading] = useState(false);
  const [keyReady, setKeyReady] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const search = useCallback(async (query: string) => {
    if (!query.trim()) { setResults([]); return; }
    setLoading(true);
    try {
      const data = await api<{ results: Result[] }>(`/api/search?q=${encodeURIComponent(query)}`);
      setResults(data.results);
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSavedSearches = useCallback(async () => {
    if (!userId || !hasVaultKey(userId)) {
      setSavedSearches([]);
      setSavedLoading(false);
      return;
    }
    setSavedLoading(true);
    try {
      const data = await api<{ savedSearches: SavedSearchRecord[] }>("/api/saved-searches");
      const decrypted = await Promise.all(data.savedSearches.map(async (record) => {
        try {
          const value: unknown = JSON.parse(await decryptSecret(record.encryptedPayload));
          if (!value || typeof value !== "object" || !("query" in value)) return null;
          const query = (value as { query?: unknown }).query;
          if (typeof query !== "string" || !query.trim() || query.length > 120) return null;
          return { id: record.id, query, createdAt: record.createdAt } satisfies SavedSearch;
        } catch {
          return null;
        }
      }));
      const valid = decrypted.filter((item): item is SavedSearch => item !== null);
      setSavedSearches(valid);
      if (valid.length !== data.savedSearches.length) toast.error("Algunas búsquedas no se pudieron descifrar. Comprueba tu clave cifrada en Contraseñas.");
    } catch (err) {
      showErrorToast(err);
    } finally {
      setSavedLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    const t = setTimeout(() => search(q), 250);
    return () => clearTimeout(t);
  }, [q, search]);

  useEffect(() => {
    if (!open) {
      setQ("");
      setResults([]);
      setSavedSearches([]);
      setKeyReady(false);
      return;
    }
    setKeyReady(Boolean(userId && hasVaultKey(userId)));
  }, [open, userId]);

  useEffect(() => {
    if (open && keyReady) void loadSavedSearches();
  }, [open, keyReady, loadSavedSearches]);

  async function saveSearch() {
    const query = q.trim().slice(0, 120);
    if (!query || !userId) return;
    if (!hasVaultKey(userId)) {
      setKeyReady(false);
      toast.error("Activa tu clave cifrada desde Contraseñas para guardar búsquedas privadas.");
      return;
    }
    if (savedSearches.some((saved) => saved.query === query)) {
      toast.info("Esta búsqueda ya está guardada.");
      return;
    }
    try {
      const encryptedPayload = await encryptSecret(JSON.stringify({ query }));
      const data = await api<{ savedSearch: { id: string; createdAt: string } }>("/api/saved-searches", {
        method: "POST",
        body: JSON.stringify({ encryptedPayload }),
      });
      setSavedSearches((prev) => [{ id: data.savedSearch.id, query, createdAt: data.savedSearch.createdAt }, ...prev]);
      toast.success("Búsqueda guardada cifrada");
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function deleteSavedSearch(id: string) {
    setDeletingId(id);
    try {
      await api("/api/saved-searches", { method: "DELETE", body: JSON.stringify({ id }) });
      setSavedSearches((prev) => prev.filter((saved) => saved.id !== id));
      toast.success("Búsqueda eliminada");
    } catch (err) {
      showErrorToast(err);
    } finally {
      setDeletingId(null);
    }
  }

  const iconFor = (t: string) => {
    const cls = "w-4 h-4";
    switch (t) {
      case "file": return <FileText className={cls} style={{ color: "var(--av-primary)" }} />;
      case "folder": return <Folder className={cls} style={{ color: "var(--av-primary)" }} />;
      case "note": return <StickyNote className={cls} style={{ color: "var(--av-primary)" }} />;
      case "credential": return <KeyRound className={cls} style={{ color: "var(--av-primary)" }} />;
      case "vault": return <Vault className={cls} style={{ color: "var(--av-primary)" }} />;
      default: return <Search className={cls} />;
    }
  };

  const alreadySaved = savedSearches.some((saved) => saved.query === q.trim());

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl p-0 overflow-hidden" aria-describedby={undefined}>
        <DialogHeader className="px-4 pt-4 pb-2">
          <DialogTitle className="sr-only">Búsqueda global</DialogTitle>
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                autoFocus
                placeholder="Buscar archivos, carpetas, notas, contraseñas, bóvedas..."
                className="pl-9 h-11 border-none shadow-none text-base"
                value={q}
                maxLength={120}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Texto de búsqueda"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 shrink-0"
              onClick={saveSearch}
              disabled={!q.trim() || !keyReady || alreadySaved}
              aria-label={alreadySaved ? "Búsqueda ya guardada" : "Guardar búsqueda actual"}
            >
              {alreadySaved ? <BookmarkCheck className="w-4 h-4" /> : <BookmarkPlus className="w-4 h-4" />}
              <span className="hidden sm:inline">{alreadySaved ? "Guardada" : "Guardar"}</span>
            </Button>
          </div>
        </DialogHeader>
        {q && !keyReady && (
          <p className="px-4 pb-2 -mt-1 text-xs text-muted-foreground">Activa tu clave cifrada desde Contraseñas para guardar búsquedas privadas.</p>
        )}
        <div className="max-h-[60vh] overflow-y-auto av-scroll border-t px-2 py-2 pb-4">
          {loading && q ? (
            <div className="px-2"><SkeletonList rows={3} /></div>
          ) : q && results.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">Sin resultados para &quot;{q}&quot;</p>
          ) : !q && !keyReady ? (
            <div className="text-center py-8 px-5 text-sm text-muted-foreground">
              <KeyRound className="w-5 h-5 mx-auto mb-2" />
              <p className="font-medium text-foreground">Búsquedas privadas y cifradas</p>
              <p className="text-xs mt-1">Para guardar o abrir búsquedas, activa primero tu clave cifrada en Contraseñas. El servidor solo conserva el texto cifrado.</p>
              <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => { setView("passwords"); onOpenChange(false); }}>
                Ir a Contraseñas
              </Button>
            </div>
          ) : !q && savedLoading ? (
            <div className="px-2"><SkeletonList rows={3} /></div>
          ) : !q && savedSearches.length > 0 ? (
            <div className="px-1 py-1">
              <p className="px-2 pb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Búsquedas guardadas</p>
              <ul className="space-y-0.5">
                {savedSearches.map((saved) => (
                  <li key={saved.id} className="flex items-center gap-2 rounded-lg hover:bg-accent">
                    <button type="button" className="flex-1 min-w-0 text-left px-3 py-2.5" onClick={() => setQ(saved.query)}>
                      <span className="block text-sm font-medium truncate">{saved.query}</span>
                      <span className="block text-xs text-muted-foreground">Guardada {timeAgo(saved.createdAt)}</span>
                    </button>
                    <button
                      type="button"
                      className="p-2 mr-1 rounded-md text-muted-foreground hover:text-destructive hover:bg-background disabled:opacity-50"
                      aria-label={`Eliminar búsqueda guardada: ${saved.query}`}
                      disabled={deletingId === saved.id}
                      onClick={() => void deleteSavedSearch(saved.id)}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : !q ? (
            <div className="text-center py-8 text-sm text-muted-foreground">
              <p className="font-medium">Busca en todo tu espacio</p>
              <p className="text-xs mt-1">Nombres de archivos, carpetas, notas, credenciales y bóvedas</p>
            </div>
          ) : (
            <ul className="space-y-0.5">
              {results.map((r) => (
                <li key={`${r.type}-${r.id}`}>
                  <button
                    className="w-full flex items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-accent text-left transition-colors"
                    onClick={() => { setView(TYPE_TARGET[r.type] ?? "dashboard"); onOpenChange(false); }}
                  >
                    {iconFor(r.type)}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{r.title}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {r.subtitle}
                        {r.size ? ` · ${formatBytes(r.size)}` : ""}
                        {r.date ? ` · ${timeAgo(r.date)}` : ""}
                      </p>
                    </div>
                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground border rounded px-1.5 py-0.5">{r.type}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
