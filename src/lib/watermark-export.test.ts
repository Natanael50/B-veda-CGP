import { describe, expect, test } from "bun:test";
import {
  createWatermarkedImageCopy,
  MAX_WATERMARK_EXPORT_BYTES,
  validateWatermarkExportInput,
} from "./watermark-export";

function jpegBlob(payload: number[] = [0xff, 0xd8, 0xff, 0x10, 0x20]) {
  return new Blob([new Uint8Array(payload)], { type: "image/jpeg" });
}

describe("exportación local de copias con marca de agua", () => {
  test("genera una copia derivada sin alterar los bytes originales", async () => {
    const original = jpegBlob();
    const originalBytesBefore = Array.from(new Uint8Array(await original.arrayBuffer()));
    const renderedBytes = new Uint8Array([0xff, 0xd8, 0xff, 0x99, 0x88]);
    const received = { source: null as Blob | null };

    const result = await createWatermarkedImageCopy(
      original,
      "foto-original.jpeg",
      "image/jpeg",
      "AEGIS VAULT",
      {
        render: async (source, mimeType, text) => {
          received.source = source;
          expect(mimeType).toBe("image/jpeg");
          expect(text).toBe("AEGIS VAULT");
          return new Blob([renderedBytes], { type: "image/jpeg" });
        },
      },
    );

    const originalBytesAfter = Array.from(new Uint8Array(await original.arrayBuffer()));
    expect(received.source).toBe(original);
    expect(originalBytesAfter).toEqual(originalBytesBefore);
    expect(Array.from(new Uint8Array(await result.blob.arrayBuffer()))).toEqual(Array.from(renderedBytes));
    expect(result.blob).not.toBe(original);
  });

  test("una exportación cancelada antes de iniciar no procesa la imagen", async () => {
    const controller = new AbortController();
    controller.abort();
    let renderCalled = false;

    await expect(createWatermarkedImageCopy(
      jpegBlob(),
      "foto.jpg",
      "image/jpeg",
      "AEGIS VAULT",
      {
        signal: controller.signal,
        render: async () => {
          renderCalled = true;
          return jpegBlob();
        },
      },
    )).rejects.toMatchObject({ name: "AbortError" });

    expect(renderCalled).toBe(false);
  });

  test("rechaza SVG/HTML/PDF y formatos no admitidos antes de renderizar", async () => {
    expect(() => validateWatermarkExportInput("vector.svg", "image/svg+xml", 128)).toThrow(/SVG/);
    expect(() => validateWatermarkExportInput("pagina.html", "text/html", 128)).toThrow(/SVG/);
    expect(() => validateWatermarkExportInput("documento.pdf", "application/pdf", 128)).toThrow(/SVG/);
    expect(() => validateWatermarkExportInput("animada.gif", "image/gif", 128)).toThrow(/JPEG, PNG o WebP/);
  });

  test("rechaza el límite de tamaño antes de descargar o procesar el contenido", () => {
    expect(() => validateWatermarkExportInput(
      "grande.jpg",
      "image/jpeg",
      MAX_WATERMARK_EXPORT_BYTES + 1,
    )).toThrow(/hasta 20 MiB/);
  });

  test("nombra la copia según el formato real y conserva el MIME de salida", async () => {
    const result = await createWatermarkedImageCopy(
      jpegBlob(),
      "carpeta\\paisaje.final.jpeg",
      "image/jpeg; charset=binary",
      "Marca",
      { render: async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0x01])], { type: "image/jpeg" }) },
    );

    expect(result.fileName).toBe("paisaje.final-con-marca-de-agua.jpg");
    expect(result.mimeType).toBe("image/jpeg");
    expect(result.blob.type).toBe("image/jpeg");
    expect(result.blob.size).toBeGreaterThan(0);
  });

  test("no informa éxito si el codificador devuelve un formato distinto", async () => {
    await expect(createWatermarkedImageCopy(
      jpegBlob(),
      "foto.jpg",
      "image/jpeg",
      "AEGIS VAULT",
      { render: async () => new Blob([new Uint8Array([1])], { type: "image/png" }) },
    )).rejects.toThrow(/formato original/);
  });
});
