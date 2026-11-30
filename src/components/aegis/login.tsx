"use client";

/* Pantalla de acceso: iniciar sesión, crear cuenta y código de invitación */
import { useState } from "react";
import { AegisLogo, AegisMark } from "./logo";
import { api, showErrorToast } from "./api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Eye, EyeOff, Mail, ShieldCheck, Info, ClipboardPaste } from "lucide-react";
import { toast } from "sonner";

type Mode = "login" | "register" | "invite";

export default function LoginScreen({ initialMode = "login" }: { initialMode?: Mode }) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [loading, setLoading] = useState(false);

  // login
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(true);
  const [totpStep, setTotpStep] = useState(false);
  const [totp, setTotp] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [error, setError] = useState("");

  // register
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState("");
  const [terms, setTerms] = useState(false);

  // invite
  const [code, setCode] = useState("");

  async function handleLogin() {
    setError("");
    setLoading(true);
    try {
      await api("/api/auth", {
        method: "POST",
        body: JSON.stringify({ action: "login", email, password, totp: !useRecoveryCode && totp ? totp : undefined, recoveryCode: useRecoveryCode && recoveryCode ? recoveryCode : undefined }),
      });
      toast.success("Bienvenido de nuevo");
      window.location.href = "/";
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error";
      if (msg === "required_2fa") {
        setTotpStep(true);
        setError("Tu cuenta está protegida con 2FA. Escribe el código de tu app autenticadora.");
      } else {
        if (totpStep) {
          setTotp("");
          setRecoveryCode("");
        }
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister() {
    setError("");
    setLoading(true);
    try {
      await api("/api/auth", {
        method: "POST",
        body: JSON.stringify({ action: "register", name, email, password, confirm, terms }),
      });
      toast.success("¡Cuenta creada! Bienvenido a AEGIS VAULT");
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error");
    } finally {
      setLoading(false);
    }
  }

  async function handleInvite() {
    setError("");
    setLoading(true);
    try {
      await api("/api/auth", { method: "POST", body: JSON.stringify({ action: "redeem-invite", code }) });
      toast.success("Acceso concedido al recurso compartido");
      window.location.href = "/";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error");
    } finally {
      setLoading(false);
    }
  }

  async function pasteCode() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setCode(text.trim().toUpperCase());
    } catch {
      showErrorToast(new Error("No se pudo acceder al portapapeles"));
    }
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row" style={{ background: "var(--av-bg)" }}>
      {/* Panel de marca */}
      <div className="relative lg:w-[46%] flex flex-col items-center justify-center text-white p-8 lg:p-12 av-brand-pattern overflow-hidden" style={{ background: "linear-gradient(160deg, #315EFB 0%, #2347C8 100%)" }}>
        <div className="absolute inset-0 opacity-20" aria-hidden="true">
          <svg width="100%" height="100%" viewBox="0 0 400 600" preserveAspectRatio="xMidYMid slice">
            <g stroke="rgba(255,255,255,0.35)" strokeWidth="1" fill="none">
              <path d="M120 420 L200 380 L280 420 L280 500 L200 540 L120 500 Z" />
              <path d="M120 420 L200 460 L280 420 M200 460 L200 540 M120 420 L120 500 M280 420 L280 500" />
              <circle cx="200" cy="460" r="28" />
              <circle cx="200" cy="460" r="12" />
            </g>
            <g stroke="rgba(255,255,255,0.2)" strokeWidth="1" fill="none">
              <path d="M60 120 L140 80 L220 120 L220 200 L140 240 L60 200 Z" />
              <circle cx="140" cy="160" r="20" />
            </g>
          </svg>
        </div>
        <div className="relative z-10 flex flex-col items-center text-center av-symbol-in">
          <AegisMark size={110} light />
          <h1 className="mt-8 font-bold text-4xl md:text-5xl" style={{ letterSpacing: "0.22em" }}>AEGIS VAULT</h1>
          <p className="mt-4 text-lg md:text-xl text-white/90">Tu espacio digital. Bajo tu control.</p>
          <div className="mt-16 w-full max-w-sm">
            <svg viewBox="0 0 280 240" className="w-full opacity-40" aria-hidden="true">
              <g stroke="rgba(255,255,255,0.8)" strokeWidth="1.2" fill="none">
                <rect x="60" y="40" width="160" height="160" rx="6" />
                <rect x="76" y="56" width="128" height="128" rx="4" />
                <circle cx="140" cy="120" r="34" />
                <circle cx="140" cy="120" r="22" />
                <circle cx="140" cy="120" r="8" fill="rgba(255,255,255,0.8)" />
                <path d="M140 128 v18 M134 146 h12" />
                <path d="M60 76 h-14 M60 164 h-14 M220 76 h14 M220 164 h14" />
              </g>
            </svg>
          </div>
          <div className="mt-14 flex items-center gap-2 text-sm text-white/80">
            <span>Seguridad</span><span className="opacity-50">•</span><span>Privacidad</span><span className="opacity-50">•</span><span>Control</span>
          </div>
        </div>
      </div>

      {/* Formulario */}
      <div className="flex-1 flex items-center justify-center p-6 md:p-10">
        <div className="w-full max-w-md">
          {mode === "login" && (
            <div className="av-fade-up">
              <h2 className="text-3xl font-bold">Bienvenido de nuevo</h2>
              <p className="text-muted-foreground mt-1">Inicia sesión para acceder a tu espacio seguro</p>
              {error ? (
                <div className="mt-4 text-sm rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/40 dark:border-red-900 text-red-700 dark:text-red-300 px-3 py-2" role="alert">{error}</div>
              ) : null}
              <form className="mt-6 space-y-4" onSubmit={(e) => { e.preventDefault(); handleLogin(); }}>
                <div>
                  <Label htmlFor="email">Correo electrónico</Label>
                  <div className="relative mt-1.5">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <Input id="email" type="email" placeholder="tu@email.com" className="pl-9 h-11" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
                  </div>
                </div>
                <div>
                  <Label htmlFor="password">Contraseña</Label>
                  <div className="relative mt-1.5">
                    <Input id="password" type={showPw ? "text" : "password"} placeholder="••••••••" className="h-11 pr-10" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
                    <button type="button" onClick={() => setShowPw(!showPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label={showPw ? "Ocultar contraseña" : "Mostrar contraseña"}>
                      {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                {totpStep && (
                  <div>
                    <Label htmlFor={useRecoveryCode ? "recovery-code" : "totp"}>{useRecoveryCode ? "Código de recuperación" : "Código de verificación (2FA)"}</Label>
                    {useRecoveryCode ? (
                      <Input id="recovery-code" type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="A1B2C3D4-E5F6A7B8-90ABCDEF-12345678" className="mt-1.5 h-11 text-center font-mono text-xs sm:text-sm tracking-wide" maxLength={35} value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value.toUpperCase().replace(/[^A-F0-9-]/g, ""))} />
                    ) : (
                      <Input id="totp" inputMode="numeric" autoComplete="one-time-code" placeholder="000000" className="mt-1.5 h-11 text-center font-mono text-lg tracking-widest" maxLength={6} value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))} />
                    )}
                    <button type="button" className="mt-2 text-xs font-medium text-primary hover:underline" onClick={() => {
                      setUseRecoveryCode((current) => !current);
                      setTotp("");
                      setRecoveryCode("");
                      setError("");
                    }}>
                      {useRecoveryCode ? "Usar código de la app autenticadora" : "¿No tienes acceso? Usa un código de recuperación"}
                    </button>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <Checkbox checked={remember} onCheckedChange={(v) => setRemember(Boolean(v))} /> Recordar sesión
                  </label>
                  <button type="button" className="text-sm text-primary font-medium hover:underline" onClick={() => toast.info("Para recuperar tu cuenta usa la frase de recuperación generada en Ajustes > Seguridad, o contacta a soporte.")}>
                    ¿Olvidaste tu contraseña?
                  </button>
                </div>
                <Button type="submit" className="w-full h-12 text-base font-semibold" disabled={loading}>
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Iniciar sesión"}
                </Button>
              </form>
              <div className="flex items-center gap-3 my-5">
                <div className="h-px flex-1 bg-border" />
                <span className="text-xs text-muted-foreground">o</span>
                <div className="h-px flex-1 bg-border" />
              </div>
              <div className="grid gap-2">
                <Button variant="outline" className="h-12 font-semibold" onClick={() => { setMode("register"); setError(""); }}>
                  Crear cuenta
                </Button>
                <Button variant="outline" className="h-11" onClick={() => { setMode("invite"); setError(""); }}>
                  <ShieldCheck className="w-4 h-4 mr-1" /> Tengo un código de invitación
                </Button>
              </div>
              <div className="mt-6 flex items-start gap-2.5 rounded-xl border bg-muted/40 p-3.5">
                <ShieldCheck className="w-5 h-5 mt-0.5 shrink-0" style={{ color: "var(--av-primary)" }} />
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Protegido con autenticación en dos factores (2FA). Activa la app autenticadora desde Ajustes para mayor seguridad.
                </p>
              </div>
            </div>
          )}

          {mode === "register" && (
            <div className="av-fade-up">
              <h2 className="text-3xl font-bold">Crea tu cuenta</h2>
              <p className="text-muted-foreground mt-1">Empieza a proteger tu espacio digital en minutos</p>
              {error ? (
                <div className="mt-4 text-sm rounded-lg border border-red-200 bg-red-50 text-red-700 px-3 py-2" role="alert">{error}</div>
              ) : null}
              <form className="mt-6 space-y-4" onSubmit={(e) => { e.preventDefault(); handleRegister(); }}>
                <div>
                  <Label htmlFor="name">Nombre completo</Label>
                  <Input id="name" className="mt-1.5 h-11" placeholder="Alex Martínez" value={name} onChange={(e) => setName(e.target.value)} required />
                </div>
                <div>
                  <Label htmlFor="remail">Correo electrónico</Label>
                  <Input id="remail" type="email" className="mt-1.5 h-11" placeholder="tu@email.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="rpass">Contraseña</Label>
                    <Input id="rpass" type="password" className="mt-1.5 h-11" placeholder="Mínimo 8 caracteres" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
                  </div>
                  <div>
                    <Label htmlFor="rconfirm">Confirmación</Label>
                    <Input id="rconfirm" type="password" className="mt-1.5 h-11" placeholder="Repite la contraseña" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
                  </div>
                </div>
                <label className="flex items-start gap-2 text-sm cursor-pointer">
                  <Checkbox className="mt-0.5" checked={terms} onCheckedChange={(v) => setTerms(Boolean(v))} />
                  <span className="text-muted-foreground">Acepto los <span className="text-primary font-medium">Términos de servicio</span> y la <span className="text-primary font-medium">Política de privacidad</span></span>
                </label>
                <Button type="submit" className="w-full h-12 text-base font-semibold" disabled={loading}>
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Crear cuenta"}
                </Button>
              </form>
              <p className="text-sm text-center text-muted-foreground mt-5">
                ¿Ya tienes cuenta?{" "}
                <button className="text-primary font-medium hover:underline" onClick={() => { setMode("login"); setError(""); }}>Inicia sesión</button>
              </p>
            </div>
          )}

          {mode === "invite" && (
            <div className="av-fade-up">
              <p className="text-sm font-medium text-muted-foreground">Acceso con invitación</p>
              <h2 className="text-3xl font-bold mt-1">Bienvenido a AEGIS VAULT</h2>
              <p className="text-muted-foreground mt-2">Ingresa tu código de invitación para acceder al archivo o carpeta compartida de forma segura.</p>
              {error ? (
                <div className="mt-4 text-sm rounded-lg border border-red-200 bg-red-50 text-red-700 px-3 py-2" role="alert">{error}</div>
              ) : null}
              <div className="mt-6 rounded-2xl border bg-card p-5 shadow-sm">
                <div className="flex items-center gap-2 mb-4">
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ background: "color-mix(in srgb, var(--av-primary) 12%, transparent)" }}>
                    <ShieldCheck className="w-5 h-5" style={{ color: "var(--av-primary)" }} />
                  </div>
                  <span className="font-semibold">¿Tienes un código de invitación?</span>
                </div>
                <Label htmlFor="code">Código de invitación</Label>
                <div className="relative mt-1.5">
                  <Input id="code" className="h-12 pr-10 font-mono text-base tracking-wider uppercase" placeholder="AEGIS-4F8K-92XZ" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
                  <button type="button" onClick={pasteCode} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label="Pegar código">
                    <ClipboardPaste className="w-4 h-4" />
                  </button>
                </div>
                <Button className="w-full h-12 text-base font-semibold mt-4" onClick={handleInvite} disabled={loading || !code.trim()}>
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Acceder al recurso"}
                </Button>
                <div className="flex items-start gap-2 mt-3 text-xs text-muted-foreground">
                  <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  Solo tendrás acceso a ese archivo o carpeta, a nada más de la cuenta.
                </div>
              </div>
              <p className="text-sm text-center text-muted-foreground mt-5">
                ¿Tienes cuenta?{" "}
                <button className="text-primary font-medium hover:underline" onClick={() => { setMode("login"); setError(""); }}>Inicia sesión</button>
              </p>
            </div>
          )}

          <p className="text-xs text-muted-foreground mt-10 text-center">
            Al continuar aceptas los <span className="text-primary">Términos de servicio</span> y la <span className="text-primary">Política de privacidad</span>
          </p>
        </div>
      </div>
    </div>
  );
}
