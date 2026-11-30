"use client";

/* Lista de progreso de subida de archivos */
import { CheckCircle2, XCircle, AlertTriangle, Loader2 } from "lucide-react";

export type UploadItem = { name: string; pct: number; status: "uploading" | "done" | "error" | "dup"; msg?: string };

export function UploadProgressList({ items, onCancel }: { items: UploadItem[]; onCancel?: () => void }) {
  if (items.length === 0) return null;
  const stillUploading = items.some((i) => i.status === "uploading");
  return (
    <div className="mt-3 space-y-2 max-h-56 overflow-y-auto av-scroll">
      {items.map((item, i) => (
        <div key={i} className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
          {item.status === "uploading" && <Loader2 className="w-4 h-4 shrink-0 animate-spin text-primary" />}
          {item.status === "done" && <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />}
          {item.status === "error" && <XCircle className="w-4 h-4 shrink-0 text-red-500" />}
          {item.status === "dup" && <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />}
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{item.name}</p>
            {item.status === "uploading" && (
              <div className="h-1.5 rounded-full bg-muted mt-1 overflow-hidden">
                <div className="h-full rounded-full transition-all" style={{ width: `${item.pct}%", background: "var(--av-accent)" }} />
              </div>
            )}
            {item.msg ? <p className="text-xs text-muted-foreground mt-0.5 truncate">{item.msg}</p> : null}
          </div>
          {item.status === "uploading" && item.pct > 0 && <span className="text-xs text-muted-foreground tabular-nums">{item.pct}%</span>}
        </div>
      ))}
      {stillUploading && onCancel ? (
        <button className="text-xs text-muted-foreground hover:text-foreground underline" onClick={onCancel}>Cancelar subidas</button>
      ) : null}
    </div>
  );
}
