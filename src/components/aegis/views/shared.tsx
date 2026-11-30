"use client";

/* Compartidos: gestión de códigos de invitación activos, revocar, extender */
import { useCallback, useEffect, useState } from "react";
import { useAegis } from "../store";
import { api, showErrorToast } from "../api-client";
import { formatDate } from "@/lib/aegis";
import { EmptyState, SkeletonList, SectionTitle } from "../ui-shared";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Copy, MoreVertical, ShieldOff, CalendarClock, Share2, FileText, Folder, Check } from "lucide-react";
import { toast } from "sonner";

type Invite = {
  id: string; code: string; targetType: "FILE" | "FOLDER"; targetName: string;
  permission: "READ" | "EDIT"; expiresAt: string; revoked: boolean; uses: number; createdAt: string; active: boolean;
};

export default function SharedView() {
  const { refreshKey, bumpRefresh } = useAegis();
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ invites: Invite[] }>("/api/invites");
      setInvites(data.invites);
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(code);
      toast.success("Código copiado");
      setTimeout(() => setCopied(null), 1600);
    } catch {
      showErrorToast(new Error("No se pudo copiar"));
    }
  }

  async function revoke(inv: Invite) {
    if (!confirm(`¿Revocar el código ${inv.code} de "${inv.targetName}"? Quien lo tenga dejará de tener acceso.`)) return;
    try {
      await api("/api/invites", { method: "PATCH", body: JSON.stringify({ id: inv.id, action: "revoke" }) });
      toast.success("Código revocado");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function extend(inv: Invite) {
    try {
      await api("/api/invites", { method: "PATCH", body: JSON.stringify({ id: inv.id, action: "extend", days: 7 }) });
      toast.success("Código extendido 7 días más");
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  const active = invites.filter((i) => i.active);
  const expired = invites.filter((i) => !i.active);

  return (
    <div className="space-y-5">
      <SectionTitle title="Compartidos" subtitle="Códigos de invitación activos, su permiso y caducidad" />

      {loading ? (
        <SkeletonList rows={4} />
      ) : invites.length === 0 ? (
        <EmptyState
          icon="search"
          title="Sin códigos de invitación"
          subtitle="Comparte un archivo o carpeta generando un código desde Mis archivos. Quien lo reciba entra sin crear cuenta."
        />
      ) : (
        <>
          {active.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground mb-2">Activos · {active.length}</h2>
              <ul className="space-y-2">
                {active.map((inv) => (
                  <li key={inv.id} className="rounded-xl border bg-card p-3.5 av-fade-up">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={{ background: "color-mix(in srgb, var(--av-primary) 10%, transparent)" }}>
                        {inv.targetType === "FOLDER" ? <Folder className="w-4.5 h-4.5" style={{ color: "var(--av-primary)" }} /> : <FileText className="w-4.5 h-4.5" style={{ color: "var(--av-primary)" }} />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold truncate">{inv.targetName}</p>
                        <p className="text-xs text-muted-foreground">
                          {inv.uses} uso(s) · creado {formatDate(inv.createdAt)} · caduca {formatDate(inv.expiresAt)}
                        </p>
                      </div>
                      <Badge variant={inv.permission === "READ" ? "secondary" : "default"}>{inv.permission === "READ" ? "Solo lectura" : "Puede editar"}</Badge>
                      <code className="font-mono text-sm font-bold px-2.5 py-1 rounded-lg" style={{ background: "color-mix(in srgb, var(--av-primary) 8%, transparent)" }}>{inv.code}</code>
                      <div className="flex items-center gap-1">
                        <button className="p-2 rounded-lg hover:bg-accent" onClick={() => copyCode(inv.code)} aria-label={`Copiar ${inv.code}`}>
                          {copied === inv.code ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                        </button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild><button className="p-2 rounded-lg hover:bg-accent" aria-label="Más acciones"><MoreVertical className="w-4 h-4" /></button></DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => extend(inv)}><CalendarClock className="w-4 h-4 mr-2" /> Extender 7 días</DropdownMenuItem>
                            <DropdownMenuItem className="text-red-600" onClick={() => revoke(inv)}><ShieldOff className="w-4 h-4 mr-2" /> Revocar acceso</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {expired.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground mb-2">Caducados o revocados · {expired.length}</h2>
              <ul className="space-y-1.5 opacity-70">
                {expired.map((inv) => (
                  <li key={inv.id} className="rounded-lg border bg-muted/40 px-3.5 py-2 flex items-center gap-3 text-sm">
                    <Share2 className="w-4 h-4 text-muted-foreground" />
                    <span className="flex-1 truncate">{inv.targetName}</span>
                    <code className="font-mono text-xs">{inv.code}</code>
                    <Badge variant="outline">{inv.revoked ? "revocado" : "caducado"}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
