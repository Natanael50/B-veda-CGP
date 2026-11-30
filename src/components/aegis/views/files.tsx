"use client";

/* Gestor de archivos: carpetas, subida, previsualización, favoritos, compartición, papelera */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAegis } from "../store";
import { ApiError, api, showErrorToast } from "../api-client";
import { formatBytes, timeAgo, FILE_CATEGORIES } from "@/lib/aegis";
import { isActiveContent } from "@/lib/active-content";
import { isReliableStorageSummary, storageUsagePercent, type StorageSummary } from "@/lib/storage-alerts";
import { fileRenameNameKey, fileRenameScopeKey, validateFileRenameName } from "@/lib/file-rename";
import { createWatermarkedImageCopy, isSupportedWatermarkMimeType, MAX_WATERMARK_EXPORT_BYTES, normalizeWatermarkMimeType, validateWatermarkExportInput } from "@/lib/watermark-export";
import { LocalContentSearchDialog } from "../local-content-search-dialog";
import { FileIcon, EmptyState, SkeletonList, SectionTitle, MediaIcon } from "../ui-shared";
import { StorageAlertNotice } from "../storage-alert-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Upload, FolderPlus, Folder, Grid3X3, List, Star, Download, MoreVertical, Pencil,
  Trash2, Share2, ChevronRight, Home, Search, X, CalendarClock, FolderInput, Copy, Eye, Check,
  ShieldCheck, ShieldAlert, Fingerprint, Undo2, Stamp, Loader2, FileSearch,
} from "lucide-react";
import { toast } from "sonner";

export type FileItemDTO = {
  id: string; name: string; mimeType: string; category: string; size: number;
  isFavorite: boolean; folderId: string | null; vaultId: string | null;
  expiresAt: string | null; updatedAt: string; createdAt: string;
};
type IntegrityResult = {
  status: "verified" | "mismatch" | "unverified" | "missing";
  currentSha256?: string;
  referenceSha256?: string | null;
  message?: string;
};
type ArchivePreviewDTO = {
  entries: { name: string; isDirectory: boolean; size: number; compressedSize: number }[];
  fileCount: number;
  totalUncompressedBytes: number;
  limits: { entries: number; fileBytes: number; totalUncompressedBytes: number };
};
const PERSONAL_ROOT = "__aegis_personal_root__";
const ACTIVE_VAULT_ROOT = "__aegis_active_vault_root__";
type BatchRenameUndoFile = {
  id: string; originalName: string; expectedName: string; expectedUpdatedAt: string;
  expectedFolderId: string | null; expectedVaultId: string | null;
};
type BatchRenameUndo = { count: number; files: BatchRenameUndoFile[] };
export type FolderDTO = { id: string; name: string; color: string; parentId: string | null; vaultId: string | null };

type Mode = "files" | "media" | "documents" | "favorites" | "recent";

