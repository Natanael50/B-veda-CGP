"use client";

/* Vista de invitado: acceso restringido solo al archivo/carpeta compartida */
import { useCallback, useEffect, useState } from "react";
import { api, showErrorToast } from "./api-client";
import { AegisLogo } from "./logo";
import { FileIcon, EmptyState, SkeletonList } from "./ui-shared";
import { Button } from "@/components/ui/button";
import { formatBytes, timeAgo } from "@/lib/aegis";
import { Download, LogOut, Folder, ShieldCheck, Clock } from "lucide-react";
import { toast } from "sonner";

type FileInfo = { id: string; name: string; size: number; category: string; mimeType: string; updatedAt: string };

export default function InviteGuestView() {
  const [invite, setInvite] = useState<{ code: string; permission: string; targetType: string; targetId: string; targetName: string; expiresAt: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [files, setFiles] = useState<FileInfo[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const me = await api<{ authenticated: boolean; invite?: typeof invite }>("/api/auth");
      if (!me.authenticated || !me.invite) {
        window.location.href = "/";
        return;
      }
      setInvite(me.invite);
      const data = await api<{ files: FileInfo[] }>("/api/files");
      setFiles(data.files);
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function logout() {
    try {
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "logout" }) });
      window.location.href = "/";
    } catch (err) {
      showErrorToast(err);
    }
  }

  const readOnly = invite?.permission === "READ";

  return (
    <div className="min-h-screen flex flex-col" style={{ background: "var(--av-bg)" }}>
      <header className="border-b bg-card sticky top-0 z-10">
        <div className="max-w-5xl mx-auto flex items-center justify-between px-4 py-3">
          <AegisLogo tagline="Acceso de invitación" />
          <div className="flex items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 text-xs text-muted-foreground">
              <Clock className="w-3.5 h-3.5" /> Caduca {new Date(invite?.expiresAt ?? Date.now()).toLocaleDateString("es-MX")}
            </div>
            <Button variant="outline" size="sm" onClick={logout}>
              <LogOut className="w-4 h-4 mr-1" /> Salir
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-8">
        <div className="av-fade-up">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <ShieldCheck className="w-4 h-4" style={{ color: "var(--av-primary)" }} />
            Acceso con invitación · {invite?.code}
          </div>
          <h1 className="text-2xl md:text-3xl font-bold mt-2">{invite?.targetName ?? "Recurso compartido"}</h1>
          <p className="text-muted-foreground mt-1">
            {invite?.targetType === "FOLDER" ? "Carpeta compartida" : "Archivo compartido"} ·{" "}
            <span className={readOnly ? "text-amber-600 font-medium" : "text-emerald-600 font-medium"}>
              {readOnly ? "Solo lectura" : "Puede editar"}
            </span>
          </p>
        </div>

        <div className="mt-8">
          {loading ? (
            <SkeletonList rows={3} />
          ) : files.length === 0 ? (
            <EmptyState title="La carpeta compartida está vacía" subtitle="Cuando el dueño añada archivos, aparecerán aquí." />
          ) : (
            <ul className="space-y-2">
              {files.map((f) => (
                <li key={f.id} className="flex items-center gap-3 rounded-xl border bg-card p-3.5 av-fade-up">
                  <FileIcon category={f.category} size={26} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">{f.name}</p>
                    <p className="text-xs text-muted-foreground">{formatBytes(f.size)} · {timeAgo(f.updatedAt)}</p>
                  </div>
                  <a
                    href={`/api/files/${f.id}/content?download=1`}
                    className="inline-flex items-center gap-1.5 text-sm font-medium rounded-lg px-3 py-2 border hover:bg-accent transition-colors"
                    style={{ color: "var(--av-primary)" }}
                    onClick={() => toast.success(`Descargando "${f.name}"`)}
                  >
                    <Download className="w-4 h-4" /> Descargar
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-10 rounded-xl border bg-muted/30 p-4 text-xs text-muted-foreground flex items-start gap-2">
          <Folder className="w-4 h-4 mt-0.5 shrink-0" />
          Este acceso está limitado exclusivamente al recurso compartido. No puedes ver nada más de la cuenta del dueño.
        </div>
      </main>
      <footer className="border-t py-4 text-center text-xs text-muted-foreground">AEGIS VAULT · Acceso limitado al recurso compartido</footer>
    </div>
  );
}
