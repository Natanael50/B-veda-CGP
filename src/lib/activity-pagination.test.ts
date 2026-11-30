import { describe, expect, test } from "bun:test";
import { parseActivityTake } from "./activity-pagination";

describe("parseActivityTake", () => {
  test("aplica el valor por defecto y acepta el rango permitido", () => {
    expect(parseActivityTake(null)).toBe(60);
    expect(parseActivityTake("1")).toBe(1);
    expect(parseActivityTake("200")).toBe(200);
  });

  test("rechaza valores inválidos o mayores al máximo", () => {
    for (const raw of ["", "0", "-1", "201", "2.5", "1e2", "abc"]) {
      expect(parseActivityTake(raw)).toBeNull();
    }
  });
});