export default function FilesView({ mode, storage }: { mode: Mode; storage?: StorageSummary | null }) {
  const { refreshKey, bumpRefresh, setUploadOpen, activeVault, setActiveVault, setUploadVault, setUploadFolderId, setView, user, fileNavigationTarget, clearFileNavigationTarget, locked } = useAegis();
  const [files, setFiles] = useState<FileItemDTO[]>([]);
  const [folders, setFolders] = useState<FolderDTO[]>([]);
  const [allFolders, setAllFolders] = useState<FolderDTO[]>([]);
  const [currentFolder, setCurrentFolder] = useState<string | null>(null);
  const [targetFileId, setTargetFileId] = useState<string | null>(null);
  const [viewStyle, setViewStyle] = useState<"grid" | "list">(mode === "media" ? "grid" : "list");
  const [sort, setSort] = useState("recent");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchRenameOpen, setBatchRenameOpen] = useState(false);
  const [batchRenameNames, setBatchRenameNames] = useState<Record<string, string>>({});
  const [batchRenameBusy, setBatchRenameBusy] = useState(false);
  const [lastRenameUndo, setLastRenameUndo] = useState<BatchRenameUndo | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [preview, setPreview] = useState<FileItemDTO | null>(null);
  const [integrity, setIntegrity] = useState<IntegrityResult | null>(null);
  const [integrityLoading, setIntegrityLoading] = useState(false);
  const [archivePreview, setArchivePreview] = useState<ArchivePreviewDTO | null>(null);
  const [archiveError, setArchiveError] = useState("");
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [extractFolderChoice, setExtractFolderChoice] = useState(PERSONAL_ROOT);
  const [extracting, setExtracting] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renameItem, setRenameItem] = useState<{ kind: "file" | "folder"; id: string; name: string } | null>(null);
  const [shareItem, setShareItem] = useState<FileItemDTO | FolderDTO | null>(null);
  const [watermarkPanelOpen, setWatermarkPanelOpen] = useState(false);
  const [watermarkText, setWatermarkText] = useState("AEGIS VAULT");
  const [watermarkBusy, setWatermarkBusy] = useState(false);
  const [watermarkError, setWatermarkError] = useState("");
  const [watermarkOutput, setWatermarkOutput] = useState<{ url: string; fileName: string } | null>(null);
  const [localContentSearchOpen, setLocalContentSearchOpen] = useState(false);
  const watermarkAbortControllerRef = useRef<AbortController | null>(null);
  const activeVaultRef = useRef(activeVault);

  const resetWatermarkExport = useCallback(() => {
    watermarkAbortControllerRef.current?.abort();
    watermarkAbortControllerRef.current = null;
    setWatermarkPanelOpen(false);
    setWatermarkBusy(false);
    setWatermarkError("");
    setWatermarkOutput(null);
  }, []);

  useEffect(() => {
    if (!watermarkOutput) return;
    return () => URL.revokeObjectURL(watermarkOutput.url);
  }, [watermarkOutput]);

  useEffect(() => { activeVaultRef.current = activeVault; }, [activeVault]);

  const expireActiveVault = useCallback(() => {
    activeVaultRef.current = null;
    setFiles([]);
    setFolders([]);
    setAllFolders([]);
    setCurrentFolder(null);
    setSelected(new Set());
    setBatchRenameOpen(false);
    setBatchRenameNames({});
    setLastRenameUndo(null);
    setPreview(null);
    setLocalContentSearchOpen(false);
    setShareItem(null);
    setRenameItem(null);
    setNewFolderOpen(false);
    setNewFolderName("");
    resetWatermarkExport();
    setUploadOpen(false);
    setUploadVault(null);
    setUploadFolderId(null);
    setActiveVault(null);
    setView("vaults");
    toast.error("El acceso temporal venció. Desbloquea la bóveda para continuar.");
  }, [resetWatermarkExport, setActiveVault, setUploadOpen, setUploadVault, setUploadFolderId, setView]);

  useEffect(() => {
    setLocalContentSearchOpen(false);
  }, [activeVault?.id, locked]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (mode === "files") { if (currentFolder) params.set("folderId", currentFolder); }
      if (mode === "files" && activeVault) params.set("vaultId", activeVault.id);
      if (mode === "media") params.set("media", "1");
      if (mode === "documents") params.set("documents", "1");
      if (mode === "favorites") params.set("favorite", "1");
      if (mode === "recent") params.set("sort", "recent");
      params.set("sort", sort);
      const folderParams = new URLSearchParams({ all: "1" });
      const [fRes, allFRes] = await Promise.all([
        api<{ files: FileItemDTO[] }>(`/api/files?${params}`),
        api<{ folders: FolderDTO[] }>(`/api/folders?${folderParams}`),
      ]);
      let rootFolders: FolderDTO[] = [];
      if (mode === "files" && currentFolder === null) {
        const rootParams = new URLSearchParams();
        if (!currentFolder) rootParams.set("parentId", "root");
        if (activeVault) rootParams.set("vaultId", activeVault.id);
        const fRes2 = await api<{ folders: FolderDTO[] }>(`/api/folders?${rootParams}`);
        rootFolders = fRes2.folders;
      }
      if (activeVault && (activeVaultRef.current?.id !== activeVault.id || activeVaultRef.current?.expiresAt !== activeVault.expiresAt)) return;
      setFiles(fRes.files);
      setAllFolders(allFRes.folders);
      setFolders(rootFolders);
    } catch (err) {
      if (err instanceof ApiError && err.status === 423 && activeVault) {
        expireActiveVault();
      } else showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, [mode, currentFolder, sort, activeVault, expireActiveVault]);

  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => {
    if (mode !== "files" || !fileNavigationTarget) return;
    setCurrentFolder(fileNavigationTarget.folderId);
    setSearch("");
    setTargetFileId(fileNavigationTarget.fileId);
    clearFileNavigationTarget();
  }, [mode, fileNavigationTarget, clearFileNavigationTarget]);
  useEffect(() => {
    if (!preview?.name.toLowerCase().endsWith(".zip")) {
      setArchivePreview(null);
      setArchiveError("");
      setArchiveLoading(false);
      return;
    }
    const controller = new AbortController();
    setArchivePreview(null);
    setArchiveError("");
    setArchiveLoading(true);
    fetch(`/api/files/${preview.id}/archive`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(String(payload.error ?? "No se pudo leer el ZIP."));
        return payload.archive as ArchivePreviewDTO;
      })
      .then(setArchivePreview)
      .catch((error) => {
        if (error instanceof Error && error.name === "AbortError") return;
        setArchiveError(error instanceof Error ? error.message : "No se pudo leer el ZIP.");
      })
      .finally(() => { if (!controller.signal.aborted) setArchiveLoading(false); });
    return () => controller.abort();
  }, [preview?.id, preview?.name]);
  useEffect(() => {
    setUploadFolderId(mode === "files" ? currentFolder : null);
  }, [currentFolder, mode, setUploadFolderId]);
  useEffect(() => {
    if (!activeVault?.expiresAt) return;
    const expiresAt = Date.parse(activeVault.expiresAt);
    if (!Number.isFinite(expiresAt)) return;
    const timeout = window.setTimeout(() => {
      expireActiveVault();
    }, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [activeVault, expireActiveVault]);
  useEffect(() => { setSelected(new Set()); }, [currentFolder, mode]);

  const shownFiles = useMemo(() => {
    let list = files;
    if (search.trim()) list = list.filter((f) => f.name.toLowerCase().includes(search.toLowerCase()));
    if (categoryFilter) list = list.filter((f) => f.category === categoryFilter);
    return list;
  }, [files, search, categoryFilter]);

  const selectedFiles = useMemo(() => files.filter((file) => selected.has(file.id)), [files, selected]);
  const batchRenameDraft = useMemo(() => {
    const draft = selectedFiles.map((file) => ({ file, result: validateFileRenameName(batchRenameNames[file.id] ?? file.name) }));
    const changedIds = new Set(draft.flatMap(({ file, result }) => result.ok && result.value !== file.name ? [file.id] : []));
    const occupied = new Set(
      files.filter((file) => !changedIds.has(file.id))
        .map((file) => `${fileRenameScopeKey(file)}\u0000${fileRenameNameKey(file.name)}`),
    );
    const targets = new Set<string>();
    return draft.map((item) => {
      if (!item.result.ok) return { ...item, issue: item.result.message };
      if (item.result.value === item.file.name) return { ...item, issue: null };
      const key = `${fileRenameScopeKey(item.file)}\u0000${fileRenameNameKey(item.result.value)}`;
      if (occupied.has(key) || targets.has(key)) return { ...item, issue: "Ese nombre ya está en uso en la misma carpeta." };
      targets.add(key);
      return { ...item, issue: null };
    });
  }, [selectedFiles, batchRenameNames, files]);
  const batchRenameChangeCount = batchRenameDraft.filter(({ file, result }) => result.ok && result.value !== file.name).length;
  const batchRenameReady = selectedFiles.length > 0 && selectedFiles.length <= 100 && batchRenameChangeCount > 0 && batchRenameDraft.every((item) => !item.issue);

  const title = { files: "Mis archivos", media: "Fotos y vídeos", documents: "Documentos", favorites: "Favoritos", recent: "Recientes" }[mode];

  function openUpload() {
    setUploadVault(mode === "files" ? activeVault : null);
    setUploadFolderId(mode === "files" ? currentFolder : null);
    setUploadOpen(true);
  }

  async function createFolder() {
    if (!newFolderName.trim()) return;
    try {
      await api("/api/folders", { method: "POST", body: JSON.stringify({ name: newFolderName, parentId: mode === "files" ? currentFolder : null, ...(activeVault ? { vaultId: activeVault.id } : {}) }) });
      setNewFolderOpen(false);
      setNewFolderName("");
      toast.success("Carpeta creada");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function toggleFavorite(f: FileItemDTO) {
    try {
      await api("/api/files", { method: "PATCH", body: JSON.stringify({ id: f.id, isFavorite: !f.isFavorite }) });
      setFiles((prev) => prev.map((x) => (x.id === f.id ? { ...x, isFavorite: !x.isFavorite } : x)));
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function download(f: FileItemDTO) {
    window.location.href = `/api/files/${f.id}/content?download=1`;
    toast.success(`Descargando "${f.name}"`);
  }

  async function generateWatermarkPreview() {
    if (!preview || watermarkBusy) return;
    let declaredMimeType: string;
    try {
      declaredMimeType = validateWatermarkExportInput(preview.name, preview.mimeType, preview.size);
    } catch (error) {
      setWatermarkError(error instanceof Error ? error.message : "El archivo no se puede exportar con marca de agua.");
      return;
    }
    const text = watermarkText.trim();
    if (!text) {
      setWatermarkError("Escribe el texto que llevará la marca de agua.");
      return;
    }

    const controller = new AbortController();
    watermarkAbortControllerRef.current?.abort();
    watermarkAbortControllerRef.current = controller;
    setWatermarkBusy(true);
    setWatermarkError("");
    setWatermarkOutput(null);
    try {
      const response = await fetch(`/api/files/${encodeURIComponent(preview.id)}/content`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("No se pudo leer la imagen original desde AEGIS VAULT.");
      const responseMimeType = normalizeWatermarkMimeType(response.headers.get("content-type") ?? "");
      if (responseMimeType !== declaredMimeType) {
        throw new Error("El tipo de imagen guardado no coincide con el contenido; no se generó ninguna copia.");
      }
      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_WATERMARK_EXPORT_BYTES) {
        throw new Error("La imagen supera el límite de 20 MiB para exportar una copia con marca de agua.");
      }

      const sourceBlob = await response.blob();
      const actualMimeType = validateWatermarkExportInput(preview.name, responseMimeType, sourceBlob.size);
      if (actualMimeType !== declaredMimeType) throw new Error("El tipo de la imagen cambió durante la descarga.");
      const result = await createWatermarkedImageCopy(sourceBlob, preview.name, actualMimeType, text, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setWatermarkOutput({ url: URL.createObjectURL(result.blob), fileName: result.fileName });
    } catch (error) {
      if (!controller.signal.aborted) {
        setWatermarkError(error instanceof Error ? error.message : "No se pudo crear la copia con marca de agua.");
      }
    } finally {
      if (watermarkAbortControllerRef.current === controller) {
        watermarkAbortControllerRef.current = null;
        setWatermarkBusy(false);
      }
    }
  }

  function cancelWatermarkExport() {
    const controller = watermarkAbortControllerRef.current;
    if (!controller) return;
    watermarkAbortControllerRef.current = null;
    controller.abort();
    setWatermarkBusy(false);
    setWatermarkError("Exportación cancelada. No se creó ninguna copia.");
  }

  function closeWatermarkPanel() {
    if (watermarkAbortControllerRef.current) cancelWatermarkExport();
    setWatermarkPanelOpen(false);
    setWatermarkError("");
    setWatermarkOutput(null);
  }

  async function deleteItems(ids: string[], kind: "file" | "folder", permanent = false) {
    if (permanent && !confirm(kind === "file" ? "¿Eliminar permanentemente estos archivos? Esta acción no se puede deshacer." : "¿Eliminar permanentemente esta carpeta y su contenido?")) return;
    try {
      for (const id of ids) {
        await api("/api/files".replace("files", kind === "file" ? "files" : "folders"), { method: "DELETE", body: JSON.stringify({ id, permanent }) });
      }
      toast.success(permanent ? "Eliminado permanentemente" : "Enviado a la papelera");
      setSelected(new Set());
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function moveItem(f: FileItemDTO, folderId: string | null) {
    try {
      await api("/api/files", { method: "PATCH", body: JSON.stringify({ id: f.id, folderId }) });
      toast.success("Archivo movido");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function setExpiry(f: FileItemDTO, days: number | null) {
    try {
      const expiresAt = days ? new Date(Date.now() + days * 86400000).toISOString() : null;
      await api("/api/files", { method: "PATCH", body: JSON.stringify({ id: f.id, expiresAt }) });
      toast.success(days ? `Vencimiento en ${days} días` : "Vencimiento eliminado");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function doRename() {
    if (!renameItem || !renameItem.name.trim()) return;
    try {
      await api(renameItem.kind === "file" ? "/api/files" : "/api/folders", { method: "PATCH", body: JSON.stringify({ id: renameItem.id, name: renameItem.name }) });
      toast.success("Renombrado");
      setRenameItem(null);
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  function openBatchRename() {
    if (selectedFiles.length === 0 || selectedFiles.length > 100) return;
    setBatchRenameNames(Object.fromEntries(selectedFiles.map((file) => [file.id, file.name])));
    setBatchRenameOpen(true);
  }

  async function applyBatchRename() {
    if (!batchRenameReady || batchRenameBusy) return;
    setBatchRenameBusy(true);
    try {
      const filesToRename = batchRenameDraft
        .filter(({ file, result }) => result.ok && result.value !== file.name)
        .map(({ file, result }) => {
          if (!result.ok) return null;
          return {
            id: file.id,
            name: result.value,
            expectedName: file.name,
            expectedUpdatedAt: file.updatedAt,
            expectedFolderId: file.folderId,
            expectedVaultId: file.vaultId,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
      const response = await api<{ renamed: number; undo: { files: BatchRenameUndoFile[] } }>("/api/files/batch-rename", {
        method: "POST",
        body: JSON.stringify({ action: "rename", files: filesToRename }),
      });
      setLastRenameUndo({ count: response.renamed, files: response.undo.files });
      setBatchRenameOpen(false);
      setBatchRenameNames({});
      setSelected(new Set());
      toast.success(`${response.renamed} archivo${response.renamed === 1 ? " renombrado" : "s renombrados"}`);
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setBatchRenameBusy(false);
    }
  }

  async function undoBatchRename() {
    if (!lastRenameUndo || undoBusy) return;
    setUndoBusy(true);
    try {
      await api<{ ok: boolean; undone: number }>("/api/files/batch-rename", {
        method: "POST",
        body: JSON.stringify({ action: "undo", files: lastRenameUndo.files }),
      });
      toast.success(`Se deshizo el cambio de ${lastRenameUndo.count} archivo${lastRenameUndo.count === 1 ? "" : "s"}`);
      setLastRenameUndo(null);
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setUndoBusy(false);
    }
  }

  function openPreview(file: FileItemDTO) {
    resetWatermarkExport();
    setPreview(file);
    setIntegrity(null);
    const accessibleCurrentFolder = currentFolder && allFolders.some((folder) => folder.id === currentFolder);
    setExtractFolderChoice(accessibleCurrentFolder ? currentFolder : activeVault ? ACTIVE_VAULT_ROOT : PERSONAL_ROOT);
  }

  async function verifyIntegrity() {
    if (!preview) return;
    setIntegrity(null);
    setIntegrityLoading(true);
    try {
      const result = await api<IntegrityResult>(`/api/files/${preview.id}/integrity`);
      setIntegrity(result);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && err.data.status === "missing") {
        setIntegrity({ status: "missing", message: String(err.data.error ?? "El contenido del archivo no está disponible.") });
      } else {
        showErrorToast(err);
      }
    } finally {
      setIntegrityLoading(false);
    }
  }

  async function extractArchive() {
    if (!preview || !archivePreview || archiveLoading || archiveError || extracting || archivePreview.fileCount === 0) return;
    const destination = extractFolderChoice === ACTIVE_VAULT_ROOT
      ? { folderId: null, vaultId: activeVault?.id ?? null }
      : extractFolderChoice === PERSONAL_ROOT
        ? { folderId: null, vaultId: null }
        : { folderId: extractFolderChoice, vaultId: null };
    setExtracting(true);
    try {
      const result = await api<{ extracted: number }>(`/api/files/${preview.id}/archive`, {
        method: "POST",
        body: JSON.stringify(destination),
      });
      toast.success(`Se extrajeron ${result.extracted} archivo${result.extracted === 1 ? "" : "s"}`);
      setPreview(null);
      setIntegrity(null);
      bumpRefresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 423 && activeVault) expireActiveVault();
      else showErrorToast(err);
    } finally {
      setExtracting(false);
    }
  }

  function folderDestinationLabel(folder: FolderDTO) {
    const byId = new Map(allFolders.map((item) => [item.id, item]));
    const segments = [folder.name];
    let parentId = folder.parentId;
    let folderVaultId = folder.vaultId;
    const seen = new Set([folder.id]);
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) break;
      segments.push(parent.name);
      folderVaultId ??= parent.vaultId;
      parentId = parent.parentId;
    }
    const scopeLabel = folderVaultId ? (activeVault?.id === folderVaultId ? activeVault.name : "Bóveda") : "Personal";
    return `${scopeLabel} · ${segments.reverse().join(" / ")}`;
  }

  function fileRow(f: FileItemDTO) {
    const isSel = selected.has(f.id);
    const isTarget = targetFileId === f.id;
    return (
      <div key={f.id} className={`flex items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 transition-colors ${isSel ? "border-primary" : "hover:bg-accent/60"} ${isTarget ? "border-primary ring-2 ring-primary/30" : ""}`}>
        <input type="checkbox" className="accent-[var(--av-accent)]" checked={isSel} onChange={() => {
          const next = new Set(selected);
          if (isSel) next.delete(f.id); else next.add(f.id);
          setSelected(next);
        }} aria-label={`Seleccionar ${f.name}`} />
        <button className="flex items-center gap-3 flex-1 min-w-0 text-left" onClick={() => openPreview(f)}>
          <FileIcon category={f.category} size={24} />
          <div className="min-w-0">
            <p className="text-sm font-medium truncate">{f.name}</p>
            <p className="text-xs text-muted-foreground">{formatBytes(f.size)} · {timeAgo(f.updatedAt)}</p>
            {isTarget && <p className="mt-0.5 text-[11px] font-medium text-primary">Elegido en la revisión de duplicados</p>}
          </div>
        </button>
        {f.expiresAt && (
          <span className="hidden sm:inline-flex items-center gap-1 text-[10px] text-amber-700 bg-amber-100 dark:bg-amber-900/50 dark:text-amber-300 rounded-full px-2 py-0.5">
            <CalendarClock className="w-3 h-3" /> {new Date(f.expiresAt).toLocaleDateString("es-MX")}
          </span>
        )}
        <button onClick={() => toggleFavorite(f)} aria-label="Favorito" className="p-1.5 rounded-lg hover:bg-accent">
          <Star className={`w-4 h-4 ${f.isFavorite ? "text-amber-400 fill-amber-400" : "text-muted-foreground"}`} />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="p-1.5 rounded-lg hover:bg-accent" aria-label="Más acciones"><MoreVertical className="w-4 h-4" /></button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={() => openPreview(f)}><Eye className="w-4 h-4 mr-2" /> Previsualizar</DropdownMenuItem>
            <DropdownMenuItem onClick={() => download(f)}><Download className="w-4 h-4 mr-2" /> Descargar</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setShareItem(f)}><Share2 className="w-4 h-4 mr-2" /> Compartir / invitación</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setRenameItem({ kind: "file", id: f.id, name: f.name })}><Pencil className="w-4 h-4 mr-2" /> Renombrar</DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger><FolderInput className="w-4 h-4 mr-2" /> Mover a...</DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-60 overflow-y-auto av-scroll">
                <DropdownMenuItem onClick={() => moveItem(f, null)}><Home className="w-4 h-4 mr-2" /> Raíz</DropdownMenuItem>
                {allFolders.filter((fo) => fo.id !== f.folderId).map((fo) => (
                  <DropdownMenuItem key={fo.id} onClick={() => moveItem(f, fo.id)}><Folder className="w-4 h-4 mr-2" style={{ color: fo.color }} /> {fo.name}</DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger><CalendarClock className="w-4 h-4 mr-2" /> Vencimiento</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {[30, 90, 365].map((d) => (
                  <DropdownMenuItem key={d} onClick={() => setExpiry(f, d)}>En {d} días</DropdownMenuItem>
                ))}
                {f.expiresAt && <DropdownMenuItem onClick={() => setExpiry(f, null)}>Quitar vencimiento</DropdownMenuItem>}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-red-600" onClick={() => deleteItems([f.id], "file")}><Trash2 className="w-4 h-4 mr-2" /> Eliminar</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }

  function fileCard(f: FileItemDTO) {
    const isMedia = f.category === "imagen" || f.category === "video";
    return (
      <div key={f.id} className="group relative rounded-xl border bg-card overflow-hidden hover:shadow-md transition-shadow av-fade-up">
        <button className="w-full aspect-square block relative" onClick={() => openPreview(f)} aria-label={`Abrir ${f.name}`}>
          {isMedia ? (
            <img src={`/api/files/${f.id}/content`} alt={f.name} loading="lazy" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center" style={{ background: "color-mix(in srgb, var(--av-primary) 6%, transparent)" }}>
              <FileIcon category={f.category} size={42} />
            </div>
          )}
        </button>
        <div className="p-2.5">
          <p className="text-xs font-medium truncate" title={f.name}>{f.name}</p>
          <p className="text-[10px] text-muted-foreground">{formatBytes(f.size)}</p>
        </div>
        <button
          className={`absolute top-2 right-2 p-1.5 rounded-lg bg-card/90 border shadow-sm ${f.isFavorite ? "text-amber-400" : "text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity"}`}
          onClick={() => toggleFavorite(f)}
          aria-label="Favorito"
        >
          <Star className={`w-3.5 h-3.5 ${f.isFavorite ? "fill-amber-400" : ""}`} />
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <SectionTitle
        title={mode === "files" && activeVault ? activeVault.name : title}
        subtitle={mode === "files" && activeVault ? "Archivos y carpetas de esta bóveda" : mode === "files"
          ? currentFolder ? allFolders.find((f) => f.id === currentFolder)?.name : "Organiza todos tus archivos y carpetas"
          : { media: "Tu biblioteca de imágenes y vídeos", documents: "PDF, documentos, hojas de cálculo y más", favorites: "Todo lo que marcaste como favorito", recent: "Los archivos que tocaste más recientemente" }[mode]}
        right={
          <>
            {mode === "files" && (
              <Button variant="outline" onClick={() => setNewFolderOpen(true)}><FolderPlus className="w-4 h-4 mr-1" /> Carpeta</Button>
            )}
            {mode === "files" && activeVault && <Button variant="ghost" onClick={() => setActiveVault(null)}>Ver todos</Button>}
            <Button onClick={openUpload} style={{ background: "var(--av-accent)" }}><Upload className="w-4 h-4 mr-1" /> Subir</Button>
          </>
        }
      />

      {mode === "files" && !activeVault && !currentFolder && isReliableStorageSummary(storage) && (
        <section className="av-card space-y-2" aria-label="Centro de almacenamiento">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="font-semibold">Almacenamiento de la cuenta</span>
            <span className="text-muted-foreground">{storageUsagePercent(storage)}% usado</span>
          </div>
          <Progress value={storageUsagePercent(storage) ?? 0} className="h-2" />
          <p className="text-xs text-muted-foreground">{formatBytes(storage.used)} de {formatBytes(storage.limit)}</p>
          <StorageAlertNotice storage={storage} thresholds={user?.storageAlertThresholds} onManage={() => setView("trash")} actionLabel="Revisar papelera" />
        </section>
      )}

      {/* Migas de pan */}
      {mode === "files" && currentFolder && (
        <nav className="flex items-center gap-1 text-sm" aria-label="Ruta de navegación">
          <button className="flex items-center gap-1 hover:underline" onClick={() => setCurrentFolder(null)}><Home className="w-3.5 h-3.5" /> Raíz</button>
          <ChevronRight className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="font-medium">{allFolders.find((f) => f.id === currentFolder)?.name ?? "Carpeta"}</span>
        </nav>
      )}

      {/* Controles */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-52 max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <Input placeholder="Buscar aquí..." className="pl-8 h-9" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar archivos" />
        </div>
        {mode === "files" && (
          <Button type="button" variant="outline" className="h-9" onClick={() => setLocalContentSearchOpen(true)}>
            <FileSearch className="mr-1.5 h-4 w-4" /> Buscar en contenido
          </Button>
        )}
        {mode !== "favorites" && mode !== "recent" && (
          <Select value={categoryFilter || "all"} onValueChange={(v) => setCategoryFilter(v === "all" ? "" : v)}>
            <SelectTrigger className="w-44 h-9" aria-label="Filtrar por categoría"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas las categorías</SelectItem>
              {Object.entries(FILE_CATEGORIES).map(([k, v]) => (
                <SelectItem key={k} value={k}>{v.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger className="w-36 h-9" aria-label="Ordenar"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="recent">Más recientes</SelectItem>
            <SelectItem value="name">Nombre</SelectItem>
            <SelectItem value="size">Tamaño</SelectItem>
            <SelectItem value="type">Tipo</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex rounded-lg border overflow-hidden ml-auto" role="group" aria-label="Estilo de vista">
          <button className={`p-2 ${viewStyle === "grid" ? "bg-accent" : ""}`} onClick={() => setViewStyle("grid")} aria-label="Vista de cuadrícula"><Grid3X3 className="w-4 h-4" /></button>
          <button className={`p-2 ${viewStyle === "list" ? "bg-accent" : ""}`} onClick={() => setViewStyle("list")} aria-label="Vista de lista"><List className="w-4 h-4" /></button>
        </div>
      </div>

      {lastRenameUndo && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300/70 bg-emerald-50/70 px-4 py-3 dark:border-emerald-900 dark:bg-emerald-950/20" role="status">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">Renombraste {lastRenameUndo.count} archivo{lastRenameUndo.count === 1 ? "" : "s"}.</p>
            <p className="text-xs text-muted-foreground">El contenido sigue intacto. Puedes deshacer si los archivos no han cambiado.</p>
          </div>
          <Button size="sm" variant="outline" onClick={undoBatchRename} disabled={undoBusy}>
            <Undo2 className="w-3.5 h-3.5 mr-1" /> {undoBusy ? "Deshaciendo..." : "Deshacer"}
          </Button>
          <button className="rounded-md p-1.5 text-muted-foreground hover:bg-accent" onClick={() => setLastRenameUndo(null)} aria-label="Cerrar opción de deshacer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Acciones por lotes */}
      {selected.size > 0 && (
        <div className="rounded-xl border bg-accent px-4 py-2.5 flex flex-wrap items-center gap-3 av-fade-up">
          <span className="text-sm font-medium">{selected.size} seleccionado(s)</span>
          {mode === "files" && (
            <Button size="sm" variant="outline" onClick={openBatchRename} disabled={selectedFiles.length === 0 || selectedFiles.length > 100}>
              <Pencil className="w-3.5 h-3.5 mr-1" /> Renombrar seleccionados
            </Button>
          )}
          {mode === "files" && selectedFiles.length > 100 && <span className="text-xs text-muted-foreground">Máximo 100 archivos por lote.</span>}
          <Button size="sm" variant="outline" onClick={() => deleteItems(Array.from(selected), "file")}><Trash2 className="w-3.5 h-3.5 mr-1" /> A papelera</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}><X className="w-3.5 h-3.5 mr-1" /> Deseleccionar</Button>
        </div>
      )}

      {loading ? (
        <SkeletonList rows={6} />
      ) : (
        <>
          {/* Carpetas */}
          {mode === "files" && !currentFolder && folders.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground mb-2">Carpetas</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
                {folders.map((fo) => (
                  <button key={fo.id} onClick={() => setCurrentFolder(fo.id)} className="flex items-center gap-2.5 rounded-xl border bg-card p-3.5 hover:bg-accent transition-colors text-left av-fade-up">
                    <Folder className="w-9 h-9 shrink-0" style={{ color: fo.color }} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{fo.name}</p>
                      <p className="text-[10px] text-muted-foreground">Carpeta</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Archivos */}
          {shownFiles.length === 0 && folders.length === 0 ? (
            <EmptyState
              title={search || categoryFilter ? "Sin resultados" : "Todavía no hay nada aquí"}
              subtitle={search || categoryFilter ? "Prueba con otros filtros o búsqueda." : "Sube tu primer archivo o crea una carpeta para empezar."}
              action={<Button onClick={openUpload} style={{ background: "var(--av-accent)" }}><Upload className="w-4 h-4 mr-1" /> Subir archivo</Button>}
            />
          ) : viewStyle === "list" ? (
            <div className="space-y-1.5">{shownFiles.map(fileRow)}</div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">{shownFiles.map(fileCard)}</div>
          )}
        </>
      )}

      {/* Nueva carpeta */}
      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>Nueva carpeta</DialogTitle></DialogHeader>
          <Label htmlFor="folder-name">Nombre</Label>
          <Input id="folder-name" value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)} placeholder="Ej. Documentos 2024" autoFocus
            onKeyDown={(e) => { if (e.key === "Enter") createFolder(); }} />
          <Button className="mt-2" onClick={createFolder} style={{ background: "var(--av-accent)" }}>Crear carpeta</Button>
        </DialogContent>
      </Dialog>

      {/* Renombrar */}
      <Dialog open={Boolean(renameItem)} onOpenChange={(b) => !b && setRenameItem(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>Renombrar</DialogTitle></DialogHeader>
          <Label htmlFor="rename-input">Nuevo nombre</Label>
          <Input id="rename-input" value={renameItem?.name ?? ""} onChange={(e) => setRenameItem(renameItem ? { ...renameItem, name: e.target.value } : null)} autoFocus
            onKeyDown={(e) => { if (e.key === "Enter") doRename(); }} />
          <Button className="mt-2" onClick={doRename} style={{ background: "var(--av-accent)" }}>Guardar</Button>
        </DialogContent>
      </Dialog>

      {/* Renombrado por lotes: la lista editable también funciona como previsualización antes de confirmar. */}
      <Dialog open={batchRenameOpen} onOpenChange={setBatchRenameOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto av-scroll">
          <DialogHeader>
            <DialogTitle>Renombrar archivos seleccionados</DialogTitle>
            <DialogDescription>Revisa cada nombre resultante antes de confirmar. Solo cambia el nombre; el contenido de los archivos no se modifica.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {batchRenameDraft.map(({ file, result, issue }) => (
              <div key={file.id} className="grid gap-2 rounded-xl border bg-card p-3 sm:grid-cols-2 sm:gap-4">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Nombre actual</p>
                  <p className="mt-1 truncate text-sm" title={file.name}>{file.name}</p>
                </div>
                <div className="min-w-0">
                  <Label htmlFor={`batch-rename-${file.id}`} className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Nombre resultante</Label>
                  <Input
                    id={`batch-rename-${file.id}`}
                    className="mt-1"
                    value={batchRenameNames[file.id] ?? file.name}
                    onChange={(event) => setBatchRenameNames((current) => ({ ...current, [file.id]: event.target.value }))}
                    aria-invalid={Boolean(issue)}
                  />
                  {issue ? (
                    <p className="mt-1 text-xs text-destructive" role="alert">{issue}</p>
                  ) : result.ok ? (
                    <p className="mt-1 truncate text-xs text-muted-foreground" title={result.value}>Quedará como: {result.value}</p>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setBatchRenameOpen(false)} disabled={batchRenameBusy}>Cancelar</Button>
            <Button onClick={applyBatchRename} disabled={!batchRenameReady || batchRenameBusy} style={{ background: "var(--av-accent)" }}>
              {batchRenameBusy ? "Aplicando..." : `Confirmar ${batchRenameChangeCount} cambio${batchRenameChangeCount === 1 ? "" : "s"}`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Previsualización */}
      <Dialog open={Boolean(preview)} onOpenChange={(b) => { if (!b) { resetWatermarkExport(); setPreview(null); setIntegrity(null); } }}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto av-scroll">
          {preview && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 truncate"><FileIcon category={preview.category} size={20} /> {preview.name}</DialogTitle>
                <DialogDescription>{formatBytes(preview.size)} · Creado {timeAgo(preview.createdAt)}</DialogDescription>
              </DialogHeader>
              <section className="rounded-xl border bg-muted/30 p-3.5" aria-label="Verificación de integridad del archivo">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">Integridad del archivo</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Compara el SHA-256 actual con la huella guardada al subirlo.</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={verifyIntegrity} disabled={integrityLoading}>
                    {integrityLoading ? <Fingerprint className="w-4 h-4 animate-pulse" /> : <ShieldCheck className="w-4 h-4" />}
                    {integrityLoading ? "Comprobando..." : "Verificar SHA-256"}
                  </Button>
                </div>
                {integrity && (
                  <div
                    className={`mt-3 rounded-lg border p-3 text-sm ${integrity.status === "verified" ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300" : integrity.status === "mismatch" || integrity.status === "missing" ? "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300" : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"}`}
                    role="status"
                    aria-live="polite"
                  >
                    <div className="flex items-start gap-2">
                      {integrity.status === "verified" ? <ShieldCheck className="w-4 h-4 mt-0.5 shrink-0" /> : integrity.status === "mismatch" || integrity.status === "missing" ? <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" /> : <Fingerprint className="w-4 h-4 mt-0.5 shrink-0" />}
                      <p>{integrity.message ?? "No hay una huella SHA-256 de referencia confiable."}</p>
                    </div>
                    {integrity.referenceSha256 && (
                      <p className="mt-2 text-xs">Referencia guardada: <code className="block break-all font-mono mt-1">{integrity.referenceSha256}</code></p>
                    )}
                    {integrity.currentSha256 && (
                      <p className="mt-2 text-xs">Huella actual: <code className="block break-all font-mono mt-1">{integrity.currentSha256}</code></p>
                    )}
                    {integrity.status === "unverified" && <p className="mt-2 text-xs">En archivos antiguos sin referencia, esta huella solo describe el contenido de ahora; no confirma que no se haya modificado antes.</p>}
                  </div>
                )}
              </section>
              {preview.name.toLowerCase().endsWith(".zip") ? (
                <section className="space-y-4 rounded-xl border p-4" aria-label="Contenido del archivo ZIP">
                  <div>
                    <h3 className="text-sm font-semibold">Contenido del ZIP</h3>
                    <p className="mt-1 text-xs text-muted-foreground">Se muestra el listado primero. No se extrae nada hasta que pulses el botón.</p>
                  </div>
                  {archiveLoading && <p className="text-sm text-muted-foreground" role="status">Revisando estructura y límites del archivo…</p>}
                  {archiveError && <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{archiveError}</p>}
                  {archivePreview && (
                    <>
                      <div className="rounded-lg bg-muted/50 px-3 py-2 text-xs">
                        <span className="font-medium">{archivePreview.fileCount} archivos</span>
                        <span className="text-muted-foreground"> · {archivePreview.entries.length} entradas · {formatBytes(archivePreview.totalUncompressedBytes)} expandidos</span>
                      </div>
                      <div className="max-h-56 overflow-y-auto rounded-lg border av-scroll" role="list" aria-label="Entradas del ZIP">
                        {archivePreview.entries.map((entry) => (
                          <div key={entry.name} role="listitem" className="flex items-center gap-2 border-b px-3 py-2 last:border-0">
                            <Folder className={`h-4 w-4 shrink-0 ${entry.isDirectory ? "text-amber-600" : "text-muted-foreground"}`} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate text-xs" title={entry.name}>{entry.name}</span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">{entry.isDirectory ? "Carpeta" : formatBytes(entry.size)}</span>
                          </div>
                        ))}
                        {archivePreview.entries.length === 0 && <p className="p-3 text-sm text-muted-foreground">El ZIP está vacío.</p>}
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="archive-destination">Carpeta de destino</Label>
                        <Select value={extractFolderChoice} onValueChange={setExtractFolderChoice}>
                          <SelectTrigger id="archive-destination" aria-label="Carpeta de destino de la extracción">
                            <SelectValue placeholder="Elige una carpeta" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={PERSONAL_ROOT}>Raíz personal</SelectItem>
                            {activeVault && <SelectItem value={ACTIVE_VAULT_ROOT}>Raíz de {activeVault.name}</SelectItem>}
                            {allFolders.map((folder) => (
                              <SelectItem key={folder.id} value={folder.id}>{folderDestinationLabel(folder)}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <p className="text-xs text-muted-foreground">Límites: {archivePreview.limits.entries} entradas, {formatBytes(archivePreview.limits.fileBytes)} por archivo y {formatBytes(archivePreview.limits.totalUncompressedBytes)} expandidos. HTML y SVG se guardan como descargas y no se ejecutan en esta vista.</p>
                      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
                        <a href={`/api/files/${preview.id}/content?download=1`} className="inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-accent sm:self-center">
                          <Download className="h-4 w-4" /> Descargar ZIP original
                        </a>
                        <Button type="button" onClick={extractArchive} disabled={archiveLoading || Boolean(archiveError) || extracting || archivePreview.fileCount === 0} style={{ background: "var(--av-accent)" }}>
                          {extracting ? "Extrayendo…" : `Extraer ${archivePreview.fileCount} archivo${archivePreview.fileCount === 1 ? "" : "s"}`}
                        </Button>
                      </div>
                    </>
                  )}
                </section>
              ) : (
                <div className="space-y-4">
                  <FilePreview file={preview} />
                  {preview.category === "imagen" && !isActiveContent(preview.name, preview.mimeType) && isSupportedWatermarkMimeType(preview.mimeType) && (
                    <section className="space-y-3 rounded-xl border bg-card p-4" aria-label="Exportar copia de imagen con marca de agua">
                      <div className="flex items-start gap-3">
                        <Stamp className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-semibold">Copia con marca de agua (opcional)</h3>
                          <p className="mt-1 text-xs text-muted-foreground">Prepara una copia JPEG, PNG o WebP de hasta 20 MiB. No cambia el original guardado.</p>
                        </div>
                      </div>
                      {!watermarkPanelOpen ? (
                        <Button type="button" variant="outline" onClick={() => { setWatermarkPanelOpen(true); setWatermarkError(""); setWatermarkOutput(null); }}>
                          <Stamp className="mr-1.5 h-4 w-4" /> Preparar copia con marca
                        </Button>
                      ) : (
                        <div className="space-y-3">
                          <div className="space-y-1.5">
                            <Label htmlFor="watermark-text">Texto de la marca</Label>
                            <Input
                              id="watermark-text"
                              value={watermarkText}
                              onChange={(event) => { setWatermarkText(event.target.value); setWatermarkOutput(null); }}
                              maxLength={64}
                              disabled={watermarkBusy}
                              aria-describedby="watermark-disclosure"
                            />
                          </div>
                          <p id="watermark-disclosure" className="text-xs text-muted-foreground">La imagen se procesa solo en este navegador. La exportación puede cambiar los metadatos de la copia; el original y sus metadatos almacenados quedan intactos.</p>
                          {watermarkError && <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-sm text-destructive" role="alert">{watermarkError}</p>}
                          {watermarkOutput && (
                            <figure className="space-y-2 rounded-lg border bg-muted/30 p-3">
                              <figcaption className="text-xs font-medium">Previsualización de la copia: {watermarkOutput.fileName}</figcaption>
                              <img src={watermarkOutput.url} alt={`Previsualización de ${watermarkOutput.fileName}`} className="mx-auto max-h-[45vh] w-auto rounded-lg object-contain" />
                              <a href={watermarkOutput.url} download={watermarkOutput.fileName} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white" style={{ background: "var(--av-accent)" }}>
                                <Download className="h-4 w-4" /> Descargar copia
                              </a>
                            </figure>
                          )}
                          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                            <Button type="button" variant="outline" onClick={watermarkBusy ? cancelWatermarkExport : closeWatermarkPanel}>
                              {watermarkBusy ? "Cancelar proceso" : "Cancelar"}
                            </Button>
                            <Button type="button" onClick={generateWatermarkPreview} disabled={watermarkBusy} style={{ background: "var(--av-accent)" }}>
                              {watermarkBusy ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Preparando vista previa…</> : "Generar previsualización"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </section>
                  )}
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {localContentSearchOpen && (
        <LocalContentSearchDialog
          onClose={() => setLocalContentSearchOpen(false)}
          onOpenFile={(file) => openPreview(file as FileItemDTO)}
          onVaultLocked={() => {
            setLocalContentSearchOpen(false);
            if (activeVault) expireActiveVault();
            else toast.error("El acceso a una bóveda venció; se borraron los resultados de esta búsqueda.");
          }}
        />
      )}

      <ShareDialog item={shareItem} onClose={() => { setShareItem(null); bumpRefresh(); }} />
    </div>
  );
}

/* Previsualización de contenido */
export function FilePreview({ file }: { file: FileItemDTO }) {
  const url = `/api/files/${file.id}/content`;
  if (isActiveContent(file.name, file.mimeType)) return (
    <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-5 text-center dark:border-amber-900 dark:bg-amber-950/20" role="note">
      <ShieldAlert className="mx-auto h-8 w-8 text-amber-700 dark:text-amber-300" aria-hidden="true" />
      <p className="mt-3 text-sm font-semibold">Vista previa desactivada para este formato</p>
      <p className="mx-auto mt-1 max-w-xl text-sm text-muted-foreground">AEGIS no abrirá ni ejecutará contenido HTML, SVG u otro formato activo dentro de la sesión. Se entrega como adjunto; ábrelo fuera de AEGIS solo si confías en su origen.</p>
      <a href={`${url}?download=1`} className="mt-4 inline-flex items-center gap-1.5 rounded-lg border bg-background px-4 py-2 text-sm font-medium hover:bg-accent" style={{ color: "var(--av-primary)" }}>
        <Download className="h-4 w-4" /> Descargar como adjunto
      </a>
    </div>
  );
  if (file.category === "imagen") return <img src={url} alt={file.name} className="max-h-[55vh] w-auto mx-auto rounded-lg object-contain" />;
  if (file.category === "video") return <video src={url} controls className="max-h-[55vh] w-full rounded-lg" />;
  if (file.category === "audio") return <audio src={url} controls className="w-full" />;
  if (file.category === "pdf") return <iframe src={url} title={file.name} className="w-full h-[55vh] rounded-lg border" />;
  if (file.category === "texto") return <TextPreview url={url} />;
  return (
    <div className="text-center py-8">
      <FileIcon category={file.category} size={48} className="mx-auto" />
      <p className="text-sm text-muted-foreground mt-3">Vista previa no disponible para este formato</p>
      <a href={`${url}?download=1`} className="inline-flex items-center gap-1.5 mt-4 text-sm font-medium rounded-lg border px-4 py-2 hover:bg-accent" style={{ color: "var(--av-primary)" }}>
        <Download className="w-4 h-4" /> Descargar archivo
      </a>
    </div>
  );
}

function TextPreview({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal }).then((r) => r.text()).then(setText).catch((error) => {
      if (error instanceof Error && error.name === "AbortError") return;
      setText("No se pudo leer el contenido");
    });
    return () => controller.abort();
  }, [url]);
  return (
    <pre className="text-xs bg-muted rounded-lg p-4 max-h-[55vh] overflow-auto av-scroll whitespace-pre-wrap">{text ?? "Cargando..."}</pre>
  );
}

/* Diálogo de compartir: código de invitación + permiso + caducidad */
export function ShareDialog({ item, onClose }: { item: FileItemDTO | FolderDTO | null; onClose: () => void }) {
  const [permission, setPermission] = useState<"READ" | "EDIT">("READ");
  const [days, setDays] = useState("7");
  const [created, setCreated] = useState<{ code: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCreated(null);
    setCopied(false);
    setPermission("READ");
    setDays("7");
  }, [item]);

  if (!item) return null;
  const isFolder = "parentId" in item;

  async function createCode() {
    setCreating(true);
    try {
      const res = await api<{ invite: { code: string } }>("/api/invites", {
        method: "POST",
        body: JSON.stringify({ targetType: isFolder ? "FOLDER" : "FILE", targetId: item!.id, permission, days: Number(days) }),
      });
      setCreated(res.invite);
      toast.success("Código de invitación creado");
    } catch (err) {
      showErrorToast(err);
    } finally {
      setCreating(false);
    }
  }

  async function copyCode() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.code);
      setCopied(true);
      toast.success("Código copiado al portapapeles");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showErrorToast(new Error("No se pudo copiar"));
    }
  }

  return (
    <Dialog open onOpenChange={(b) => !b && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Compartir con código de invitación</DialogTitle>
          <DialogDescription>
            Estás compartiendo {isFolder ? "la carpeta" : "el archivo"}:{" "}
            <span className="inline-flex items-center gap-1 font-medium border rounded-md px-1.5 py-0.5 mt-1">
              {isFolder ? <Folder className="w-3.5 h-3.5" style={{ color: (item as FolderDTO).color }} /> : <FileIcon category={(item as FileItemDTO).category} size={14} />}
              {item.name}
            </span>
          </DialogDescription>
        </DialogHeader>

        {created ? (
          <div className="space-y-4">
            <div>
              <p className="text-sm font-semibold mb-2">Código de invitación generado</p>
              <div className="flex items-center gap-2 rounded-xl border-2 p-3.5" style={{ borderColor: "color-mix(in srgb, var(--av-primary) 35%, transparent)", background: "color-mix(in srgb, var(--av-primary) 7%, transparent)" }}>
                <span className="flex-1 text-lg font-mono font-bold tracking-wider">{created.code}</span>
                <Button size="sm" variant="outline" onClick={copyCode}>
                  {copied ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />} {copied ? "Copiado" : "Copiar"}
                </Button>
              </div>
            </div>
            <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs px-3 py-2 flex items-start gap-2">
              <CalendarClock className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              Quien tenga este código solo verá este recurso, según el permiso que elegiste. Caduca en {days} día(s). Revócalo cuando quieras desde Compartidos.
            </div>
            <Button className="w-full" onClick={onClose}>Listo</Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <p className="text-sm font-semibold mb-2">Permisos</p>
              <div className="grid grid-cols-2 gap-2">
                {(["READ", "EDIT"] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setPermission(p)}
                    className={`rounded-xl border-2 p-3 text-left transition-colors ${permission === p ? "" : "border-border hover:bg-accent"}`}
                    style={permission === p ? { borderColor: "var(--av-accent)", background: "color-mix(in srgb, var(--av-primary) 8%, transparent)" } : undefined}
                  >
                    <p className="text-sm font-semibold">{p === "READ" ? "Solo lectura" : "Puede editar"}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{p === "READ" ? "Ver y descargar" : "Ver, editar y comentar"}</p>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="text-sm font-semibold mb-2">Caducidad</p>
              <Select value={days} onValueChange={setDays}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Caduca en 1 día</SelectItem>
                  <SelectItem value="7">Caduca en 7 días</SelectItem>
                  <SelectItem value="30">Caduca en 30 días</SelectItem>
                  <SelectItem value="365">Caduca en 1 año</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button className="w-full" onClick={createCode} disabled={creating} style={{ background: "var(--av-accent)" }}>
              {creating ? "Creando..." : "Crear nuevo código"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
