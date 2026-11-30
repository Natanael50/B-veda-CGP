import { describe, expect, test } from "bun:test";
import path from "node:path";
import { getUploadStagingPath, resolveUploadPath } from "./file-storage";

describe("resolveUploadPath", () => {
  test("resuelve una ruta relativa válida dentro de storage/uploads", () => {
    expect(resolveUploadPath("user-id/file-id")).toBe(
      path.resolve(process.env.AEGIS_UPLOAD_ROOT || path.join(process.cwd(), "storage", "uploads"), "user-id", "file-id"),
    );
  });

  test("rechaza rutas absolutas, traversal y segmentos ambiguos", () => {
    expect(resolveUploadPath("/etc/passwd")).toBeNull();
    expect(resolveUploadPath("../outside/file")).toBeNull();
    expect(resolveUploadPath("user-id/../../outside/file")).toBeNull();
    expect(resolveUploadPath("user-id\\..\\outside\\file")).toBeNull();
    expect(resolveUploadPath("user-id//file-id")).toBeNull();
    expect(resolveUploadPath("")).toBeNull();
  });

  test("la ruta temporal solo acepta IDs internos seguros", () => {
    expect(getUploadStagingPath("upload-session-01")).toBe(
      path.resolve(process.env.AEGIS_UPLOAD_ROOT || path.join(process.cwd(), "storage", "uploads"), ".upload-tmp", "upload-session-01.part"),
    );
    expect(() => getUploadStagingPath("../outside")).toThrow();
  });
});
