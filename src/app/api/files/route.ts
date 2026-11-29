import { NextRequest } from "next/server";
import { mkdir, unlink, writeFile } from "fs/promises";
import path from "path";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity, storageUsed, sha256Hex } from "@/lib/auth";
import { detectCategory } from "@/lib/aegis";

const STORAGE_ROOT = path.join(process.cwd(), "storage", "uploads");
const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB por archivo

type AuthCtx = NonNullable<Awaited<ReturnType<typeof getAuth>>>;

/* Verifica si una sesión de invitado puede acceder a la carpeta pedida (árbol completo) */
async function folderInInviteTree(folderId: string, rootId: string, userId: string, depth = 0): Promise<boolean> {
  if (depth > 6) return false;
  const folder = await db.folder.findFirst({ where: { id: folderId, userId } });
  if (!folder) return false;
  if (folder.id === rootId) return true;
  if (!folder.parentId) return false;
  return folderInInviteTree(folder.parentId, rootId, userId, depth + 1);
}

/* GET: listar archivos con filtros */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const isGuest = auth.session.kind === "INVITE";

  const where: Record<string, unknown> = { userId, deletedAt: null };

  if (isGuest && auth.invite) {
    // El invitado solo puede ver el archivo o la carpeta compartida
    if (auth.invite.targetType === "FILE") {
      where.id = auth.invite.targetId;
    } else {
      const folderId = sp.get("folderId") || "";
      if (!folderId || folderId === "root") {
        where.folderId = auth.invite.targetId;
      } else {
        const allowed = await folderInInviteTree(folderId, auth.invite.targetId, userId);
        if (!allowed) return forbidden("El código de invitación solo da acceso a la carpeta compartida");
        where.folderId = folderId;
      }
    }
  } else {
    if (sp.get("folderId")) where.folderId = sp.get("folderId") === "root" ? null : sp.get("folderId");
    if (sp.get("vaultId")) where.vaultId = sp.get("vaultId");
    if (sp.get("category")) where.category = sp.get("category");
    if (sp.get("favorite") === "1") where.isFavorite = true;
    if (sp.get("search")) where.name = { contains: sp.get("search") };
    if (sp.get("media") === "1") where.category = { in: ["imagen", "video"] };
    if (sp.get("documents") === "1") where.category = { in: ["pdf", "documento", "hoja_calculo", "presentacion", "texto"] };
  }

  const sort = sp.get("sort") || "recent";
  const orderBy = sort === "name" ? { name: "asc" as const } : sort === "size" ? { size: "desc" as const } : sort === "type" ? { category: "asc" as const } : { updatedAt: "desc" as const };

  const files = await db.fileItem.findMany({ where, orderBy, take: 300 });
  return Response.json({ files });
}

/* POST: subir archivo */
export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden subir archivos");
  const userId = auth.user.id;

  const form = await req.formData().catch(() => null);
  if (!form) return Response.json({ error: "Petición inválida" }, { status: 400 });
  const file = form.get("file") as File | null;
  if (!file) return Response.json({ error: "No se recibió ningún archivo" }, { status: 400 });
  if (file.size > MAX_FILE_SIZE) return Response.json({ error: "El archivo supera el límite de 100 MB" }, { status: 413 });

  const used = await storageUsed(userId);
  if (used + file.size > auth.user.storageLimit) {
    return Response.json({ error: "Espacio de almacenamiento insuficiente. Libera espacio o mejora tu plan." }, { status: 507 });
  }

  const folderId = (form.get("folderId") as string) || null;
  const vaultId = (form.get("vaultId") as string) || null;
  const force = form.get("force") === "1";
  const name = file.name.slice(0, 180);
  const buf = Buffer.from(await file.arrayBuffer());
  const sha = sha256Hex(buf);
  const mimeType = file.type || "application/octet-stream";

  if (!force) {
    const dup = await db.fileItem.findFirst({ where: { userId, sha256: sha, deletedAt: null } });
    if (dup) return Response.json({ duplicate: true, existingName: dup.name, error: `Este archivo ya existe como "${dup.name}"` }, { status: 409 });
  }

  const category = detectCategory(mimeType, name);
  const item = await db.fileItem.create({
    data: { userId, folderId, vaultId, name, mimeType, category, size: buf.length, storagePath: "pending", sha256: sha },
  });

  const dir = path.join(STORAGE_ROOT, userId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, item.id), buf);
  await db.fileItem.update({ where: { id: item.id }, data: { storagePath: path.join(userId, item.id) } });

  await logActivity(userId, "file_upload", `Subiste "${name}"`);
  return Response.json({ file: { ...item, storagePath: undefined } });
}

/* PATCH: renombrar, favorito, mover, vencimiento */
export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const file = await db.fileItem.findFirst({ where: { id, userId, deletedAt: null } });
  if (!file) return Response.json({ error: "Archivo no encontrado" }, { status: 404 });

  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim().slice(0, 180);
  if (typeof body.isFavorite === "boolean") data.isFavorite = body.isFavorite;
  if (body.folderId === null || typeof body.folderId === "string") data.folderId = body.folderId || null;
  if (body.vaultId === null || typeof body.vaultId === "string") data.vaultId = body.vaultId || null;
  if (body.expiresAt === null) data.expiresAt = null;
  else if (typeof body.expiresAt === "string") data.expiresAt = new Date(body.expiresAt);

  const updated = await db.fileItem.update({ where: { id }, data });
  if (data.name) await logActivity(userId, "file_rename", `Renombraste "${file.name}" a "${updated.name}"`);
  return Response.json({ file: { ...updated, storagePath: undefined } });
}

/* DELETE: eliminar (papelera) o permanente */
export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const permanent = body.permanent === true;

  const file = await db.fileItem.findFirst({ where: { id, userId } });
  if (!file) return Response.json({ error: "Archivo no encontrado" }, { status: 404 });

  if (permanent) {
    await unlink(path.join(STORAGE_ROOT, file.storagePath)).catch(() => {});
    await db.fileItem.delete({ where: { id } });
    await logActivity(userId, "file_delete", `Eliminaste permanentemente "${file.name}"`);
  } else {
    await db.fileItem.update({ where: { id }, data: { deletedAt: new Date() } });
    await logActivity(userId, "file_delete", `Envaste "${file.name}" a la papelera`);
  }
  return Response.json({ ok: true });
}
