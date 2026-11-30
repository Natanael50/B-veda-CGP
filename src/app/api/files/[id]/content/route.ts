import { NextRequest } from "next/server";
import { open, readFile } from "fs/promises";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity } from "@/lib/auth";
import { getFolderTreeIds } from "@/lib/folder-tree";
import { resolveUploadPath } from "@/lib/file-storage";
import { hasFileVaultAccess, lockedVaultResponse } from "@/lib/vault-access";
import { isActiveContent } from "@/lib/active-content";
import { LOCAL_SEARCH_MAX_FILE_BYTES } from "@/lib/local-content-search";

/* Descargar o previsualizar un archivo (con control de permisos e invitados) */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  const localSearch = req.nextUrl.searchParams.get("localSearch") === "1";
  const userId = auth.user.id;
  const isGuest = auth.session.kind === "INVITE";

  const file = await db.fileItem.findFirst({ where: { id, userId, deletedAt: null }, include: { folder: { select: { vaultId: true } } } });
  if (!file) return Response.json({ error: "Archivo no encontrado" }, { status: 404 });

  if (isGuest && auth.invite) {
    const allowed =
      (auth.invite.targetType === "FILE" && auth.invite.targetId === file.id) ||
      (auth.invite.targetType === "FOLDER" && Boolean(file.folderId) && (await getFolderTreeIds(userId, auth.invite.targetId, true)).includes(file.folderId!));
    if (!allowed) return forbidden("El código de invitación no da acceso a este archivo");
  } else if (!await hasFileVaultAccess(auth, file)) {
    return lockedVaultResponse();
  }

  const filePath = resolveUploadPath(file.storagePath);
  if (!filePath) return Response.json({ error: "La ruta del archivo no es válida" }, { status: 500 });
  let data: Buffer;
  let boundedBuffer: Buffer | null = null;
  try {
    if (localSearch) {
      if (file.size > LOCAL_SEARCH_MAX_FILE_BYTES) {
        return Response.json({ error: "El archivo supera el límite de lectura local" }, { status: 413, headers: { "Cache-Control": "private, no-store" } });
      }
      const handle = await open(filePath, "r");
      try {
        const actualSize = (await handle.stat()).size;
        if (actualSize > LOCAL_SEARCH_MAX_FILE_BYTES) {
          return Response.json({ error: "El archivo supera el límite de lectura local" }, { status: 413, headers: { "Cache-Control": "private, no-store" } });
        }
        boundedBuffer = Buffer.alloc(LOCAL_SEARCH_MAX_FILE_BYTES + 1);
        const { bytesRead } = await handle.read(boundedBuffer, 0, boundedBuffer.length, 0);
        if (bytesRead > LOCAL_SEARCH_MAX_FILE_BYTES) {
          boundedBuffer.fill(0);
          boundedBuffer = null;
          return Response.json({ error: "El archivo supera el límite de lectura local" }, { status: 413, headers: { "Cache-Control": "private, no-store" } });
        }
        data = Buffer.from(boundedBuffer.subarray(0, bytesRead));
        boundedBuffer.fill(0);
        boundedBuffer = null;
      } finally {
        await handle.close();
      }
    } else {
      data = await readFile(filePath);
    }
  } catch {
    boundedBuffer?.fill(0);
    return Response.json({ error: "El contenido del archivo no está disponible" }, { status: 404 });
  }

  if (!isGuest && req.nextUrl.searchParams.get("download") === "1") {
    await logActivity(userId, "file_download", `Descargaste "${file.name}"`);
  }

  const mimeType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.mimeType) ? file.mimeType.toLowerCase() : "application/octet-stream";
  const activeContent = isActiveContent(file.name, mimeType);
  const inlineTypes = new Set([
    "application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp",
    "audio/mpeg", "audio/ogg", "audio/wav", "audio/mp4", "video/mp4", "video/webm", "text/plain",
  ]);
  const inline = !activeContent && inlineTypes.has(mimeType) && req.nextUrl.searchParams.get("download") !== "1";
  const disposition = inline ? "inline" : "attachment";
  const responseMimeType = activeContent ? "application/octet-stream" : mimeType;
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": responseMimeType,
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      ...(localSearch ? { "Content-Length": String(data.byteLength) } : {}),
      ...(!inline ? {
        "Content-Security-Policy": "sandbox; default-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Cross-Origin-Resource-Policy": "same-origin",
      } : {}),
    },
  });
}
