import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity, hashPin } from "@/lib/auth";

/* Notas privadas: CRUD con etiquetas, favoritos, bloqueo por PIN */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;

  const where: Record<string, unknown> = { userId, deletedAt: null };
  if (sp.get("vaultId")) where.vaultId = sp.get("vaultId");
  if (sp.get("favorite") === "1") where.isFavorite = true;
  if (sp.get("search")) {
    where.OR = [{ title: { contains: sp.get("search") } }, { content: { contains: sp.get("search") } }];
  }
  const notes = await db.note.findMany({ where, orderBy: { updatedAt: "desc" } });
  return Response.json({ notes: notes.map((n) => ({ ...n, pinHash: undefined, hasPin: Boolean(n.pinHash) })) });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden crear notas");
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const title = String(body.title ?? "").trim().slice(0, 140) || "Nota sin título";
  const note = await db.note.create({
    data: {
      userId,
      title,
      content: String(body.content ?? "").slice(0, 200_000),
      tags: Array.isArray(body.tags) ? JSON.stringify(body.tags.slice(0, 12).map(String)) : "[]",
      vaultId: body.vaultId || null,
      pinHash: body.pin ? hashPin(String(body.pin)) : "",
    },
  });
  await logActivity(userId, "note_create", `Creaste la nota "${title}"`);
  return Response.json({ note: { ...note, pinHash: undefined, hasPin: Boolean(note.pinHash) } });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const note = await db.note.findFirst({ where: { id, userId, deletedAt: null } });
  if (!note) return Response.json({ error: "Nota no encontrada" }, { status: 404 });

  /* Verificar PIN para editar notas bloqueadas */
  if (note.pinHash && body.action !== "unlock") {
    if (hashPin(String(body.pin ?? "")) !== note.pinHash) {
      return Response.json({ error: "locked", message: "Esta nota está bloqueada. Escribe su PIN para editarla." }, { status: 423 });
    }
  }

  const data: Record<string, unknown> = {};
  if (typeof body.title === "string" && body.title.trim()) data.title = body.title.trim().slice(0, 140);
  if (typeof body.content === "string") data.content = body.content.slice(0, 200_000);
  if (Array.isArray(body.tags)) data.tags = JSON.stringify(body.tags.slice(0, 12).map(String));
  if (typeof body.isFavorite === "boolean") data.isFavorite = body.isFavorite;
  if (body.vaultId !== undefined) data.vaultId = body.vaultId || null;
  if (body.pin === null) data.pinHash = "";
  else if (typeof body.pin === "string" && body.pin.length >= 4) data.pinHash = hashPin(body.pin);

  const updated = await db.note.update({ where: { id }, data });
  await logActivity(userId, "note_update", `Modificaste la nota "${updated.title}"`);
  return Response.json({ note: { ...updated, pinHash: undefined, hasPin: Boolean(updated.pinHash) } });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const permanent = body.permanent === true;
  const note = await db.note.findFirst({ where: { id, userId } });
  if (!note) return Response.json({ error: "Nota no encontrada" }, { status: 404 });
  if (permanent) {
    await db.note.delete({ where: { id } });
    await logActivity(userId, "note_delete", `Eliminaste permanentemente la nota "${note.title}"`);
  } else {
    await db.note.update({ where: { id }, data: { deletedAt: new Date() } });
    await logActivity(userId, "note_delete", `Envaste la nota "${note.title}" a la papelera`);
  }
  return Response.json({ ok: true });
}
