import { describe, expect, test } from "bun:test";
import { formatDuration, nextUploadChunk, uploadErrorCopy, uploadPercent } from "./upload-ux";

describe("upload UX helpers", () => {
  test("plans bounded chunks and a shorter final chunk", () => {
    expect(nextUploadChunk(0, 21, 8)).toEqual({ start: 0, end: 8 });
    expect(nextUploadChunk(16, 21, 8)).toEqual({ start: 16, end: 21 });
    expect(nextUploadChunk(21, 21, 8)).toBeNull();
  });

  test("rejects invalid chunk ranges", () => {
    expect(nextUploadChunk(-1, 10, 4)).toBeNull();
    expect(nextUploadChunk(0, 10, 0)).toBeNull();
    expect(nextUploadChunk(1.5, 10, 4)).toBeNull();
  });

  test("clamps and floors progress percentages", () => {
    expect(uploadPercent(1, 3)).toBe(33);
    expect(uploadPercent(12, 10)).toBe(100);
    expect(uploadPercent(-1, 10)).toBe(0);
    expect(uploadPercent(1, 0)).toBe(0);
  });

  test("formats ETA without rounding up to a minute too early", () => {
    expect(formatDuration(12)).toBe("12 s");
    expect(formatDuration(60)).toBe("1 min");
    expect(formatDuration(3660)).toBe("1 h 1 min");
    expect(formatDuration(Number.NaN)).toBe("—");
  });

  test("offers actionable next steps for quota, session and network errors", () => {
    expect(uploadErrorCopy(507).resolution).toContain("Libera espacio");
    expect(uploadErrorCopy(410).resolution).toContain("sesión nueva");
    expect(uploadErrorCopy(0).resolution).toContain("Comprueba tu conexión");
  });
});
