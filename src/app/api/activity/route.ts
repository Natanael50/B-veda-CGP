import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";
import { parseActivityTake } from "@/lib/activity-pagination";
import { getVaultScope } from "@/lib/vault-access";

const RESOURCE_ACTIVITY_TYPES = ["file_upload", "file_download", "file_rename", "file_delete", "file_restore", "note_create", "note_update", "note_delete", "folder_create", "credential_create", "credential_update", "credential_delete", "backup_create", "export_data", "vault_create", "vault_update", "vault_delete", "vault_unlock", "invite_create", "invite_revoke"];

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const type = sp.get("type") || "";
  const take = parseActivityTake(sp.get("take"));
  if (take === null) return Response.json({ error: "El parámetro take debe ser un entero entre 1 y 200" }, { status: 400 });
  const scope = await getVaultScope(userId, auth.session.id);
  const where: Record<string, unknown> = { userId };
  if (type && scope.lockedVaultIds.length && RESOURCE_ACTIVITY_TYPES.includes(type)) return Response.json({ activities: [] }, { headers: { "Cache-Control": "private, no-store" } });
  if (type) where.type = type;
  else if (scope.lockedVaultIds.length) where.type = { notIn: RESOURCE_ACTIVITY_TYPES };
  const activities = await db.activity.findMany({ where, orderBy: { createdAt: "desc" }, take });
  return Response.json({ activities }, { headers: { "Cache-Control": "private, no-store" } });
}

/* Exportar historial disponible; mientras una bóveda esté cerrada se omiten eventos de recursos. */
export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const scope = await getVaultScope(auth.user.id, auth.session.id);
  const where: Record<string, unknown> = { userId: auth.user.id };
  if (scope.lockedVaultIds.length) where.type = { notIn: RESOURCE_ACTIVITY_TYPES };
  const activities = await db.activity.findMany({ where, orderBy: { createdAt: "desc" } });
  return new Response(JSON.stringify({ exportedAt: new Date().toISOString(), activities }, null, 2), {
    headers: { "Content-Type": "application/json", "Content-Disposition": "attachment; filename=\"aegis-actividad.json\"", "Cache-Control": "private, no-store" },
  });
}
