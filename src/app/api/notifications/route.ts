import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const notifications = await db.notification.findMany({ where: { userId: auth.user.id }, orderBy: { createdAt: "desc" }, take: 40 });
  const unread = notifications.filter((n) => !n.read).length;
  return Response.json({ notifications, unread });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");

  if (action === "read") {
    await db.notification.updateMany({ where: { id: String(body.id ?? ""), userId: auth.user.id }, data: { read: true } });
    return Response.json({ ok: true });
  }
  if (action === "read-all") {
    await db.notification.updateMany({ where: { userId: auth.user.id }, data: { read: true } });
    return Response.json({ ok: true });
  }
  if (action === "delete") {
    await db.notification.deleteMany({ where: { id: String(body.id ?? ""), userId: auth.user.id } });
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Acción desconocida" }, { status: 400 });
}
