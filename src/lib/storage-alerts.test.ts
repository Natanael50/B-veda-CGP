import { describe, expect, test } from "bun:test";
import {
  DEFAULT_STORAGE_ALERT_THRESHOLDS,
  getStorageAlert,
  isReliableStorageSummary,
  normalizeStorageAlertThresholds,
  parseStoredStorageAlertThresholds,
  storageUsagePercent,
} from "./storage-alerts";

describe("alertas de almacenamiento", () => {
  test("acepta solo porcentajes permitidos, únicos y enteros, y los normaliza", () => {
    expect(normalizeStorageAlertThresholds([95, 75, 85])).toEqual([75, 85, 95]);
    expect(normalizeStorageAlertThresholds([])).toEqual([]);
    expect(normalizeStorageAlertThresholds([74])).toBeNull();
    expect(normalizeStorageAlertThresholds([75.5])).toBeNull();
    expect(normalizeStorageAlertThresholds([85, 85])).toBeNull();
    expect(normalizeStorageAlertThresholds("[85]")).toBeNull();
    expect(DEFAULT_STORAGE_ALERT_THRESHOLDS).toEqual([85, 95]);
  });

  test("ignora preferencias persistidas corruptas o fuera de la lista permitida", () => {
    expect(parseStoredStorageAlertThresholds("[90,75]")).toEqual([75, 90]);
    expect(parseStoredStorageAlertThresholds("not-json")).toEqual([]);
    expect(parseStoredStorageAlertThresholds("[100]")).toEqual([]);
  });

  test("dispara al cruzar un umbral real y reporta el mayor umbral ya alcanzado", () => {
    expect(getStorageAlert({ used: 850, limit: 1000 }, [75, 85, 90])).toEqual({ threshold: 85, percent: 85 });
    expect(getStorageAlert({ used: 899, limit: 1000 }, [90])).toBeNull();
    expect(getStorageAlert({ used: 950, limit: 1000 }, [75, 90, 95])).toEqual({ threshold: 95, percent: 95 });
    expect(getStorageAlert({ used: 1500, limit: 1000 }, [95])).toEqual({ threshold: 95, percent: 100 });
  });

  test("no dispara con cuota cero o mediciones faltantes/no finitas", () => {
    expect(getStorageAlert({ used: 1, limit: 0 }, [75])).toBeNull();
    expect(getStorageAlert({ used: 1, limit: -1 }, [75])).toBeNull();
    expect(getStorageAlert(null, [75])).toBeNull();
    expect(getStorageAlert(undefined, [75])).toBeNull();
    expect(getStorageAlert({ used: Number.NaN, limit: 100 }, [75])).toBeNull();
    expect(getStorageAlert({ used: -1, limit: 100 }, [75])).toBeNull();
    expect(isReliableStorageSummary({ used: 0, limit: 100 })).toBe(true);
    expect(storageUsagePercent({ used: 0, limit: 0 })).toBeNull();
  });
});
