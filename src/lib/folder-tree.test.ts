import { describe, expect, test } from "bun:test";
import { collectFolderTreeIds } from "./folder-tree";

describe("collectFolderTreeIds", () => {
  test("recorre descendientes una sola vez aunque haya una referencia cíclica", async () => {
    const children: Record<string, string[]> = {
      root: ["a", "b"],
      a: ["root", "c"],
      b: ["c"],
      c: [],
    };
    const ids = await collectFolderTreeIds("root", async (id) => id in children, async (parents) => parents.flatMap((id) => children[id] ?? []));
    expect(new Set(ids)).toEqual(new Set(["root", "a", "b", "c"]));
    expect(ids).toHaveLength(4);
  });

  test("devuelve vacío si la raíz no existe y no consulta hijos", async () => {
    let childQueries = 0;
    const ids = await collectFolderTreeIds("missing", async () => false, async () => { childQueries++; return []; });
    expect(ids).toEqual([]);
    expect(childQueries).toBe(0);
  });

  test("limita cada consulta a 500 carpetas padre", async () => {
    const maxParents = Array.from({ length: 501 }, (_, i) => `child-${i}`);
    const batchSizes: number[] = [];
    const ids = await collectFolderTreeIds(
      "root",
      async (id) => id === "root" || maxParents.includes(id),
      async (parents) => {
        batchSizes.push(parents.length);
        return parents[0] === "root" ? maxParents : [];
      },
    );
    expect(ids).toHaveLength(502);
    expect(batchSizes.every((size) => size <= 500)).toBe(true);
    expect(batchSizes).toEqual([1, 500, 1]);
  });
});
