"use client";

/* Estado global de la aplicación (zustand) */
import { create } from "zustand";

export type View =
  | "dashboard" | "files" | "media" | "documents" | "notes" | "passwords"
  | "vaults" | "shared" | "favorites" | "recent" | "trash" | "duplicates"
  | "transfers" | "uploadRequests" | "security" | "activity" | "settings" | "help";

export type FileNavigationTarget = { fileId: string; folderId: string | null; requestId: number };

export type UserInfo = {
  id: string;
  email: string;
  name: string;
  avatarColor: string;
  plan: string;
  storageLimit: number;
  storageAlertThresholds: number[];
  themePalette: string;
  themeMode: string;
  themeAccent: string;
  density: string;
  fontSize: string;
  animations: boolean;
  language: string;
  twoFactorEnabled: boolean;
};

export type VaultContext = { id: string; name: string; expiresAt?: string };

type AegisStore = {
  view: View;
  setView: (v: View) => void;
  activeVault: VaultContext | null;
  setActiveVault: (v: VaultContext | null) => void;
  uploadVault: VaultContext | null;
  setUploadVault: (v: VaultContext | null) => void;
  uploadFolderId: string | null;
  setUploadFolderId: (id: string | null) => void;
  fileNavigationTarget: FileNavigationTarget | null;
  navigateToFile: (target: { fileId: string; folderId: string | null }) => void;
  clearFileNavigationTarget: () => void;
  user: UserInfo | null;
  setUser: (u: UserInfo | null | ((current: UserInfo | null) => UserInfo | null)) => void;
  refreshKey: number;
  bumpRefresh: () => void;
  searchOpen: boolean;
  setSearchOpen: (b: boolean) => void;
  uploadOpen: boolean;
  setUploadOpen: (b: boolean) => void;
  locked: boolean;
  setLocked: (b: boolean) => void;
  passwordsTargetId: string | null;
  setPasswordsTargetId: (id: string | null) => void;
};

export const useAegis = create<AegisStore>((set) => ({
  view: "dashboard",
  setView: (v) => set((state) => ({ view: v, activeVault: v === "files" ? state.activeVault : null, uploadFolderId: v === "files" ? state.uploadFolderId : null })),
  activeVault: null,
  setActiveVault: (v) => set({ activeVault: v }),
  uploadVault: null,
  setUploadVault: (v) => set({ uploadVault: v }),
  uploadFolderId: null,
  setUploadFolderId: (id) => set({ uploadFolderId: id }),
  fileNavigationTarget: null,
  navigateToFile: (target) => set((state) => ({ fileNavigationTarget: { ...target, requestId: (state.fileNavigationTarget?.requestId ?? 0) + 1 } })),
  clearFileNavigationTarget: () => set({ fileNavigationTarget: null }),
  user: null,
  setUser: (u) => set((state) => ({ user: typeof u === "function" ? u(state.user) : u })),
  refreshKey: 0,
  bumpRefresh: () => set((s) => ({ refreshKey: s.refreshKey + 1 })),
  searchOpen: false,
  setSearchOpen: (b) => set({ searchOpen: b }),
  uploadOpen: false,
  setUploadOpen: (b) => set({ uploadOpen: b }),
  locked: false,
  setLocked: (b) => set({ locked: b }),
  passwordsTargetId: null,
  setPasswordsTargetId: (id) => set({ passwordsTargetId: id }),
}));
