import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity } from "@/lib/auth";

/* Gestor de contraseñas: CRUD (las contraseñas llegan cifradas desde el cliente con AES-256-GCM) */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const where: Record<string, unknown> = { userId, deletedAt: null };
  if (sp.get("vaultId")) where.vaultId = sp.get("vaultId");
  if (sp.get("category")) where.category = sp.get("category");
  if (sp.get("favorite") === "1") where.isFavorite = true;
  if (sp.get("search")) where.OR = [{ serviceName: { contains: sp.get("search") } }, { username: { contains: sp.get("search") } }];
  const credentials = await db.credential.findMany({ where, orderBy: { serviceName: "asc" } });
  return Response.json({ credentials });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden crear credenciales");
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const serviceName = String(body.serviceName ?? "").trim().slice(0, 100);
  if (!serviceName) return Response.json({ error: "Escribe el nombre del servicio" }, { status: 400 });
  if (typeof body.passwordEnc !== "string" || !body.passwordEnc.includes(":")) {
    return Response.json({ error: "La contraseña debe llegar cifrada desde el dispositivo" }, { status: 400 });
  }
  const credential = await db.credential.create({
    data: {
      userId,
      serviceName,
      username: String(body.username ?? "").slice(0, 160),
      passwordEnc: body.passwordEnc,
      url: String(body.url ?? "").slice(0, 400),
      category: String(body.category ?? "general"),
      notes: String(body.notes ?? "").slice(0, 2000),
      vaultId: body.vaultId || null,
      isFavorite: Boolean(body.isFavorite),
    },
  });
  await logActivity(userId, "credential_create", `Añadiste la credencial "${serviceName}"`);
  return Response.json({ credential });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const credential = await db.credential.findFirst({ where: { id, userId, deletedAt: null } });
  if (!credential) return Response.json({ error: "Credencial no encontrada" }, { status: 404 });

  const data: Record<string, unknown> = {};
  if (typeof body.serviceName === "string" && body.serviceName.trim()) data.serviceName = body.serviceName.trim().slice(0, 100);
  if (typeof body.username === "string") data.username = body.username.slice(0, 160);
  if (typeof body.passwordEnc === "string" && body.passwordEnc.includes(":")) data.passwordEnc = body.passwordEnc;
  if (typeof body.url === "string") data.url = body.url.slice(0, 400);
  if (typeof body.category === "string") data.category = body.category;
  if (typeof body.notes === "string") data.notes = body.notes.slice(0, 2000);
  if (typeof body.isFavorite === "boolean") data.isFavorite = body.isFavorite;
  if (body.vaultId !== undefined) data.vaultId = body.vaultId || null;

  const updated = await db.credential.update({ where: { id }, data });
  await logActivity(userId, "credential_update", `Actualizaste la credencial "${updated.serviceName}"`);
  return Response.json({ credential: updated });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const credential = await db.credential.findFirst({ where: { id, userId } });
  if (!credential) return Response.json({ error: "Credencial no encontrada" }, { status: 404 });
  await db.credential.delete({ where: { id } });
  await logActivity(userId, "credential_delete", `Eliminaste la credencial "${credential.serviceName}"`);
  return Response.json({ ok: true });
}
