import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { digestSessionToken, hashPin, verifyPin } from "./auth";
import { isValidPinFormat } from "./pin-attempts";
import { failedAttemptIncrementData, shouldLockAfterAttempts } from "./auth-security";
import { parseActivityTake } from "./activity-pagination";
import { toNoteListDto, toUnlockedNoteDto } from "./note-security";
import { canPermanentlyDeleteFolder } from "./trash-policy";

describe("PIN de notas", () => {
  test("hashPin usa un hash con sal verificable y rechaza otros PIN", () => {
    const stored = hashPin("4826");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPin("4826", stored)).toBe(true);
    expect(verifyPin("4827", stored)).toBe(false);
  });

  test("los PIN aceptados son de 4 a 12 dígitos decimales", () => {
    expect(isValidPinFormat("1234")).toBe(true);
    expect(isValidPinFormat("12345678")).toBe(true);
    expect(isValidPinFormat("123")).toBe(false);
    expect(isValidPinFormat("1234567890123")).toBe(false);
    expect(isValidPinFormat("12a4")).toBe(false);
    expect(isValidPinFormat(1234)).toBe(false);
  });

  test("el digest de sesión no conserva el token bearer original", () => {
    const token = "un-token-de-prueba";
    const digest = digestSessionToken(token);
    expect(digest).toMatch(/^sha256\$[a-f0-9]{64}$/);
    expect(digest).not.toContain(token);
  });

  test("sigue verificando hashes SHA-256 antiguos sin revelar el valor almacenado", () => {
    const stored = createHash("sha256").update("aegis-pin:1357").digest("hex");
    expect(verifyPin("1357", stored)).toBe(true);
    expect(verifyPin("0000", stored)).toBe(false);
  });

  test("el DTO de lista oculta contenido y hash en notas protegidas", () => {
    const dto = toNoteListDto({ id: "n1", title: "Privada", content: "dato sensible", pinHash: "scrypt$salt$hash" });
    expect(dto).toEqual({ id: "n1", title: "Privada", content: "", hasPin: true });
    expect("pinHash" in dto).toBe(false);
  });

  test("el DTO desbloqueado conserva contenido solo para la ruta posterior a verificación", () => {
    const dto = toUnlockedNoteDto({ id: "n1", title: "Privada", content: "dato sensible", pinHash: "scrypt$salt$hash" });
    expect(dto).toEqual({ id: "n1", title: "Privada", content: "dato sensible", hasPin: true });
    expect("pinHash" in dto).toBe(false);
  });
});

describe("controles de seguridad de API", () => {
  test("la actualización de intentos fallidos es un incremento de base de datos, no read-modify-write", () => {
    expect(failedAttemptIncrementData()).toEqual({ failedAttempts: { increment: 1 } });
    expect(shouldLockAfterAttempts(4, 5)).toBe(false);
    expect(shouldLockAfterAttempts(5, 5)).toBe(true);
  });

  test("take de actividad tiene límites enteros explícitos", () => {
    expect(parseActivityTake(null)).toBe(60);
    expect(parseActivityTake("1")).toBe(1);
    expect(parseActivityTake("200")).toBe(200);
    expect(parseActivityTake("201")).toBeNull();
    expect(parseActivityTake("0")).toBeNull();
    expect(parseActivityTake("2.5")).toBeNull();
    expect(parseActivityTake("1e2")).toBeNull();
  });

  test("el borrado permanente requiere que la carpeta esté en papelera y no tenga elementos activos", () => {
    expect(canPermanentlyDeleteFolder(false, false)).toBe(false);
    expect(canPermanentlyDeleteFolder(true, true)).toBe(false);
    expect(canPermanentlyDeleteFolder(true, false)).toBe(true);
  });
});
