"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, FileSearch, Loader2, LockKeyhole, Search, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/aegis";
import {
  clearLocalSearchSnapshot,
  findLocalTextMatches,
  LOCAL_SEARCH_FILE_LIST_LIMIT,
  LOCAL_SEARCH_MAX_DOCUMENTS,
  LOCAL_SEARCH_MAX_FILE_BYTES,
  LOCAL_SEARCH_MAX_QUERY_LENGTH,
  LOCAL_SEARCH_MAX_TOTAL_BYTES,
  localContentRequestPath,
  LocalContentReadError,
  planLocalContentSearch,
  readLocalContentResponse,
  type LocalSearchFile,
  type LocalSearchResult,
} from "@/lib/local-content-search";

type SearchSummary = {
  scanned: number;
  compatible: number;
  activeContent: number;
  unsupported: number;
  tooLarge: number;
  byteLimit: number;
  documentLimit: number;
  unreadable: number;
  failed: number;
  catalogMayBeTruncated: boolean;
};

type Props = {
  onClose: () => void;
  onOpenFile: (file: LocalSearchFile) => void;
  onVaultLocked: () => void;
};

export function LocalContentSearchDialog({ onClose, onOpenFile, onVaultLocked }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LocalSearchResult[]>([]);
  const [summary, setSummary] = useState<SearchSummary | null>(null);
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  function clearSensitiveState() {
    controllerRef.current?.abort();
    controllerRef.current = null;
    const cleared = clearLocalSearchSnapshot({ query, results });
    setQuery(cleared.query);
    setResults(cleared.results);
    setSummary(null);
    setError("");
    setProgress({ current: 0, total: 0 });
    setSearching(false);
  }

  function closeDialog() {
    clearSensitiveState();
    onClose();
  }

  async function searchContent() {
    const searchTerm = query.trim().slice(0, LOCAL_SEARCH_MAX_QUERY_LENGTH);
    if (!searchTerm || searching) return;

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setSearching(true);
    setResults([]);
    setSummary(null);
    setError("");
    setProgress({ current: 0, total: 0 });

    let currentText = "";
    try {
      // La consulta nunca forma parte de esta URL, del cuerpo ni de cabeceras de la solicitud.
      const catalogResponse = await fetch("/api/files?documents=1&sort=name", {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (catalogResponse.status === 423) {
        onVaultLocked();
        return;
      }
      if (!catalogResponse.ok) throw new Error("No se pudieron cargar los documentos autorizados.");
      const catalogPayload = await catalogResponse.json() as { files?: LocalSearchFile[] };
      const catalog = Array.isArray(catalogPayload.files) ? catalogPayload.files : [];
      const plan = planLocalContentSearch(catalog);
      setProgress({ current: 0, total: plan.files.length });

      const localResults: LocalSearchResult[] = [];
      let scanned = 0;
      let activeContent = plan.activeContentCount;
      let unsupported = plan.unsupportedCount;
      let tooLarge = plan.tooLargeCount;
      let byteLimit = plan.byteLimitCount;
      let unreadable = 0;
      let failed = 0;
      let bytesScanned = 0;

      for (let index = 0; index < plan.files.length; index += 1) {
        if (controller.signal.aborted) return;
        const file = plan.files[index];
        const remainingTotalBytes = LOCAL_SEARCH_MAX_TOTAL_BYTES - bytesScanned;
        if (remainingTotalBytes <= 0) {
          // No se descargan más archivos cuando se agota el presupuesto de contenido.
          byteLimit += plan.files.length - index;
          break;
        }
        const maxBytesForFile = Math.min(LOCAL_SEARCH_MAX_FILE_BYTES, remainingTotalBytes);
        setProgress({ current: index + 1, total: plan.files.length });

        try {
          const response = await fetch(localContentRequestPath(file.id), {
            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
          });
          if (response.status === 423) {
            onVaultLocked();
            return;
          }
          if (!response.ok) {
            if (response.status === 413) {
              if (maxBytesForFile < LOCAL_SEARCH_MAX_FILE_BYTES) byteLimit += 1;
              else tooLarge += 1;
            } else failed += 1;
            continue;
          }

          const content = await readLocalContentResponse(response, file, maxBytesForFile);
          currentText = content.text;
          bytesScanned += content.bytesRead;
          scanned += 1;
          const match = findLocalTextMatches(currentText, searchTerm);
          if (match.matchCount > 0) localResults.push({ file, ...match });
        } catch (readError) {
          if (controller.signal.aborted || (readError instanceof Error && readError.name === "AbortError")) return;
          if (readError instanceof LocalContentReadError) {
            if (readError.code === "active-content") activeContent += 1;
            else if (readError.code === "unsupported-mime") unsupported += 1;
            else if (readError.code === "too-large") {
              if (maxBytesForFile < LOCAL_SEARCH_MAX_FILE_BYTES) byteLimit += 1;
              else tooLarge += 1;
            }
            else if (readError.code === "invalid-utf8" || readError.code === "binary") unreadable += 1;
            else failed += 1;
          } else {
            failed += 1;
          }
        } finally {
          currentText = "";
        }
      }

      if (controller.signal.aborted) return;
      setResults(localResults);
      setSummary({
        scanned,
        compatible: plan.compatibleCount,
        activeContent,
        unsupported,
        tooLarge,
        byteLimit,
        documentLimit: plan.documentLimitCount,
        unreadable,
        failed,
        catalogMayBeTruncated: catalog.length >= LOCAL_SEARCH_FILE_LIST_LIMIT || plan.catalogMayBeTruncated,
      });
    } catch (searchError) {
      if (controller.signal.aborted || (searchError instanceof Error && searchError.name === "AbortError")) return;
      setError(searchError instanceof Error ? searchError.message : "No se pudo completar la búsqueda local.");
    } finally {
      currentText = "";
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setSearching(false);
      }
    }
  }

  function openResult(file: LocalSearchFile) {
    clearSensitiveState();
    onClose();
    onOpenFile(file);
  }

  const hasLimits = Boolean(summary && (
    summary.activeContent > 0 || summary.unsupported > 0 || summary.tooLarge > 0 || summary.byteLimit > 0 ||
    summary.documentLimit > 0 || summary.unreadable > 0 || summary.failed > 0 || summary.catalogMayBeTruncated
  ));
  const progressValue = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) closeDialog(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto av-scroll sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileSearch className="h-5 w-5" /> Buscar dentro de documentos</DialogTitle>
          <DialogDescription>Busca una frase o palabra en el texto de tus archivos compatibles.</DialogDescription>
        </DialogHeader>

        <div className="rounded-xl border border-emerald-300/70 bg-emerald-50/70 p-3 dark:border-emerald-900 dark:bg-emerald-950/20">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-300" />
            <p className="text-xs leading-relaxed text-emerald-950 dark:text-emerald-100">
              Privada y local: los documentos se solicitan con tu sesión y el texto se analiza solo en este navegador. La consulta no se envía al servidor ni se guarda; al cerrar, se limpian consulta y resultados.
            </p>
          </div>
        </div>

        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void searchContent(); }}>
          <Label htmlFor="local-content-query">Texto que quieres encontrar</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="local-content-query"
              value={query}
              onChange={(event) => setQuery(event.target.value.slice(0, LOCAL_SEARCH_MAX_QUERY_LENGTH))}
              placeholder="Ej. número de contrato o una frase"
              maxLength={LOCAL_SEARCH_MAX_QUERY_LENGTH}
              autoFocus
              autoComplete="off"
              disabled={searching}
            />
            <Button type="submit" disabled={searching || !query.trim()} style={{ background: "var(--av-accent)" }}>
              {searching ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Buscando…</> : <><Search className="mr-1.5 h-4 w-4" /> Buscar localmente</>}
            </Button>
          </div>
        </form>

        <p className="text-xs text-muted-foreground">
          Incluye TXT, Markdown y CSV UTF‑8 de archivos personales y bóvedas desbloqueadas. Máximo {LOCAL_SEARCH_MAX_DOCUMENTS} archivos, {formatBytes(LOCAL_SEARCH_MAX_FILE_BYTES)} por archivo y {formatBytes(LOCAL_SEARCH_MAX_TOTAL_BYTES)} por búsqueda. PDF, Office, HTML, SVG y JavaScript no se procesan.
        </p>

        {searching && (
          <div className="space-y-2" role="status" aria-live="polite">
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>Revisando el contenido localmente…</span>
              <span>{progress.current} / {progress.total}</span>
            </div>
            <Progress value={progressValue} className="h-2" />
          </div>
        )}

        {error && <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</p>}

        {summary && (
          <section className="space-y-3" aria-label="Resultados de búsqueda local">
            <div className={`rounded-xl border p-3 ${hasLimits ? "border-amber-300 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/20" : "border-emerald-300/70 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/20"}`} role="status">
              <div className="flex items-start gap-2.5">
                {hasLimits ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" /> : <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-300" />}
                <div className="space-y-1 text-xs leading-relaxed">
                  <p className="font-semibold">{hasLimits ? "Búsqueda parcial: algunos archivos no se revisaron" : "Búsqueda terminada dentro de los límites"}</p>
                  <p>Se revisaron {summary.scanned} de {summary.compatible} archivos de texto compatibles. {results.length} archivo{results.length === 1 ? " coincide" : "s coinciden"} con la consulta.</p>
                  {(summary.unsupported > 0 || summary.activeContent > 0 || summary.tooLarge > 0 || summary.byteLimit > 0 || summary.documentLimit > 0 || summary.unreadable > 0 || summary.failed > 0) && (
                    <p>
                      No revisados: {summary.unsupported > 0 && `${summary.unsupported} formato(s) sin parser compatible; `}
                      {summary.activeContent > 0 && `${summary.activeContent} HTML/SVG/JavaScript u otro contenido activo; `}
                      {summary.tooLarge > 0 && `${summary.tooLarge} por superar ${formatBytes(LOCAL_SEARCH_MAX_FILE_BYTES)}; `}
                      {summary.byteLimit > 0 && `${summary.byteLimit} por el límite total de ${formatBytes(LOCAL_SEARCH_MAX_TOTAL_BYTES)}; `}
                      {summary.documentLimit > 0 && `${summary.documentLimit} por el máximo de ${LOCAL_SEARCH_MAX_DOCUMENTS} archivos; `}
                      {summary.unreadable > 0 && `${summary.unreadable} no UTF‑8 o con bytes binarios; `}
                      {summary.failed > 0 && `${summary.failed} no disponibles o sin autorización`}
                    </p>
                  )}
                  {summary.catalogMayBeTruncated && <p>La lista de metadatos alcanzó el límite de {LOCAL_SEARCH_FILE_LIST_LIMIT}; podrían existir más archivos fuera de esta revisión.</p>}
                  <p className="flex items-center gap-1 text-muted-foreground"><LockKeyhole className="h-3 w-3" /> Solo se consideran archivos autorizados y bóvedas desbloqueadas en esta sesión.</p>
                </div>
              </div>
            </div>

            {results.length === 0 ? (
              <p className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">No se encontraron coincidencias entre los archivos que sí pudieron revisarse.</p>
            ) : (
              <div className="max-h-[34vh] space-y-2 overflow-y-auto pr-1 av-scroll" role="list" aria-label="Archivos coincidentes">
                {results.map((result) => (
                  <button
                    key={result.file.id}
                    type="button"
                    role="listitem"
                    onClick={() => openResult(result.file)}
                    className="w-full rounded-xl border bg-card p-3 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    aria-label={`Abrir ${result.file.name}, ${result.matchCount} coincidencias`}
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold">{result.file.name}</span>
                      <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">{result.matchCount} coincidencia{result.matchCount === 1 ? "" : "s"}</span>
                    </span>
                    <span className="mt-1 block space-y-1">
                      {result.snippets.map((snippet, index) => <span key={`${result.file.id}-${index}`} className="block break-words text-xs text-muted-foreground">…{snippet}…</span>)}
                    </span>
                    <span className="mt-2 block text-[11px] font-medium text-primary">Abrir archivo</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        <div className="flex justify-end border-t pt-3">
          <Button type="button" variant="outline" onClick={closeDialog}>{searching ? "Cancelar y cerrar" : "Cerrar"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
