import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { NextRequest } from "next/server";
import { forbidden, getAuth, unauthorized } from "@/lib/auth";
import { getOwnerPendingUploadRequestItem } from "@/lib/upload-requests";
import { getUploadRequestInboxPath, getUploadRequestInboxRelativePath } from "@/lib/file-storage";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden leer la bandeja de recepción");
  const { id } = await context.params;
  const item = await getOwnerPendingUploadRequestItem(auth.user.id, id);
  if (!item) return Response.json({ error: "Archivo pendiente no encontrado" }, { status: 404 });
  const expectedPath = getUploadRequestInboxRelativePath(item.requestId, item.id);
  if (item.inboxPath !== expectedPath) return Response.json({ error: "La ruta temporal no es válida" }, { status: 500 });
  const streamPath = getUploadRequestInboxPath(item.requestId, item.id);
  let stream;
  try { stream = createReadStream(streamPath); } catch { return Response.json({ error: "El archivo temporal no está disponible" }, { status: 404 }); }
  stream.on("error", () => {});
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(item.name)}`,
      "Content-Length": item.expectedSize.toString(),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "sandbox; default-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
