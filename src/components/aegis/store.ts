"use client";

/* Estado global de la aplicación (zustand) */
import { create } from "zustand";

export type View =
  | "dashboard" | "files" | "media" | "documents" | "notes" | "passwords"
  | "vaults" | "shared" | "favorites" | "recent" | "trash"
  | "security" | "activity" | "settings" | "help";

export type UserInfo = {
  id: string;
  email: string;
  name: string;
  avatarColor: string;
  plan: string;
  storageLimit: number;
  themePalette: string;
  themeMode: string;
  themeAccent: string;
  density: string;
  fontSize: string;
  animations: boolean;
  language: string;
  twoFactorEnabled: boolean;
};

type AegisStore = {
  view: View;
  setView: (v: View) => void;
  user: UserInfo | null;
  setUser: (u: UserInfo | null) => void;
  refreshKey: number;
  bumpRefresh: () => void;
  searchOpen: boolean;
  setSearchOpen: (b: boolean) => void;
  uploadOpen: boolean;
  setUploadOpen: (b: boolean) => void;
  locked: boolean;
  setLocked: (b: boolean) => void;
};

export const useAegis = create<AegisStore>((set) => ({
  view: "dashboard",
  setView: (v) => set({ view: v }),
  user: null,
  setUser: (u) => set({ user: u }),
  refreshKey: 0,
  bumpRefresh: () => set((s) => ({ refreshKey: s.refreshKey + 1 })),
  searchOpen: false,
  setSearchOpen: (b) => set({ searchOpen: b }),
  uploadOpen: false,
  setUploadOpen: (b) => set({ uploadOpen: b }),
  locked: false,
  setLocked: (b) => set({ locked: b }),
}));
