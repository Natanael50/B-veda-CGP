import { NextRequest } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity } from "@/lib/auth";

/* Descargar o previsualizar un archivo (con control de permisos e invitados) */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  const userId = auth.user.id;
  const isGuest = auth.session.kind === "INVITE";

  const file = await db.fileItem.findFirst({ where: { id, userId } });
  if (!file) return Response.json({ error: "Archivo no encontrado" }, { status: 404 });

  if (isGuest && auth.invite) {
    const allowed =
      (auth.invite.targetType === "FILE" && auth.invite.targetId === file.id) ||
      (auth.invite.targetType === "FOLDER" && file.folderId === auth.invite.targetId);
    if (!allowed) return forbidden("El código de invitación no da acceso a este archivo");
  }

  const filePath = path.join(process.cwd(), "storage", "uploads", file.storagePath);
  let data: Buffer;
  try {
    data = await readFile(filePath);
  } catch {
    return Response.json({ error: "El contenido del archivo no está disponible" }, { status: 404 });
  }

  if (!isGuest && req.nextUrl.searchParams.get("download") === "1") {
    await logActivity(userId, "file_download", `Descargaste "${file.name}"`);
  }

  const disposition = req.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": file.mimeType || "application/octet-stream",
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Cache-Control": "private, max-age=60",
    },
  });
}
