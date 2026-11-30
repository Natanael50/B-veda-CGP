import { describe, expect, test } from "bun:test";
import {
  clearLocalSearchSnapshot,
  findLocalTextMatches,
  LOCAL_SEARCH_FILE_LIST_LIMIT,
  LOCAL_SEARCH_MAX_DOCUMENTS,
  LOCAL_SEARCH_MAX_FILE_BYTES,
  LOCAL_SEARCH_MAX_TOTAL_BYTES,
  localContentRequestPath,
  LocalContentReadError,
  planLocalContentSearch,
  readLocalContentResponse,
  type LocalSearchFile,
} from "@/lib/local-content-search";

function file(index: number, overrides: Partial<LocalSearchFile> = {}): LocalSearchFile {
  return {
    id: `file-${index}`,
    name: `notes-${index}.txt`,
    mimeType: "text/plain",
    size: 10,
    ...overrides,
  };
}

describe("búsqueda local de contenido", () => {
  test("solo permite TXT, Markdown y CSV de texto, y excluye formatos activos y binarios", () => {
    const plan = planLocalContentSearch([
      file(1),
      file(2, { name: "readme.MD", mimeType: "text/markdown" }),
      file(3, { name: "table.csv", mimeType: "text/csv" }),
      file(4, { name: "page.html", mimeType: "text/plain" }),
      file(5, { name: "vector.svg", mimeType: "image/svg+xml" }),
      file(6, { name: "code.js", mimeType: "text/plain" }),
      file(7, { name: "report.pdf", mimeType: "application/pdf" }),
      file(8, { name: "report.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
      file(9, { name: "sheet.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      file(10, { name: "mismatch.md", mimeType: "application/pdf" }),
    ]);

    expect(plan.files.map((item) => item.name)).toEqual(["notes-1.txt", "readme.MD", "table.csv"]);
    expect(plan.activeContentCount).toBe(3);
    expect(plan.unsupportedCount).toBe(4);
  });

  test("limita por archivo, bytes totales, cantidad y advierte cuando el catálogo llega a 300", () => {
    const tooLarge = file(1, { size: LOCAL_SEARCH_MAX_FILE_BYTES + 1 });
    const totalLimitFiles = Array.from({ length: 10 }, (_, index) => file(index + 10, { size: LOCAL_SEARCH_MAX_FILE_BYTES }));
    const totalPlan = planLocalContentSearch([tooLarge, ...totalLimitFiles]);
    expect(totalPlan.tooLargeCount).toBe(1);
    expect(totalPlan.files).toHaveLength(LOCAL_SEARCH_MAX_TOTAL_BYTES / LOCAL_SEARCH_MAX_FILE_BYTES);
    expect(totalPlan.byteLimitCount).toBe(2);

    const countPlan = planLocalContentSearch(Array.from({ length: LOCAL_SEARCH_MAX_DOCUMENTS + 1 }, (_, index) => file(index)));
    expect(countPlan.files).toHaveLength(LOCAL_SEARCH_MAX_DOCUMENTS);
    expect(countPlan.documentLimitCount).toBe(1);

    const cappedCatalog = planLocalContentSearch(Array.from({ length: LOCAL_SEARCH_FILE_LIST_LIMIT }, (_, index) => file(index)));
    expect(cappedCatalog.catalogMayBeTruncated).toBe(true);
  });

  test("construye solicitudes de contenido sin parámetro de búsqueda", () => {
    const path = localContentRequestPath("id/segment?secreto=palabra");
    const parsed = new URL(path, "https://example.test");
    expect(parsed.pathname).toBe("/api/files/id%2Fsegment%3Fsecreto%3Dpalabra/content");
    expect([...parsed.searchParams.entries()]).toEqual([["localSearch", "1"]]);
    expect(path).not.toContain("consulta");
  });

  test("lee texto UTF-8 permitido, rechaza tipos activos, binarios y UTF-8 inválido", async () => {
    const allowed = new Response("Documento privado UTF-8: mañana", { headers: { "content-type": "text/plain; charset=utf-8" } });
    const allowedText = "Documento privado UTF-8: mañana";
    expect(await readLocalContentResponse(allowed, file(1))).toEqual({ text: allowedText, bytesRead: new TextEncoder().encode(allowedText).byteLength });

    const active = new Response("<script>no ejecutar</script>", { headers: { "content-type": "text/html" } });
    await expect(readLocalContentResponse(active, file(2))).rejects.toMatchObject({ code: "active-content" });

    const invalidUtf8 = new Response(new Uint8Array([0xff, 0xfe]), { headers: { "content-type": "text/plain" } });
    await expect(readLocalContentResponse(invalidUtf8, file(3))).rejects.toMatchObject({ code: "invalid-utf8" });

    const binary = new Response(new Uint8Array([0x61, 0x00, 0x62]), { headers: { "content-type": "text/plain" } });
    await expect(readLocalContentResponse(binary, file(4))).rejects.toMatchObject({ code: "binary" });
  });

  test("rechaza la lectura que supera el tamaño máximo y limpia los buffers temporales", async () => {
    const chunk = new Uint8Array([65, 66, 67, 68, 69, 70]);
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(chunk); controller.close(); } });
    const oversizedResponse = new Response(stream, { headers: { "content-type": "text/plain" } });
    await expect(readLocalContentResponse(oversizedResponse, file(5), 4)).rejects.toBeInstanceOf(LocalContentReadError);
    expect(Array.from(chunk)).toEqual([0, 0, 0, 0, 0, 0]);

    const okChunk = new Uint8Array([72, 105]);
    const okStream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(okChunk); controller.close(); } });
    const okResponse = new Response(okStream, { headers: { "content-type": "text/plain" } });
    expect(await readLocalContentResponse(okResponse, file(6))).toEqual({ text: "Hi", bytesRead: 2 });
    expect(Array.from(okChunk)).toEqual([0, 0]);
  });

  test("produce conteo y máximo dos snippets sin alterar ni enviar la consulta", () => {
    const text = "Contrato alfa. Otro contrato. Contrato final.";
    const result = findLocalTextMatches(text, "CONTRATO");
    expect(result.matchCount).toBe(3);
    expect(result.snippets).toHaveLength(2);
    expect(result.snippets[0].toLowerCase()).toContain("contrato");
    expect(findLocalTextMatches(text, "  ")).toEqual({ matchCount: 0, snippets: [] });
  });

  test("limpia la consulta y referencias a resultados al cerrar la vista", () => {
    const results = [{ snippet: "extracto confidencial" }];
    const cleared = clearLocalSearchSnapshot({ query: "frase privada", results });
    expect(cleared).toEqual({ query: "", results: [] });
    expect(results).toEqual([]);
  });
});
