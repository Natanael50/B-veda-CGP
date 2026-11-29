import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity } from "@/lib/auth";

/* Carpetas: crear, listar, renombrar, eliminar (papelera) */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const isGuest = auth.session.kind === "INVITE";

  if (isGuest && auth.invite) {
    if (auth.invite.targetType !== "FOLDER") return forbidden("El código solo da acceso a un archivo");
    // Solo la carpeta compartida y sus subcarpetas
    const folders = await db.folder.findMany({ where: { userId, deletedAt: null, id: auth.invite.targetId } });
    return Response.json({ folders });
  }

  if (sp.get("deleted") === "1") {
    const folders = await db.folder.findMany({ where: { userId, deletedAt: { not: null } }, orderBy: { deletedAt: "desc" } });
    return Response.json({ folders });
  }
  const parentId = sp.get("parentId") || null;
  const vaultId = sp.get("vaultId");
  const where: Record<string, unknown> = { userId, deletedAt: null, parentId: parentId === "root" ? null : parentId };
  if (vaultId) where.vaultId = vaultId;
  const folders = await db.folder.findMany({ where, orderBy: { name: "asc" } });
  return Response.json({ folders });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden crear carpetas");
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim().slice(0, 120);
  if (!name) return Response.json({ error: "Escribe un nombre para la carpeta" }, { status: 400 });
  const folder = await db.folder.create({
    data: { userId, name, parentId: body.parentId || null, vaultId: body.vaultId || null, color: body.color || "#315EFB" },
  });
  await logActivity(userId, "folder_create", `Creaste la carpeta "${name}"`);
  return Response.json({ folder });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const folder = await db.folder.findFirst({ where: { id, userId, deletedAt: null } });
  if (!folder) return Response.json({ error: "Carpeta no encontrada" }, { status: 404 });
  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim().slice(0, 120);
  if (body.parentId !== undefined) data.parentId = body.parentId || null;
  if (typeof body.vaultId === "string") data.vaultId = body.vaultId || null;
  if (typeof body.color === "string") data.color = body.color;
  const updated = await db.folder.update({ where: { id }, data });
  if (data.name) await logActivity(userId, "folder_create", `Renombraste la carpeta "${folder.name}" a "${updated.name}"`);
  return Response.json({ folder: updated });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const permanent = body.permanent === true;
  const folder = await db.folder.findFirst({ where: { id, userId } });
  if (!folder) return Response.json({ error: "Carpeta no encontrada" }, { status: 404 });

  if (permanent) {
    // Elimina archivos de la carpeta y subcarpetas, y las propias carpetas
    const all = await db.folder.findMany({ where: { userId, OR: [{ id }, { parentId: id }] } });
    const ids = [id, ...all.map((f) => f.id)];
    await db.fileItem.deleteMany({ where: { userId, folderId: { in: ids } } });
    await db.folder.deleteMany({ where: { userId, id: { in: ids } } });
  } else {
    await db.folder.update({ where: { id }, data: { deletedAt: new Date() } });
    await db.fileItem.updateMany({ where: { userId, folderId: id }, data: { deletedAt: new Date() } });
    await logActivity(userId, "folder_delete", `Envaste la carpeta "${folder.name}" a la papelera`);
  }
  return Response.json({ ok: true });
}
