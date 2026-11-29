"use client";

/* AEGIS VAULT — Punto de entrada: decide entre login, invitado y app completa */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/components/aegis/api-client";
import LoginScreen from "@/components/aegis/login";
import AppShell from "@/components/aegis/shell";
import InviteGuestView from "@/components/aegis/guest-view";
import { AegisMark } from "@/components/aegis/logo";

type Me = {
  authenticated: boolean;
  session?: { kind: string };
  user?: { themePalette: string; themeMode: string; themeAccent: string; density: string; fontSize: string; animations: boolean };
  invite?: { code: string; permission: string; targetType: string; targetId: string; targetName: string; expiresAt: string };
};

export default function Page() {
  const router = useRouter();
  const [state, setState] = useState<"loading" | "login" | "app" | "guest">("loading");

  useEffect(() => {
    let cancelled = false;
    api<Me>("/api/auth")
      .then((me) => {
        if (cancelled) return;
        if (!me.authenticated) setState("login");
        else if (me.session?.kind === "INVITE") setState("guest");
        else setState("app");
      })
      .catch(() => {
        if (!cancelled) setState("login");
      });
    return () => { cancelled = true; };
  }, [router]);

  if (state === "loading") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center" style={{ background: "var(--av-bg)" }}>
        <div className="av-symbol-in">
          <AegisMark size={72} />
        </div>
        <p className="mt-6 text-sm text-muted-foreground" style={{ letterSpacing: "0.14em" }}>AEGIS VAULT</p>
        <div className="mt-6 w-6 h-6 rounded-full border-2 border-t-transparent av-unlock-ring" style={{ borderColor: "var(--av-primary)", borderTopColor: "transparent" }} />
      </div>
    );
  }

  if (state === "login") return <LoginScreen />;
  if (state === "guest") return <InviteGuestView />;
  return <AppShell />;
}
