import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity, hashPin } from "@/lib/auth";

/* Bóvedas: CRUD + bloqueo con PIN */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const [vaults, fileAgg, noteAgg] = await Promise.all([
    db.vault.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    db.fileItem.groupBy({ by: ["vaultId"], where: { userId, deletedAt: null }, _count: { _all: true }, _sum: { size: true } }),
    db.note.groupBy({ by: ["vaultId"], where: { userId, deletedAt: null }, _count: { _all: true } }),
  ]);
  const result = vaults.map((v) => {
    const f = fileAgg.find((x) => x.vaultId === v.id);
    const n = noteAgg.find((x) => x.vaultId === v.id);
    return {
      ...v,
      pinHash: undefined,
      hasPin: Boolean(v.pinHash),
      fileCount: f?._count._all ?? 0,
      usedBytes: f?._sum.size ?? 0,
      noteCount: n?._count._all ?? 0,
    };
  });
  return Response.json({ vaults: result });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim().slice(0, 80);
  if (!name) return Response.json({ error: "Escribe un nombre para la bóveda" }, { status: 400 });
  const count = await db.vault.count({ where: { userId } });
  const vault = await db.vault.create({
    data: {
      userId, name,
      description: String(body.description ?? "").slice(0, 200),
      icon: String(body.icon ?? "vault"),
      color: /^#[0-9A-Fa-f]{6}$/.test(body.color ?? "") ? body.color : "#315EFB",
      pinHash: body.pin ? hashPin(String(body.pin)) : "",
    },
  });
  await logActivity(userId, "vault_create", `Creaste la bóveda "${name}"`);
  await db.notification.create({ data: { userId, type: "vault", title: "Nueva bóveda creada", body: `"${name}" está lista para guardar tus archivos.` } });
  return Response.json({ vault: { ...vault, pinHash: undefined, hasPin: Boolean(vault.pinHash), fileCount: 0, usedBytes: 0, noteCount: 0 } });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const vault = await db.vault.findFirst({ where: { id, userId } });
  if (!vault) return Response.json({ error: "Bóveda no encontrada" }, { status: 404 });

  /* Desbloquear con PIN */
  if (body.action === "unlock") {
    if (!vault.pinHash) return Response.json({ ok: true });
    if (hashPin(String(body.pin ?? "")) !== vault.pinHash) return Response.json({ error: "PIN incorrecto" }, { status: 403 });
    await logActivity(userId, "vault_unlock", `Desbloqueaste la bóveda "${vault.name}"`);
    return Response.json({ ok: true });
  }

  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim().slice(0, 80);
  if (typeof body.description === "string") data.description = body.description.slice(0, 200);
  if (typeof body.icon === "string") data.icon = body.icon;
  if (/^#[0-9A-Fa-f]{6}$/.test(body.color ?? "")) data.color = body.color;
  if (body.pin === null) data.pinHash = "";
  else if (typeof body.pin === "string" && body.pin.length >= 4) data.pinHash = hashPin(body.pin);

  const updated = await db.vault.update({ where: { id }, data });
  await logActivity(userId, "vault_update", `Modificaste la bóveda "${updated.name}"`);
  return Response.json({ vault: { ...updated, pinHash: undefined, hasPin: Boolean(updated.pinHash) } });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const vault = await db.vault.findFirst({ where: { id, userId } });
  if (!vault) return Response.json({ error: "Bóveda no encontrada" }, { status: 404 });
  await db.vault.delete({ where: { id } });
  await logActivity(userId, "vault_delete", `Eliminaste la bóveda "${vault.name}"`);
  return Response.json({ ok: true });
}
