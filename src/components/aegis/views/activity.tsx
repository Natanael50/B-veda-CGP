"use client";

/* Historial de actividad con filtros y exportación */
import { useCallback, useEffect, useState } from "react";
import { useAegis } from "../store";
import { api, showErrorToast } from "../api-client";
import { timeAgo, ACTIVITY_TYPES } from "@/lib/aegis";
import { EmptyState, SkeletonList, SectionTitle } from "../ui-shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Download } from "lucide-react";

type Activity = { id: string; type: string; detail: string; createdAt: string };

export default function ActivityView() {
  const { refreshKey } = useAegis();
  const [activities, setActivities] = useState<Activity[]>([]);
  const [typeFilter, setTypeFilter] = useState("all");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = typeFilter !== "all" ? `?type=${typeFilter}` : "";
      const data = await api<{ activities: Activity[] }>(`/api/activity${params}`);
      setActivities(data.activities);
    } catch (err) {
      showErrorToast(err);
    } finally {
      setLoading(false);
    }
  }, [typeFilter]);

  useEffect(() => { load(); }, [load, refreshKey]);

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Actividad"
        subtitle="Registro protegido de todo lo que ocurre en tu cuenta — nunca incluye contenido privado"
        right={
          <Button variant="outline" onClick={() => { window.location.href = "/api/activity?export=1"; }}>
            <Download className="w-4 h-4 mr-1" /> Exportar historial
          </Button>
        }
      />

      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">Filtrar por tipo:</span>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-60 h-9"><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-72">
            <SelectItem value="all">Todos los tipos</SelectItem>
            {Object.entries(ACTIVITY_TYPES).map(([k, label]) => (
              <SelectItem key={k} value={k}>{label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <SkeletonList rows={8} />
      ) : activities.length === 0 ? (
        <EmptyState icon="search" title="Sin actividad" subtitle="Las acciones que realices aparecerán aquí." />
      ) : (
        <div className="rounded-2xl border bg-card overflow-hidden av-fade-up">
          <ul className="divide-y">
            {activities.map((a) => (
              <li key={a.id} className="flex items-start gap-3 px-4 py-3 hover:bg-accent/50 transition-colors">
                <span className="w-2 h-2 rounded-full mt-1.5 shrink-0" style={{ background: "var(--av-accent)" }} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm">{a.detail}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    <span className="font-medium">{ACTIVITY_TYPES[a.type] ?? a.type}</span> · {timeAgo(a.createdAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
