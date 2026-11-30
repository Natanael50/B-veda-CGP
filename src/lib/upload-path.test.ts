import { describe, expect, test } from "bun:test";
import { getDirectoryUploadFolderPath, parseUploadFolderPath } from "./upload-path";

describe("rutas relativas de carga de carpetas", () => {
  test("conserva carpetas anidadas y normaliza espacios exteriores", () => {
    expect(parseUploadFolderPath(" Proyecto / Diseños 2026 ")).toEqual(["Proyecto", "Diseños 2026"]);
  });

  test("rechaza traversal, rutas absolutas y separadores o segmentos ambiguos", () => {
    for (const path of [
      "../fuera",
      "proyecto/../../fuera",
      "/etc/passwd",
      "C:/Windows",
      "C:\\Windows\\Temp",
      "proyecto\\..\\fuera",
      "proyecto//subcarpeta",
      "proyecto/",
      "%2e%2e/fuera",
      "proyecto/%2E%2E/fuera",
      "proyecto%2f..%2ffuera",
      ".",
      "..",
    ]) {
      expect(parseUploadFolderPath(path)).toBeNull();
    }
  });

  test("rechaza rutas vacías, nombres de control, nombres demasiado largos y profundidad excesiva", () => {
    expect(parseUploadFolderPath("")).toBeNull();
    expect(parseUploadFolderPath("folder/\u0000bad")).toBeNull();
    expect(parseUploadFolderPath("x".repeat(121))).toBeNull();
    expect(parseUploadFolderPath(Array.from({ length: 33 }, (_, index) => `d${index}`).join("/"))).toBeNull();
  });

  test("deriva el directorio del selector de carpetas y valida el nombre final del archivo", () => {
    expect(getDirectoryUploadFolderPath({ name: "mapa.png", webkitRelativePath: "Proyecto/Media/mapa.png" })).toEqual({
      ok: true,
      folderPath: "Proyecto/Media",
    });
    expect(getDirectoryUploadFolderPath({ name: "solo.txt" })).toEqual({ ok: true, folderPath: null });
    expect(getDirectoryUploadFolderPath({ name: "mapa.png", webkitRelativePath: "../mapa.png" }).ok).toBe(false);
    expect(getDirectoryUploadFolderPath({ name: "otro.png", webkitRelativePath: "Proyecto/mapa.png" }).ok).toBe(false);
  });
});
