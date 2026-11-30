"use client";

/* Papelera: restaurar, eliminar permanentemente, vaciar */
import { useCallback, useEffect, useState } from "react";
import { useAegis } from "../store";
import { api, showErrorToast } from "../api-client";
import { formatBytes, timeAgo } from "@/lib/aegis";
import { EmptyState, SkeletonList, SectionTitle, FileIcon } from "../ui-shared";
import { Button } from "@/components/ui/button";
import { RotateCcw, Trash2, FileText, Folder, StickyNote } from "lucide-react";
import { toast } from "sonner";

type TrashData = {
  files: { id: string; name: string; size: number; category: string; deletedAt: string }[];
  folders: { id: string; name: string; deletedAt: string }[];
  notes: { id: string; title: string; deletedAt: string }[];
};

export default function TrashView() {
  const { refreshKey, bumpRefresh } = useAegis();
  const [data, setData] = useState<TrashData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<TrashData>("/api/trash"));
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  const total = data ? data.files.length + data.folders.length + data.notes.length : 0;

  async function restore(kind: string, id: string) {
    try {
      await api("/api/trash", { method: "POST", body: JSON.stringify({ action: "restore", kind, id }) });
      toast.success("Elemento restaurado");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function deletePermanent(kind: string, id: string) {
    if (!confirm("¿Eliminar permanentemente? Esta acción no se puede deshacer.")) return;
    try {
      await api("/api/trash", { method: "POST", body: JSON.stringify({ action: "delete-permanent", kind, id }) });
      toast.success("Eliminado permanentemente");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function emptyTrash() {
    if (!confirm("¿Vaciar la papelera? Se eliminarán permanentemente todos los elementos.")) return;
    try {
      await api("/api/trash", { method: "POST", body: JSON.stringify({ action: "empty" }) });
      toast.success("Papelera vaciada");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Papelera"
        subtitle="Los elementos eliminados se conservan aquí hasta que los borres permanentemente"
        right={total > 0 ? <Button variant="destructive" onClick={emptyTrash}><Trash2 className="w-4 h-4 mr-1" /> Vaciar papelera</Button> : undefined}
      />

      {loading ? (
        <SkeletonList rows={5} />
      ) : total === 0 ? (
        <EmptyState icon="search" title="La papelera está vacía" subtitle="Aquí verás los archivos, carpetas y notas que elimines." />
      ) : (
        <div className="space-y-1.5">
          {data!.files.map((f) => (
            <div key={`f-${f.id}`} className="flex items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5">
              <FileIcon category={f.category} size={22} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{f.name}</p>
                <p className="text-xs text-muted-foreground">{formatBytes(f.size)} · eliminado {timeAgo(f.deletedAt)}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => restore("file", f.id)}><RotateCcw className="w-3.5 h-3.5 mr-1" /> Restaurar</Button>
              <Button size="sm" variant="ghost" className="text-red-600" onClick={() => deletePermanent("file", f.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
            </div>
          ))}
          {data!.folders.map((fo) => (
            <div key={`d-${fo.id}`} className="flex items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5">
              <Folder className="w-5.5 h-5.5" style={{ color: "var(--av-primary)" }} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{fo.name}</p>
                <p className="text-xs text-muted-foreground">Carpeta · eliminada {timeAgo(fo.deletedAt)}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => restore("folder", fo.id)}><RotateCcw className="w-3.5 h-3.5 mr-1" /> Restaurar</Button>
              <Button size="sm" variant="ghost" className="text-red-600" onClick={() => deletePermanent("folder", fo.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
            </div>
          ))}
          {data!.notes.map((n) => (
            <div key={`n-${n.id}`} className="flex items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5">
              <StickyNote className="w-5.5 h-5.5" style={{ color: "var(--av-primary)" }} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate flex items-center gap-1.5"><FileText className="w-3 h-3 text-muted-foreground" /> {n.title}</p>
                <p className="text-xs text-muted-foreground">Nota · eliminada {timeAgo(n.deletedAt)}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => restore("note", n.id)}><RotateCcw className="w-3.5 h-3.5 mr-1" /> Restaurar</Button>
              <Button size="sm" variant="ghost" className="text-red-600" onClick={() => deletePermanent("note", n.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
