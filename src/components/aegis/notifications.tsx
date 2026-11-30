"use client";

/* Centro de notificaciones con popover */
import { useCallback, useEffect, useState } from "react";
import { api, showErrorToast } from "./api-client";
import { useAegis } from "./store";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { timeAgo } from "@/lib/aegis";
import { Bell, ShieldCheck, Share2, Vault, Info, Trash2, RefreshCw, KeyRound } from "lucide-react";

type Notification = { id: string; type: string; title: string; body: string; read: boolean; createdAt: string };

const TYPE_ICON: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  security: ShieldCheck,
  invite: Share2,
  vault: Vault,
  account: Info,
  trash: Trash2,
  backup: RefreshCw,
  credential: KeyRound,
};

export function NotificationsPopover() {
  const { refreshKey, bumpRefresh } = useAegis();
  const [items, setItems] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);

  const load = useCallback(() => {
    api<{ notifications: Notification[]; unread: number }>("/api/notifications")
      .then((d) => setItems(d.notifications))
      .catch(() => {});
  }, []);

  useEffect(() => { load(); }, [load, refreshKey]);

  const unread = items.filter((n) => !n.read).length;

  async function markAll() {
    try {
      await api("/api/notifications", { method: "POST", body: JSON.stringify({ action: "read-all" }) });
      load();
      bumpRefresh();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function markRead(id: string) {
    try {
      await api("/api/notifications", { method: "POST", body: JSON.stringify({ action: "read", id }) });
      load();
    } catch (err) {
      showErrorToast(err);
    }
  }

  async function remove(id: string) {
    try {
      await api("/api/notifications", { method: "POST", body: JSON.stringify({ action: "delete", id }) });
      load();
    } catch (err) {
      showErrorToast(err);
    }
  }

  return (
    <Popover open={open} onOpenChange={(b) => { setOpen(b); if (b) load(); }}>
      <PopoverTrigger asChild>
        <button className="relative p-2 rounded-lg hover:bg-accent transition-colors" aria-label={`Notificaciones (${unread} sin leer)`}>
          <Bell className="w-5 h-5" />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center px-1">
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b">
          <span className="font-semibold text-sm">Notificaciones</span>
          {unread > 0 && <button className="text-xs text-primary font-medium hover:underline" onClick={markAll}>Marcar todas leídas</button>}
        </div>
        <div className="max-h-80 overflow-y-auto av-scroll">
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No tienes notificaciones</p>
          ) : (
            <ul className="divide-y">
              {items.map((n) => {
                const Icon = TYPE_ICON[n.type] ?? Info;
                return (
                  <li key={n.id} className={`flex gap-2.5 px-3.5 py-3 ${n.read ? "opacity-60" : ""}`}>
                    <Icon className="w-4 h-4 mt-0.5 shrink-0" style={{ color: "var(--av-primary)" }} />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium leading-snug">{n.title}</p>
                      {n.body ? <p className="text-xs text-muted-foreground mt-0.5 leading-snug">{n.body}</p> : null}
                      <p className="text-[10px] text-muted-foreground mt-1">{timeAgo(n.createdAt)}</p>
                    </div>
                    <div className="flex flex-col gap-1">
                      {!n.read && (
                        <button className="text-[10px] text-primary hover:underline" onClick={() => markRead(n.id)}>Leer</button>
                      )}
                      <button className="text-[10px] text-muted-foreground hover:text-red-500" onClick={() => remove(n.id)}>Quitar</button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
