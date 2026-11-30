export const STORAGE_ALERT_THRESHOLDS = [75, 85, 90, 95] as const;
export const DEFAULT_STORAGE_ALERT_THRESHOLDS = [85, 95] as const;

export type StorageAlertThreshold = (typeof STORAGE_ALERT_THRESHOLDS)[number];
export type StorageSummary = { used: number; limit: number };
export type StorageAlert = { threshold: StorageAlertThreshold; percent: number };

export function normalizeStorageAlertThresholds(value: unknown): StorageAlertThreshold[] | null {
  if (!Array.isArray(value) || value.length > STORAGE_ALERT_THRESHOLDS.length) return null;
  const allowed = new Set<number>(STORAGE_ALERT_THRESHOLDS);
  if (!value.every((threshold) => Number.isInteger(threshold) && allowed.has(threshold))) return null;
  if (new Set(value).size !== value.length) return null;
  return [...value].sort((a: number, b: number) => a - b) as StorageAlertThreshold[];
}

export function parseStoredStorageAlertThresholds(value: string): StorageAlertThreshold[] {
  try {
    return normalizeStorageAlertThresholds(JSON.parse(value)) ?? [];
  } catch {
    return [];
  }
}

export function isReliableStorageSummary(value: unknown): value is StorageSummary {
  if (!value || typeof value !== "object") return false;
  const summary = value as Record<string, unknown>;
  return typeof summary.used === "number" && Number.isFinite(summary.used) && summary.used >= 0 &&
    typeof summary.limit === "number" && Number.isFinite(summary.limit) && summary.limit > 0;
}

export function storageUsagePercent(summary: unknown): number | null {
  if (!isReliableStorageSummary(summary)) return null;
  return Math.min(100, Math.round((summary.used / summary.limit) * 100));
}

export function getStorageAlert(summary: unknown, thresholds: unknown): StorageAlert | null {
  if (!isReliableStorageSummary(summary)) return null;
  const selected = normalizeStorageAlertThresholds(thresholds);
  if (!selected?.length) return null;

  const actualPercent = (summary.used / summary.limit) * 100;
  const reached = selected.filter((threshold) => actualPercent >= threshold);
  if (!reached.length) return null;
  return {
    threshold: reached[reached.length - 1],
    percent: Math.min(100, Math.round(actualPercent)),
  };
}
