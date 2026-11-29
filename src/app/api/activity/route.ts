import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const type = sp.get("type") || "";
  const take = Math.min(parseInt(sp.get("take") || "60", 10), 200);

  const where: Record<string, unknown> = { userId };
  if (type) where.type = type;

  const activities = await db.activity.findMany({ where, orderBy: { createdAt: "desc" }, take });
  return Response.json({ activities });
}

/* Exportar historial completo (JSON descargable) */
export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const activities = await db.activity.findMany({ where: { userId: auth.user.id }, orderBy: { createdAt: "desc" } });
  return new Response(JSON.stringify({ exportedAt: new Date().toISOString(), activities }, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="aegis-actividad.json"`,
    },
  });
}
