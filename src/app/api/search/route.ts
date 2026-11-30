import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";
import { fileVaultScopeWhere, folderVaultScopeWhere, getVaultScope, vaultScopeWhere } from "@/lib/vault-access";

/* Búsqueda global limitada a recursos sin bóveda o en bóvedas desbloqueadas. */
export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const q = (req.nextUrl.searchParams.get("q") || "").trim().slice(0, 120);
  if (!q) return Response.json({ results: [] }, { headers: { "Cache-Control": "private, no-store" } });
  const like = { contains: q };
  const scope = await getVaultScope(userId, auth.session.id);
  const accessible = vaultScopeWhere(scope);
  const [files, folders, notes, credentials, vaults] = await Promise.all([
    db.fileItem.findMany({ where: { userId, deletedAt: null, name: like, AND: [fileVaultScopeWhere(scope)] }, take: 8, select: { id: true, name: true, category: true, size: true, updatedAt: true } }),
    db.folder.findMany({ where: { userId, deletedAt: null, name: like, AND: [folderVaultScopeWhere(scope)] }, take: 5, select: { id: true, name: true, updatedAt: true } }),
    db.note.findMany({ where: { userId, deletedAt: null, AND: [accessible], OR: [{ title: like }, { pinHash: "", content: like }] }, take: 6, select: { id: true, title: true, tags: true, updatedAt: true } }),
    db.credential.findMany({ where: { userId, deletedAt: null, AND: [accessible], OR: [{ serviceName: like }, { username: like }, { url: like }] }, take: 5, select: { id: true, serviceName: true, username: true, updatedAt: true } }),
    db.vault.findMany({ where: { userId, id: { in: scope.visibleVaultIds }, OR: [{ name: like }, { description: like }] }, take: 5, select: { id: true, name: true, color: true } }),
  ]);
  return Response.json({ results: [
    ...files.map((f) => ({ type: "file", id: f.id, title: f.name, subtitle: "Archivo", date: f.updatedAt })),
    ...folders.map((f) => ({ type: "folder", id: f.id, title: f.name, subtitle: "Carpeta", date: f.updatedAt })),
    ...notes.map((n) => ({ type: "note", id: n.id, title: n.title, subtitle: "Nota privada", date: n.updatedAt })),
    ...credentials.map((c) => ({ type: "credential", id: c.id, title: c.serviceName, subtitle: `Credencial · ${c.username}`, date: c.updatedAt })),
    ...vaults.map((v) => ({ type: "vault", id: v.id, title: v.name, subtitle: "Bóveda", date: null })),
  ] }, { headers: { "Cache-Control": "private, no-store" } });
}
