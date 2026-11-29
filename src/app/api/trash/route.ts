import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity } from "@/lib/auth";

/* Papelera: listar, restaurar, vaciar */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const [files, folders, notes] = await Promise.all([
    db.fileItem.findMany({ where: { userId, deletedAt: { not: null } }, orderBy: { deletedAt: "desc" } }),
    db.folder.findMany({ where: { userId, deletedAt: { not: null } }, orderBy: { deletedAt: "desc" } }),
    db.note.findMany({ where: { userId, deletedAt: { not: null } }, orderBy: { deletedAt: "desc" } }),
  ]);
  return Response.json({ files, folders, notes });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");

  if (action === "restore") {
    const id = String(body.id ?? "");
    const kind = String(body.kind ?? "");
    if (kind === "file") {
      await db.fileItem.updateMany({ where: { id, userId }, data: { deletedAt: null } });
      const f = await db.fileItem.findUnique({ where: { id } });
      await logActivity(userId, "file_restore", `Restauraste "${f?.name ?? "archivo"}" desde la papelera`);
    } else if (kind === "folder") {
      await db.folder.updateMany({ where: { id, userId }, data: { deletedAt: null } });
      const f = await db.folder.findUnique({ where: { id } });
      await logActivity(userId, "file_restore", `Restauraste la carpeta "${f?.name ?? "carpeta"}" desde la papelera`);
    } else if (kind === "note") {
      await db.note.updateMany({ where: { id, userId }, data: { deletedAt: null } });
      const n = await db.note.findUnique({ where: { id } });
      await logActivity(userId, "file_restore", `Restauraste la nota "${n?.title ?? "nota"}" desde la papelera`);
    }
    return Response.json({ ok: true });
  }

  if (action === "delete-permanent") {
    const id = String(body.id ?? "");
    const kind = String(body.kind ?? "");
    if (kind === "file") {
      await db.fileItem.deleteMany({ where: { id, userId } });
    } else if (kind === "folder") {
      await db.folder.deleteMany({ where: { id, userId } });
    } else if (kind === "note") {
      await db.note.deleteMany({ where: { id, userId } });
    }
    return Response.json({ ok: true });
  }

  if (action === "empty") {
    await db.fileItem.deleteMany({ where: { userId, deletedAt: { not: null } } });
    await db.folder.deleteMany({ where: { userId, deletedAt: { not: null } } });
    await db.note.deleteMany({ where: { userId, deletedAt: { not: null } } });
    await logActivity(userId, "trash_empty", "Vaciste la papelera permanentemente");
    return Response.json({ ok: true });
  }

  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
