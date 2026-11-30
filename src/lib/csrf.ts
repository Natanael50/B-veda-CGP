import type { NextRequest } from "next/server";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export const SESSION_COOKIE_NAME = "aegis_session";

/**
 * Solo autoriza un Origin exactamente igual al origen público de la petición.
 * AEGIS_PUBLIC_ORIGIN permite fijarlo detrás de proxies; en su ausencia se usan
 * los encabezados host/proto que entrega la plataforma al servidor.
 */
export function isTrustedApiMutation(req: Pick<NextRequest, "method" | "headers" | "cookies" | "nextUrl">): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
  const origin = req.headers.get("origin");
  if (!origin) return false;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }
  if (parsedOrigin.username || parsedOrigin.password || parsedOrigin.origin !== origin.replace(/\/$/, "")) return false;

  const configured = process.env.AEGIS_PUBLIC_ORIGIN;
  let expectedOrigin: string;
  if (configured) {
    try {
      expectedOrigin = new URL(configured).origin;
    } catch {
      return false;
    }
  } else {
    const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || req.nextUrl.host).split(",")[0].trim();
    const proto = (req.headers.get("x-forwarded-proto") || req.nextUrl.protocol.replace(":", "")).split(",")[0].trim().toLowerCase();
    if (!host || !["http", "https"].includes(proto)) return false;
    expectedOrigin = `${proto}://${host}`;
  }

  return parsedOrigin.origin === expectedOrigin;
}

export function csrfFailureResponse() {
  return Response.json(
    { error: "csrf_origin_rejected", message: "La solicitud debe incluir el Origin de esta aplicación." },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}
