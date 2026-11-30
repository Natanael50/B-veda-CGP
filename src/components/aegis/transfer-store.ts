"use client";

import { create } from "zustand";
import { getDirectoryUploadFolderPath } from "@/lib/upload-path";

export type TransferStatus =
  | "queued"
  | "creating"
  | "uploading"
  | "finalizing"
  | "paused"
  | "failed"
  | "duplicate"
  | "cancelling"
  | "cancelled"
  | "completed";

export type TransferError = {
  title: string;
  detail: string;
  resolution: string;
  status?: number;
  duplicateName?: string;
};

export type TransferItem = {
  id: string;
  file: File | null;
  name: string;
  size: number;
  mimeType: string;
  lastModified: number;
  folderId: string | null;
  vaultId: string | null;
  folderPath: string | null;
  force: boolean;
  sessionId: string | null;
  offset: number;
  currentBytes: number;
  chunkSize: number | null;
  expiresAt: string | null;
  status: TransferStatus;
  error: TransferError | null;
  speedBytesPerSecond: number;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
};

export type UploadPolicy = {
  protocol: string;
  normalMaxFileBytes: number;
  resumableMaxFileBytes: number;
  chunkMaxBytes: number;
  sessionTtlSeconds: number;
  storage: {
    usedBytes: number;
    reservedBytes: number;
    limitBytes: number;
    availableBytes: number;
  };
};

type TransferStore = {
  items: TransferItem[];
  policy: UploadPolicy | null;
  policyError: string | null;
  addTransfers: (files: File[], destination: { folderId?: string | null; vaultId?: string | null }, folderPaths?: (string | null)[]) => string[];
  updateTransfer: (id: string, patch: Partial<TransferItem>) => void;
  removeTransfer: (id: string) => void;
  clearFinished: () => void;
  setPolicy: (policy: UploadPolicy | null, error?: string | null) => void;
};

function createId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `transfer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const useTransferStore = create<TransferStore>((set) => ({
  items: [],
  policy: null,
  policyError: null,
  addTransfers: (files, destination, folderPaths) => {
    const now = Date.now();
    const newItems = files.map<TransferItem>((file, index) => {
      const directoryPath = folderPaths
        ? { ok: true as const, folderPath: folderPaths[index] ?? null }
        : getDirectoryUploadFolderPath(file);
      return {
        id: createId(),
        file: directoryPath.ok ? file : null,
        name: file.name,
        size: file.size,
        mimeType: file.type || "application/octet-stream",
        lastModified: file.lastModified,
        folderId: destination.folderId ?? null,
        vaultId: destination.vaultId ?? null,
        folderPath: directoryPath.ok ? directoryPath.folderPath : null,
        force: false,
        sessionId: null,
        offset: 0,
        currentBytes: 0,
        chunkSize: null,
        expiresAt: null,
        status: directoryPath.ok ? "queued" : "failed",
        error: directoryPath.ok ? null : {
          title: "Ruta de carpeta no válida",
          detail: directoryPath.error,
          resolution: "Vuelve a seleccionar la carpeta desde el selector del navegador.",
          status: 400,
        },
        speedBytesPerSecond: 0,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
    });
    set((state) => ({ items: [...state.items, ...newItems] }));
    return newItems.map((item) => item.id);
  },
  updateTransfer: (id, patch) => set((state) => ({
    items: state.items.map((item) => item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item),
  })),
  removeTransfer: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) })),
  clearFinished: () => set((state) => ({ items: state.items.filter((item) => item.status !== "completed" && item.status !== "cancelled") })),
  setPolicy: (policy, error = null) => set({ policy, policyError: error }),
}));
