"use client";

/* Notas privadas: editor con autoguardado, etiquetas, favoritos, bloqueo por PIN */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAegis } from "../store";
import { ApiError, api, showErrorToast } from "../api-client";
import { timeAgo } from "@/lib/aegis";
import { createNoteDraft, createNotePayload, NOTE_TEMPLATES, type NoteTemplateId } from "@/lib/note-templates";
import { EmptyState, SkeletonList, SectionTitle } from "../ui-shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Plus, Search, Star, MoreVertical, Pencil, Trash2, Lock, Unlock, KeyRound, CheckCircle2, Tag, Save, History, RotateCcw,
} from "lucide-react";
import { toast } from "sonner";

type Note = {
  id: string; title: string; content: string; tags: string; isFavorite: boolean;
  hasPin: boolean; vaultId: string | null; updatedAt: string; createdAt: string;
};

type NoteVersionListItem = { id: string; title: string; createdAt: string };
type NoteVersionPreview = NoteVersionListItem & { content: string; tags: string };

function parseNoteTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string").slice(0, 50) : [];
  } catch {
    return [];
  }
}

export default function NotesView() {
  const { refreshKey, bumpRefresh } = useAegis();
  const [notes, setNotes] = useState<Note[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const draftVersion = useRef(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [showFavorites, setShowFavorites] = useState(false);

  // editor
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [editorNoteId, setEditorNoteId] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved">("idle");
  const [newNoteOpen, setNewNoteOpen] = useState(false);
  const [newDraft, setNewDraft] = useState(() => createNoteDraft());
  const [creatingNote, setCreatingNote] = useState(false);
  const [pinDialog, setPinDialog] = useState<{ note: Note; mode: "lock" | "unlock" | "open" | "change" | "delete" } | null>(null);
  const [pin, setPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [unlocked, setUnlocked] = useState<{ id: string; content: string; pin: string } | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const [versionHistory, setVersionHistory] = useState<NoteVersionListItem[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<NoteVersionPreview | null>(null);
  const [versionHistoryLoading, setVersionHistoryLoading] = useState(false);
  const [versionPreviewLoading, setVersionPreviewLoading] = useState(false);
  const [versionRestoreBusy, setVersionRestoreBusy] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ notes: Note[] }>("/api/notes");
      setNotes(data.notes);
      setActiveId((cur) => (cur && data.notes.some((n) => n.id === cur) ? cur : data.notes[0]?.id ?? null));
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  useEffect(() => () => { setUnlocked(null); }, []);

  const activeNote = useMemo(() => notes.find((n) => n.id === activeId) ?? null, [notes, activeId]);
  const activeNoteRef = useRef(activeNote);
  activeNoteRef.current = activeNote;

  useEffect(() => {
    const selectedNote = activeNoteRef.current;
    if (selectedNote && selectedNote.id === activeId) {
      setEditorNoteId(selectedNote.id);
      setTitle(selectedNote.title);
      setContent(selectedNote.hasPin ? (unlocked?.id === selectedNote.id ? unlocked.content : "") : selectedNote.content);
      setTags(JSON.parse(selectedNote.tags || "[]"));
      setTagInput("");
      setDirty(false);
      if (selectedNote.hasPin && unlocked?.id !== selectedNote.id) {
        setPin("");
        setPinDialog((cur) => cur?.note.id === selectedNote.id ? cur : { note: selectedNote, mode: "open" });
      }
    } else {
      setEditorNoteId(null);
      setTitle(""); setContent(""); setTags([]); setDirty(false);
    }
  }, [activeId, activeNote?.hasPin, unlocked?.id, unlocked?.content]);

  useEffect(() => {
    if (unlocked && activeId !== unlocked.id) setUnlocked(null);
  }, [activeId, unlocked]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    notes.forEach((n) => JSON.parse(n.tags || "[]").forEach((t: string) => set.add(t)));
    return Array.from(set);
  }, [notes]);

  const shownNotes = useMemo(() => {
    let list = notes;
    if (showFavorites) list = list.filter((n) => n.isFavorite);
    if (tagFilter) list = list.filter((n) => JSON.parse(n.tags || "[]").includes(tagFilter));
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q));
    }
    return list;
  }, [notes, showFavorites, tagFilter, search]);

  /* Autoguardado con debounce */
  const save = useCallback(async (silent = false): Promise<boolean> => {
    if (!activeId || editorNoteId !== activeId) return false;
    const savingId = activeId;
    const savingVersion = draftVersion.current;
    const protectedNote = notes.find((n) => n.id === activeId)?.hasPin;
    const currentPin = protectedNote && unlocked?.id === activeId ? unlocked.pin : "";
    if (protectedNote && !currentPin) return false;
    setSaving("saving");
    try {
      const res = await api<{ note: Note }>("/api/notes", {
        method: "PATCH",
        body: JSON.stringify({ id: activeId, title: title || "Nota sin título", content, tags, ...(protectedNote ? { unlockPin: currentPin } : {}) }),
      });
      setNotes((prev) => prev.map((n) => (n.id === res.note.id ? res.note : n)));
      let savedCurrentDraft = false;
      if (activeIdRef.current === savingId) {
        if (draftVersion.current === savingVersion) {
          setDirty(false);
          if (protectedNote) setUnlocked((current) => current?.id === savingId ? { ...current, content } : current);
          setSaving("saved");
          savedCurrentDraft = true;
          setTimeout(() => { if (activeIdRef.current === savingId) setSaving("idle"); }, 1600);
        } else setSaving("idle");
      }
      if (!silent && savedCurrentDraft) toast.success("Nota guardada");
      bumpRefresh();
      return savedCurrentDraft;
    } catch (err) {
      if (activeIdRef.current === savingId) setSaving("idle");
      showErrorToast(err);
      return false;
    }
  }, [activeId, editorNoteId, title, content, tags, bumpRefresh, notes, unlocked]);

  useEffect(() => {
    if (!dirty || !activeId || editorNoteId !== activeId) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => save(true), 1200);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [title, content, tags, dirty, activeId, editorNoteId, save]);

  async function loadVersionPreview(noteId: string, versionId: string, unlockPin: string) {
    setVersionPreviewLoading(true);
    try {
      const headers: Record<string, string> = unlockPin ? { "x-note-pin": unlockPin } : {};
      const data = await api<{ version: NoteVersionPreview }>(
        `/api/notes/${encodeURIComponent(noteId)}/versions?versionId=${encodeURIComponent(versionId)}`,
        { headers },
      );
      setSelectedVersion(data.version);
    } catch (err) {
      showErrorToast(err);
    } finally {
      setVersionPreviewLoading(false);
    }
  }

  async function openVersionHistory() {
    if (!activeNote || !editorReady) return;
    const note = activeNote;
    const unlockPin = note.hasPin && unlocked?.id === note.id ? unlocked.pin : "";
    if (note.hasPin && !unlockPin) {
      setPin("");
      setPinDialog({ note, mode: "open" });
      return;
    }
    if (dirty && !await save(true)) return;
    setVersionHistoryOpen(true);
    setVersionHistoryLoading(true);
    setVersionHistory([]);
    setSelectedVersion(null);
    try {
      const headers: Record<string, string> = unlockPin ? { "x-note-pin": unlockPin } : {};
      const data = await api<{ versions: NoteVersionListItem[] }>(
        `/api/notes/${encodeURIComponent(note.id)}/versions`,
        { headers },
      );
      setVersionHistory(data.versions);
      if (data.versions.length) await loadVersionPreview(note.id, data.versions[0].id, unlockPin);
    } catch (err) {
      showErrorToast(err);
    } finally {
      setVersionHistoryLoading(false);
    }
  }

  async function restoreSelectedVersion() {
    if (!activeNote || !selectedVersion || versionRestoreBusy) return;
    const note = activeNote;
    const unlockPin = note.hasPin && unlocked?.id === note.id ? unlocked.pin : "";
    if (note.hasPin && !unlockPin) {
      setPin("");
      setPinDialog({ note, mode: "open" });
      return;
    }
    if (!confirm(`¿Restaurar la versión "${selectedVersion.title}"? El estado actual se guardará primero como otra versión.`)) return;

    setVersionRestoreBusy(true);
    try {
      const res = await api<{ note: Note; restored: boolean }>(
        `/api/notes/${encodeURIComponent(note.id)}/versions/${encodeURIComponent(selectedVersion.id)}/restore`,
        { method: "POST", body: JSON.stringify(note.hasPin ? { unlockPin } : {}) },
      );
      setNotes((prev) => prev.map((item) => item.id === res.note.id ? res.note : item));
      if (activeIdRef.current === note.id) {
        setTitle(res.note.title);
        setContent(selectedVersion.content);
        setTags(parseNoteTags(res.note.tags));
        setDirty(false);
        setSaving("saved");
        if (note.hasPin && unlocked?.id === note.id) {
          setUnlocked({ id: note.id, content: selectedVersion.content, pin: unlocked.pin });
        }
      }
      setVersionHistoryOpen(false);
      setSelectedVersion(null);
      toast.success(res.restored ? "Versión restaurada; el estado anterior quedó en el historial." : "Esa versión ya estaba aplicada.");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setVersionRestoreBusy(false);
    }
  }

  function openNewNote() {
    setNewDraft(createNoteDraft());
    setNewNoteOpen(true);
  }

  function handleNewNoteOpenChange(open: boolean) {
    setNewNoteOpen(open);
    if (!open) setNewDraft(createNoteDraft());
  }

  function selectTemplate(templateId: NoteTemplateId | null) {
    if (templateId === newDraft.templateId) return;
    if (newDraft.templateId) {
      const original = createNoteDraft(newDraft.templateId);
      const draftWasEdited = newDraft.title !== original.title || newDraft.content !== original.content;
      if (draftWasEdited && !confirm("Cambiar de plantilla reemplazará el borrador editado. ¿Quieres continuar?")) return;
    } else if ((newDraft.title || newDraft.content) && !confirm("Cambiar de plantilla reemplazará el borrador actual. ¿Quieres continuar?")) {
      return;
    }
    setNewDraft(createNoteDraft(templateId));
  }

  async function createNote() {
    const payload = createNotePayload(newDraft);
    if (!payload || creatingNote) return;
    setCreatingNote(true);
    try {
      const res = await api<{ note: Note }>("/api/notes", { method: "POST", body: JSON.stringify(payload) });
      setNotes((prev) => [res.note, ...prev]);
      setActiveId(res.note.id);
      handleNewNoteOpenChange(false);
      toast.success("Nota creada");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    } finally {
      setCreatingNote(false);
    }
  }

  async function toggleFavorite(n: Note) {
    const unlockPin = n.hasPin && unlocked?.id === n.id ? unlocked.pin : "";
    if (n.hasPin && !unlockPin) return;
    try {
      await api("/api/notes", { method: "PATCH", body: JSON.stringify({ id: n.id, isFavorite: !n.isFavorite, ...(n.hasPin ? { unlockPin } : {}) }) });
      setNotes((prev) => prev.map((x) => (x.id === n.id ? { ...x, isFavorite: !x.isFavorite } : x)));
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function deleteNote(n: Note) {
    if (!confirm(`¿Enviar la nota "${n.title}" a la papelera?`)) return;
    if (n.hasPin) {
      setPin("");
      setPinDialog({ note: n, mode: "delete" });
      return;
    }
    await performDelete(n);
  }

  async function performDelete(n: Note, deletePin?: string) {
    try {
      await api("/api/notes", { method: "DELETE", body: JSON.stringify({ id: n.id, ...(n.hasPin ? { pin: deletePin } : {}) }) });
      toast.success("Nota enviada a la papelera");
      if (activeId === n.id) { setActiveId(null); setEditorNoteId(null); setContent(""); setUnlocked(null); }
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function handlePin() {
    if (!pinDialog || pinBusy) return;
    const { note, mode } = pinDialog;
    setPinBusy(true);
    try {
      if (mode === "open") {
        if (!pin) { showErrorToast(new Error("Introduce el PIN de la nota.")); return; }
        const res = await api<{ note: Note }>(`/api/notes/${encodeURIComponent(note.id)}/unlock`, { method: "POST", body: JSON.stringify({ pin }) });
        setUnlocked({ id: note.id, content: res.note.content, pin });
        setContent(res.note.content);
        setDirty(false);
        setPinDialog(null); setPin(""); setNewPin("");
        return;
      } else if (mode === "lock") {
        if (!/^\d{4,8}$/.test(pin)) { showErrorToast(new Error("El PIN debe tener entre 4 y 8 dígitos.")); return; }
        const res = await api<{ note: Note }>("/api/notes", { method: "PATCH", body: JSON.stringify({ id: note.id, pin }) });
        setNotes((prev) => prev.map((n) => n.id === note.id ? res.note : n));
        setUnlocked(null);
        setContent("");
        toast.success("Nota bloqueada con PIN");
      } else if (mode === "change") {
        if (!/^\d{4,8}$/.test(pin)) { showErrorToast(new Error("Escribe el PIN actual de 4 a 8 dígitos.")); return; }
        if (!/^\d{4,8}$/.test(newPin)) { showErrorToast(new Error("El PIN nuevo debe tener de 4 a 8 dígitos.")); return; }
        const currentUnlock = unlocked?.id === note.id ? unlocked : null;
        const res = await api<{ note: Note }>("/api/notes", { method: "PATCH", body: JSON.stringify({ id: note.id, unlockPin: pin, pin: newPin }) });
        setNotes((prev) => prev.map((n) => n.id === note.id ? res.note : n));
        if (currentUnlock) setUnlocked({ ...currentUnlock, pin: newPin });
        toast.success("PIN de la nota actualizado");
      } else if (mode === "delete") {
        if (!/^\d{4,8}$/.test(pin)) { showErrorToast(new Error("Escribe el PIN actual de 4 a 8 dígitos.")); return; }
        await api("/api/notes", { method: "DELETE", body: JSON.stringify({ id: note.id, pin }) });
        toast.success("Nota enviada a la papelera");
        if (activeId === note.id) { setActiveId(null); setEditorNoteId(null); setContent(""); setUnlocked(null); }
        setPinDialog(null); setPin(""); setNewPin("");
        bumpRefresh();
        return;
      } else {
        if (!pin) { showErrorToast(new Error("Introduce el PIN actual de la nota.")); return; }
        const res = await api<{ note: Note }>("/api/notes", { method: "PATCH", body: JSON.stringify({ id: note.id, pin: null, unlockPin: pin }) });
        setNotes((prev) => prev.map((n) => n.id === note.id ? res.note : n));
        toast.success("Nota desbloqueada");
      }
      if (mode === "unlock") setUnlocked(null);
      setPinDialog(mode === "change" && unlocked?.id !== note.id ? { note, mode: "open" } : null);
      setPin("");
      setNewPin("");
      bumpRefresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) {
        const reason = err.data.error;
        const until = Date.parse(String(err.data.lockedUntil ?? ""));
        const detail = reason === "pin_locked"
          ? Number.isFinite(until) ? `El PIN está bloqueado temporalmente hasta las ${new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : "El PIN está bloqueado temporalmente. Inténtalo de nuevo más tarde."
          : reason === "pin_incorrect" ? "PIN incorrecto. El contenido sigue bloqueado." : "El acceso cambió o venció. Vuelve a verificar el PIN.";
        showErrorToast(new Error(detail));
      } else showErrorToast(err);
    } finally {
      setPinBusy(false);
    }
  }

  function closePinDialog(open: boolean) {
    if (!open) {
      const dialog = pinDialog;
      setPinDialog(null); setPin(""); setNewPin("");
      if (dialog?.mode === "open" && activeId === dialog.note.id) {
        setActiveId(null); setEditorNoteId(null); setContent(""); setUnlocked(null);
      }
    }
  }

  function addTag() {
    const t = tagInput.trim().replace(/^#/, "");
    if (!t || tags.includes(t) || tags.length >= 12) return;
    draftVersion.current += 1;
    setTags([...tags, t]);
    setTagInput("");
    setDirty(true);
  }

  const editorReady = activeNote !== null && editorNoteId === activeNote.id;
  const visibleContent = editorReady && (!activeNote.hasPin || unlocked?.id === activeNote.id) ? content : "";

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Notas privadas"
        subtitle="Protege el acceso con PIN; el PIN no cifra el contenido almacenado."
        right={<Button onClick={openNewNote} style={{ background: "var(--av-accent)" }}><Plus className="w-4 h-4 mr-1" /> Nueva nota</Button>}
      />

      {loading ? (
        <SkeletonList rows={5} />
      ) : notes.length === 0 ? (
        <EmptyState
          title="Sin notas todavía"
          subtitle="Crea tu primera nota privada. Puedes etiquetarla, marcarla como favorita y bloquearla con PIN."
          action={<Button onClick={openNewNote} style={{ background: "var(--av-accent)" }}><Plus className="w-4 h-4 mr-1" /> Nueva nota</Button>}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-4">
          {/* Lista de notas */}
          <div className="av-card flex flex-col max-h-[70vh]">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Notas · {shownNotes.length}</span>
              <button
                className={`p-1.5 rounded-lg hover:bg-accent ${showFavorites ? "text-amber-400" : "text-muted-foreground"}`}
                onClick={() => setShowFavorites(!showFavorites)}
                aria-label="Mostrar solo favoritas"
              >
                <Star className={`w-4 h-4 ${showFavorites ? "fill-amber-400" : ""}`} />
              </button>
            </div>
            <div className="relative mb-2">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
              <Input placeholder="Buscar notas..." className="pl-8 h-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {allTags.length > 0 && (
              <div className="flex flex-wrap gap-1 mb-2">
                {allTags.map((t) => (
                  <button key={t} onClick={() => setTagFilter(tagFilter === t ? "" : t)}>
                    <Badge variant={tagFilter === t ? "default" : "secondary"} className="text-[10px] cursor-pointer">#{t}</Badge>
                  </button>
                ))}
              </div>
            )}
            <div className="flex-1 overflow-y-auto av-scroll space-y-1 -mx-1 px-1">
              {shownNotes.map((n) => (
                <button
                  key={n.id}
                  onClick={() => {
                    if (activeId !== n.id) {
                      if (dirty) void save(true);
                      setContent(""); setEditorNoteId(null); setUnlocked(null); setPin(""); setNewPin("");
                      setVersionHistoryOpen(false); setSelectedVersion(null);
                    }
                    setActiveId(n.id);
                  }}
                  className={`w-full text-left rounded-lg px-2.5 py-2 transition-colors ${activeId === n.id ? "border-2" : "border-2 border-transparent hover:bg-accent"}`}
                  style={activeId === n.id ? { borderColor: "var(--av-accent)" } : undefined}
                >
                  <div className="flex items-center gap-1.5">
                    {n.hasPin && <Lock className="w-3 h-3 text-amber-500 shrink-0" />}
                    <p className="text-sm font-medium truncate flex-1">{n.title}</p>
                    {n.isFavorite && <Star className="w-3 h-3 text-amber-400 fill-amber-400 shrink-0" />}
                  </div>
                  <div className="flex flex-wrap gap-0.5 mt-0.5">
                    {JSON.parse(n.tags || "[]").slice(0, 3).map((t: string) => (
                      <span key={t} className="text-[10px] text-muted-foreground">#{t}</span>
                    ))}
                  </div>
                  <p className="text-[10px] text-muted-foreground mt-0.5">{timeAgo(n.updatedAt)}</p>
                </button>
              ))}
              {shownNotes.length === 0 && <p className="text-sm text-muted-foreground text-center py-6">Sin notas que coincidan</p>}
            </div>
          </div>

          {/* Editor */}
          {activeNote ? (
            <div className="av-card flex flex-col min-h-[60vh]">
              <div className="flex items-center gap-2 mb-3">
                  <Input
                  value={editorReady ? title : ""}
                  onChange={(e) => { draftVersion.current += 1; setTitle(e.target.value); setDirty(true); }}
                  disabled={!editorReady || (activeNote.hasPin && unlocked?.id !== activeNote.id)}
                  className="text-lg font-bold border-none shadow-none px-0 focus-visible:ring-0"
                  placeholder="Título de la nota"
                  aria-label="Título de la nota"
                />
                <button onClick={() => toggleFavorite(activeNote)} disabled={activeNote.hasPin && unlocked?.id !== activeNote.id} title={activeNote.hasPin && unlocked?.id !== activeNote.id ? "Desbloquea la nota para cambiar el favorito" : undefined} aria-label="Favorito" className="p-2 rounded-lg hover:bg-accent shrink-0 disabled:opacity-40">
                  <Star className={`w-4 h-4 ${activeNote.isFavorite ? "text-amber-400 fill-amber-400" : ""}`} />
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><button className="p-2 rounded-lg hover:bg-accent" aria-label="Más acciones"><MoreVertical className="w-4 h-4" /></button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {activeNote.hasPin ? (
                      <>
                        <DropdownMenuItem onClick={() => { setPin(""); setNewPin(""); setPinDialog({ note: activeNote, mode: "change" }); }}><KeyRound className="w-4 h-4 mr-2" /> Cambiar PIN</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => { setPin(""); setNewPin(""); setPinDialog({ note: activeNote, mode: "unlock" }); }}><Unlock className="w-4 h-4 mr-2" /> Quitar bloqueo</DropdownMenuItem>
                      </>
                    ) : (
                      <DropdownMenuItem onClick={() => { setPin(""); setNewPin(""); setPinDialog({ note: activeNote, mode: "lock" }); }}><Lock className="w-4 h-4 mr-2" /> Bloquear con PIN</DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => void openVersionHistory()}><History className="w-4 h-4 mr-2" /> Historial de versiones</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-red-600" onClick={() => deleteNote(activeNote)}><Trash2 className="w-4 h-4 mr-2" /> Eliminar</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Etiquetas */}
              <div className="flex flex-wrap items-center gap-1.5 mb-3">
                {editorReady && tags.map((t) => (
                  <Badge key={t} variant="secondary" className="gap-1">
                    #{t}
                    <button onClick={() => { draftVersion.current += 1; setTags(tags.filter((x) => x !== t)); setDirty(true); }} disabled={!editorReady || (activeNote.hasPin && unlocked?.id !== activeNote.id)} aria-label={`Quitar etiqueta ${t}`}>×</button>
                  </Badge>
                ))}
                <div className="relative">
                  <Input
                    value={editorReady ? tagInput : ""}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }}
                    placeholder="+ etiqueta"
                    className="h-7 w-28 text-xs"
                    disabled={!editorReady || (activeNote.hasPin && unlocked?.id !== activeNote.id)}
                    aria-label="Añadir etiqueta"
                  />
                </div>
              </div>

              <Textarea
                value={visibleContent}
                onChange={(e) => { draftVersion.current += 1; setContent(e.target.value); setDirty(true); }}
                disabled={!editorReady || (activeNote.hasPin && unlocked?.id !== activeNote.id)}
                placeholder="Escribe tu nota aquí... Puedes usar #etiquetas en el texto."
                className="flex-1 min-h-[320px] border-none shadow-none px-0 text-[15px] leading-relaxed focus-visible:ring-0 resize-none"
                aria-label="Contenido de la nota"
              />

              <div className="flex items-center justify-between border-t pt-3 mt-3">
                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                  {saving === "saving" ? (<><Save className="w-3.5 h-3.5" /> Guardando...</>)
                    : saving === "saved" || !dirty ? (<><CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> Guardado automático</>)
                    : dirty ? "Cambios sin guardar" : null}
                </div>
                <div className="text-xs text-muted-foreground">{visibleContent.trim() ? visibleContent.trim().split(/\s+/).length : 0} palabras</div>
                <Button size="sm" onClick={() => save()} disabled={!editorReady || !dirty || (activeNote.hasPin && unlocked?.id !== activeNote.id)} style={{ background: "var(--av-accent)" }}><Save className="w-3.5 h-3.5 mr-1" /> Guardar</Button>
              </div>
            </div>
          ) : (
            <div className="av-card flex items-center justify-center"><p className="text-sm text-muted-foreground">Selecciona una nota de la lista</p></div>
          )}
        </div>
      )}

      {/* Nueva nota */}
      <Dialog open={newNoteOpen} onOpenChange={handleNewNoteOpenChange}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Nueva nota privada</DialogTitle>
            <p className="text-sm text-muted-foreground">Elige una plantilla o empieza en blanco. Todo se edita como borrador: tus notas actuales no cambian y la nueva nota solo se crea al confirmar.</p>
          </DialogHeader>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Plantilla</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                aria-pressed={newDraft.templateId === null}
                onClick={() => selectTemplate(null)}
                className={`rounded-lg border p-3 text-left transition-colors hover:bg-accent ${newDraft.templateId === null ? "border-[var(--av-accent)] bg-accent/60" : "border-border"}`}
              >
                <span className="block text-sm font-semibold">En blanco</span>
                <span className="mt-1 block text-xs text-muted-foreground">Empieza desde cero.</span>
              </button>
              {NOTE_TEMPLATES.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  aria-pressed={newDraft.templateId === template.id}
                  onClick={() => selectTemplate(template.id)}
                  className={`rounded-lg border p-3 text-left transition-colors hover:bg-accent ${newDraft.templateId === template.id ? "border-[var(--av-accent)] bg-accent/60" : "border-border"}`}
                >
                  <span className="block text-sm font-semibold">{template.title}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">{template.description}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="space-y-2 rounded-xl border bg-muted/20 p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {newDraft.templateId ? `Borrador · ${NOTE_TEMPLATES.find((item) => item.id === newDraft.templateId)?.title}` : "Vista previa y edición"}
            </p>
            <Label htmlFor="note-title">Título</Label>
            <Input
              id="note-title"
              value={newDraft.title}
              onChange={(e) => setNewDraft((draft) => ({ ...draft, title: e.target.value }))}
              placeholder="Ej. Ideas del proyecto"
              maxLength={140}
              autoFocus
              onKeyDown={(e) => { if (e.key === "Enter") createNote(); }}
            />
            <Label htmlFor="note-content">Contenido</Label>
            <Textarea
              id="note-content"
              value={newDraft.content}
              onChange={(e) => setNewDraft((draft) => ({ ...draft, content: e.target.value }))}
              placeholder="Escribe el contenido de tu nota..."
              maxLength={200_000}
              rows={9}
              className="resize-y leading-relaxed"
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => handleNewNoteOpenChange(false)} disabled={creatingNote}>Cancelar</Button>
            <Button type="button" onClick={createNote} disabled={!newDraft.title.trim() || creatingNote} style={{ background: "var(--av-accent)" }}>
              {creatingNote ? "Creando..." : "Crear nota"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Historial de versiones */}
      <Dialog open={versionHistoryOpen} onOpenChange={(open) => { setVersionHistoryOpen(open); if (!open) setSelectedVersion(null); }}>
        <DialogContent className="sm:max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><History className="w-4 h-4" /> Historial de versiones</DialogTitle>
            <p className="text-sm text-muted-foreground">Vista previa de versiones anteriores. Al restaurar, el estado actual se conserva en el historial.</p>
          </DialogHeader>
          <div className="grid grid-cols-1 md:grid-cols-[250px_minmax(0,1fr)] gap-3 min-h-0 flex-1 overflow-hidden">
            <div className="max-h-[28vh] md:max-h-none overflow-y-auto av-scroll space-y-1 pr-1">
              {versionHistoryLoading && <p className="text-sm text-muted-foreground py-4 text-center">Cargando versiones…</p>}
              {!versionHistoryLoading && versionHistory.length === 0 && <p className="text-sm text-muted-foreground py-4 text-center">Aún no hay versiones guardadas.</p>}
              {versionHistory.map((version) => (
                <button
                  key={version.id}
                  type="button"
                  onClick={() => {
                    if (!activeNote) return;
                    const unlockPin = activeNote.hasPin && unlocked?.id === activeNote.id ? unlocked.pin : "";
                    void loadVersionPreview(activeNote.id, version.id, unlockPin);
                  }}
                  className={`w-full rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent ${selectedVersion?.id === version.id ? "border-[var(--av-accent)] bg-accent/50" : "border-transparent"}`}
                >
                  <span className="block truncate text-sm font-medium">{version.title || "Nota sin título"}</span>
                  <span className="mt-1 block text-xs text-muted-foreground">{new Date(version.createdAt).toLocaleString()}</span>
                </button>
              ))}
            </div>
            <div className="min-h-[240px] md:min-h-0 overflow-y-auto av-scroll rounded-xl border p-4">
              {versionPreviewLoading && <p className="text-sm text-muted-foreground">Cargando vista previa…</p>}
              {!versionPreviewLoading && selectedVersion && (
                <div className="space-y-3">
                  <div>
                    <h3 className="text-base font-semibold break-words">{selectedVersion.title || "Nota sin título"}</h3>
                    <p className="mt-1 text-xs text-muted-foreground">{new Date(selectedVersion.createdAt).toLocaleString()}</p>
                  </div>
                  {parseNoteTags(selectedVersion.tags).length > 0 && (
                    <div className="flex flex-wrap gap-1.5" aria-label="Etiquetas de la versión">
                      {parseNoteTags(selectedVersion.tags).map((tag) => <Badge key={tag} variant="secondary">{tag}</Badge>)}
                    </div>
                  )}
                  <Textarea value={selectedVersion.content} readOnly aria-label="Vista previa de la versión" className="min-h-[220px] resize-y leading-relaxed" />
                </div>
              )}
              {!versionPreviewLoading && !selectedVersion && !versionHistoryLoading && <p className="text-sm text-muted-foreground">Selecciona una versión para previsualizarla.</p>}
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t pt-3">
            <Button variant="outline" onClick={() => setVersionHistoryOpen(false)}>Cerrar</Button>
            <Button onClick={() => void restoreSelectedVersion()} disabled={!selectedVersion || versionRestoreBusy || versionPreviewLoading} style={{ background: "var(--av-accent)" }}>
              <RotateCcw className="w-4 h-4 mr-1" /> {versionRestoreBusy ? "Restaurando…" : "Restaurar esta versión"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* PIN de nota */}
      <Dialog open={Boolean(pinDialog)} onOpenChange={closePinDialog}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Lock className="w-4 h-4" />
              {pinDialog?.mode === "lock" ? "Bloquear nota" : pinDialog?.mode === "open" ? "Desbloquear nota" : pinDialog?.mode === "change" ? "Cambiar PIN" : pinDialog?.mode === "delete" ? "Eliminar nota protegida" : "Quitar bloqueo"}
            </DialogTitle>
          </DialogHeader>
          {pinDialog?.mode === "lock" ? (
            <>
              <Label htmlFor="note-pin">PIN nuevo (4–8 dígitos)</Label>
              <Input id="note-pin" type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} maxLength={8} autoFocus />
              <Button className="mt-2" onClick={handlePin} disabled={pinBusy} style={{ background: "var(--av-accent)" }}>{pinBusy ? "Guardando..." : "Bloquear nota"}</Button>
            </>
          ) : pinDialog?.mode === "change" ? (
            <>
              <p className="text-sm text-muted-foreground">Confirma el PIN actual y elige uno nuevo. El contenido de la nota permanece protegido.</p>
              <Label htmlFor="note-pin-current">PIN actual</Label>
              <Input id="note-pin-current" type="password" inputMode="numeric" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} maxLength={8} autoFocus />
              <Label htmlFor="note-pin-new">PIN nuevo (4–8 dígitos)</Label>
              <Input id="note-pin-new" type="password" inputMode="numeric" autoComplete="new-password" value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))} maxLength={8} />
              <Button className="mt-2" onClick={handlePin} disabled={pinBusy} style={{ background: "var(--av-accent)" }}>{pinBusy ? "Actualizando..." : "Cambiar PIN"}</Button>
            </>
          ) : pinDialog?.mode === "delete" ? (
            <>
              <p className="text-sm text-muted-foreground">Confirma el PIN de “{pinDialog.note.title}” para enviarla a la papelera.</p>
              <Label htmlFor="note-delete-pin">PIN actual</Label>
              <Input id="note-delete-pin" type="password" inputMode="numeric" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} maxLength={8} autoFocus />
              <Button className="mt-2" variant="destructive" onClick={handlePin} disabled={pinBusy}>{pinBusy ? "Verificando..." : "Verificar y eliminar"}</Button>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{pinDialog?.mode === "open" ? "Escribe el PIN para ver el contenido de esta nota." : "Escribe el PIN actual de la nota para quitar el bloqueo."}</p>
              <Label htmlFor="note-pin-u">PIN de la nota</Label>
              <Input id="note-pin-u" type="password" inputMode="numeric" autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} maxLength={8} autoFocus />
              <Button className="mt-2" onClick={handlePin} disabled={pinBusy} style={{ background: "var(--av-accent)" }}>{pinBusy ? "Verificando..." : pinDialog?.mode === "open" ? "Abrir nota" : "Quitar bloqueo"}</Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
