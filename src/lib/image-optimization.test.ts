import { describe, expect, test } from "bun:test";
import {
  chooseImageUploadFile,
  compareEncodedImage,
  isLocallyOptimizableImage,
  optimizeImageLocally,
} from "./image-optimization";

function fileOf(name: string, bytes: number[], type = "image/jpeg") {
  return new File([new Uint8Array(bytes)], name, { type, lastModified: 1234 });
}

describe("optimización local de imágenes", () => {
  test("solo selecciona JPEG y PNG estáticos para este flujo", () => {
    expect(isLocallyOptimizableImage(fileOf("foto.jpg", [1]))).toBe(true);
    expect(isLocallyOptimizableImage(fileOf("transparente.png", [1], "image/png"))).toBe(true);
    expect(isLocallyOptimizableImage(fileOf("animada.gif", [1], "image/gif"))).toBe(false);
    expect(isLocallyOptimizableImage(fileOf("foto.webp", [1], "image/webp"))).toBe(false);
  });

  test("usa la copia optimizada solo cuando el usuario la elige explícitamente", () => {
    const original = fileOf("foto.jpg", [1, 2, 3, 4]);
    const optimized = new File([new Uint8Array([9, 8])], "foto.webp", { type: "image/webp" });
    expect(chooseImageUploadFile(original, optimized, "original")).toBe(original);
    expect(chooseImageUploadFile(original, optimized, "optimized")).toBe(optimized);
    expect(chooseImageUploadFile(original, null, "optimized")).toBe(original);
  });

  test("registra el ahorro real y nombra WebP con su extensión correcta", () => {
    const original = fileOf("paisaje.final.jpg", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const result = compareEncodedImage(original, new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }));
    expect(result.status).toBe("optimized");
    expect(result.optimizedFile?.name).toBe("paisaje.final.webp");
    expect(result.originalBytes).toBe(10);
    expect(result.encodedBytes).toBe(3);
    expect(result.savedBytes).toBe(7);
    expect(result.savingsPercent).toBe(70);
  });

  test("si la codificación ocupa más, mantiene el original sin ahorro ficticio", () => {
    const original = fileOf("transparente.png", [1, 2, 3], "image/png");
    const result = compareEncodedImage(original, new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: "image/webp" }));
    expect(result.status).toBe("unchanged");
    expect(result.reason).toBe("no-savings");
    expect(result.optimizedFile).toBeNull();
    expect(result.savedBytes).toBe(0);
    expect(result.encodedBytes).toBe(5);
  });

  test("un error de decodificación o codificación conserva el original", async () => {
    const original = fileOf("foto.jpg", [1, 2, 3]);
    const result = await optimizeImageLocally(original, async () => { throw new Error("fallo simulado"); });
    expect(result.status).toBe("unchanged");
    expect(result.reason).toBe("failed");
    expect(result.optimizedFile).toBeNull();
    expect(chooseImageUploadFile(original, result.optimizedFile, "optimized")).toBe(original);
  });

  test("la optimización de prueba lee el origen sin alterarlo", async () => {
    const original = fileOf("original.png", [11, 22, 33, 44], "image/png");
    const before = Array.from(new Uint8Array(await original.arrayBuffer()));
    const result = await optimizeImageLocally(original, async (source, preferred, fallback, quality) => {
      expect(source).toBe(original);
      expect(preferred).toBe("image/webp");
      expect(fallback).toBe("image/png");
      expect(quality).toBeGreaterThan(0.8);
      return new Blob([new Uint8Array([7, 8])], { type: "image/webp" });
    });
    const after = Array.from(new Uint8Array(await original.arrayBuffer()));
    expect(result.status).toBe("optimized");
    expect(after).toEqual(before);
    expect(chooseImageUploadFile(original, result.optimizedFile, "original")).toBe(original);
  });

  test("rechaza resultados en JPEG para PNG para no perder transparencia", () => {
    const original = fileOf("con-alfa.png", [1, 2, 3, 4], "image/png");
    const result = compareEncodedImage(original, new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
    expect(result.status).toBe("unchanged");
    expect(result.reason).toBe("failed");
    expect(result.optimizedFile).toBeNull();
  });
});
