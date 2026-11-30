import { describe, expect, test } from "bun:test";
import { isActiveContent } from "@/lib/active-content";

describe("isActiveContent", () => {
  test("bloquea extensiones activas aunque el MIME declare un tipo inocuo", () => {
    for (const name of ["page.html", "PAGE.SVG", "vector.svgz", "feed.xml", "module.mjs", "archive.mhtml"]) {
      expect(isActiveContent(name, "application/octet-stream")).toBe(true);
    }
  });

  test("bloquea MIME activos aunque la extensión parezca inocua", () => {
    for (const mimeType of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/javascript", "text/xml", "text/css"]) {
      expect(isActiveContent("document.bin", mimeType)).toBe(true);
    }
    expect(isActiveContent("document.txt", "text/html; charset=utf-8")).toBe(true);
  });

  test("no bloquea imagen raster, PDF ni texto plano", () => {
    expect(isActiveContent("photo.png", "image/png")).toBe(false);
    expect(isActiveContent("report.pdf", "application/pdf")).toBe(false);
    expect(isActiveContent("notes.txt", "text/plain; charset=utf-8")).toBe(false);
  });
});
