import { db } from "@/lib/db";

/** Recorre una jerarquía sin ciclos y consulta los descendientes en lotes de hasta 500 padres. */
export async function collectFolderTreeIds(
  rootId: string,
  rootExists: (id: string) => Promise<boolean>,
  loadChildren: (parentIds: string[]) => Promise<string[]>,
): Promise<string[]> {
  if (!await rootExists(rootId)) return [];
  const seen = new Set<string>([rootId]);
  let frontier = [rootId];

  while (frontier.length > 0) {
    const next: string[] = [];
    for (let i = 0; i < frontier.length; i += 500) {
      const parents = frontier.slice(i, i + 500);
      for (const childId of await loadChildren(parents)) {
        if (seen.has(childId)) continue;
        seen.add(childId);
        next.push(childId);
      }
    }
    frontier = next;
  }

  return [...seen];
}

/** Devuelve raíz y descendientes del usuario; puede ignorar ramas eliminadas para acceso compartido. */
export async function getFolderTreeIds(userId: string, rootId: string, activeOnly = false): Promise<string[]> {
  return collectFolderTreeIds(
    rootId,
    async (id) => Boolean(await db.folder.findFirst({
      where: { id, userId, ...(activeOnly ? { deletedAt: null } : {}) },
      select: { id: true },
    })),
    async (parentIds) => (await db.folder.findMany({
      where: { userId, parentId: { in: parentIds }, ...(activeOnly ? { deletedAt: null } : {}) },
      select: { id: true },
    })).map((folder) => folder.id),
  );
}
