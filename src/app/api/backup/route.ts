import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, logActivity } from "@/lib/auth";
import { fileVaultScopeWhere, folderVaultScopeWhere, getFolderVaultIds, getVaultScope, vaultScopeWhere } from "@/lib/vault-access";

/* Exportación de datos: únicamente recursos accesibles en la sesión actual. */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const mode = req.nextUrl.searchParams.get("mode") || "backup";
  if (mode !== "backup" && mode !== "export") return Response.json({ error: "El modo debe ser backup o export" }, { status: 400 });
  const scope = await getVaultScope(userId, auth.session.id);
  const dataScope = vaultScopeWhere(scope);
  const folderScope = folderVaultScopeWhere(scope);
  const [user, vaults, folders, files, notes, credentials, invites] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { email: true, name: true, plan: true, createdAt: true } }),
    db.vault.findMany({ where: { userId, id: { in: scope.visibleVaultIds } }, select: { id: true, name: true, description: true, icon: true, color: true, createdAt: true, updatedAt: true } }),
    db.folder.findMany({ where: { userId, deletedAt: null, AND: [folderScope] } }),
    db.fileItem.findMany({ where: { userId, deletedAt: null, AND: [fileVaultScopeWhere(scope)] }, select: { name: true, size: true, mimeType: true, category: true, createdAt: true, folderId: true, vaultId: true } }),
    db.note.findMany({ where: { userId, deletedAt: null, AND: [dataScope] }, select: { id: true, vaultId: true, title: true, content: true, pinHash: true, tags: true, isFavorite: true, deletedAt: true, createdAt: true, updatedAt: true } }),
    db.credential.findMany({ where: { userId, deletedAt: null, AND: [dataScope] }, select: { serviceName: true, username: true, passwordEnc: true, url: true, category: true, vaultId: true, createdAt: true } }),
    db.inviteCode.findMany({ where: { userId, revoked: false }, select: { id: true, targetType: true, targetId: true, targetName: true, permission: true, expiresAt: true, revoked: true, uses: true, createdAt: true } }),
  ]);

  const visibleInvites = [] as typeof invites;
  for (const invite of invites) {
    let targetVaultIds: string[];
    if (invite.targetType === "FILE") {
      const target = await db.fileItem.findFirst({ where: { id: invite.targetId, userId }, select: { vaultId: true, folderId: true } });
      if (!target) continue;
      targetVaultIds = [...(target.vaultId ? [target.vaultId] : []), ...await getFolderVaultIds(userId, target.folderId)];
    } else {
      const target = await db.folder.findFirst({ where: { id: invite.targetId, userId }, select: { id: true } });
      if (!target) continue;
      targetVaultIds = await getFolderVaultIds(userId, target.id);
    }
    if (targetVaultIds.some((vaultId) => !scope.visibleVaultIds.includes(vaultId))) continue;
    visibleInvites.push(invite);
  }

  if (mode === "backup") await logActivity(userId, "backup_create", "Copia de seguridad creada y descargada");
  else await logActivity(userId, "export_data", "Exportación de datos solicitada");
  const payload = {
    product: "AEGIS VAULT",
    kind: mode === "backup" ? "copia-de-seguridad" : "exportacion-de-datos",
    exportedAt: new Date().toISOString(),
    account: user,
    vaults,
    folders,
    fileIndex: files,
    notes: notes.map(({ pinHash, ...note }) => ({ ...note, content: pinHash ? "" : note.content, hasPin: Boolean(pinHash) })),
    credentials,
    invites: visibleInvites,
    omittedLockedVaultIds: scope.lockedVaultIds,
  };
  return new Response(JSON.stringify(payload, null, 2), {
    headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="aegis-${mode}-${new Date().toISOString().slice(0, 10)}.json"`, "Cache-Control": "private, no-store" },
  });
}
