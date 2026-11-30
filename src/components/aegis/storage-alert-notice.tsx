"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getStorageAlert, type StorageSummary } from "@/lib/storage-alerts";

export function StorageAlertNotice({
  storage,
  thresholds,
  onManage,
  actionLabel = "Revisar almacenamiento",
}: {
  storage: StorageSummary | null | undefined;
  thresholds: readonly number[] | null | undefined;
  onManage?: () => void;
  actionLabel?: string;
}) {
  const alert = getStorageAlert(storage, thresholds);
  if (!alert) return null;

  return (
    <div
      className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Almacenamiento al {alert.percent}%</p>
          <p className="mt-0.5 text-xs">Alcanzaste el aviso configurado de {alert.threshold}%. Revisa archivos grandes y vacía la papelera para liberar espacio.</p>
          {onManage && (
            <Button type="button" size="sm" variant="outline" className="mt-2 h-8 border-amber-400 bg-transparent text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:text-amber-200 dark:hover:bg-amber-900/50" onClick={onManage}>
              {actionLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
