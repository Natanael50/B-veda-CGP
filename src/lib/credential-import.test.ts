import { describe, expect, test } from "bun:test";
import { makeCredentialImportDuplicateKey, parseCredentialImport } from "@/lib/credential-import";

describe("importación local de credenciales", () => {
  test("lee CSV con comas y comillas escapadas sin exponer contraseñas en errores", () => {
    const result = parseCredentialImport(
      'name,url,username,password,notes\r\n"Correo, personal",https://mail.example,ana@example.com,"p""ass,123","nota, privada"\r\n,https://invalid.example,user,,',
      "export.csv",
    );

    expect(result.error).toBeUndefined();
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      sourceRow: 2,
      serviceName: "Correo, personal",
      username: "ana@example.com",
      password: 'p"ass,123',
      notes: "nota, privada",
      errors: [],
    });
    expect(result.rows[1].errors).toContain("Falta el nombre del servicio.");
    expect(result.rows[1].errors).toContain("Falta la contraseña.");
    expect(JSON.stringify(result.rows[1].errors)).not.toContain("https://invalid.example");
  });

  test("admite exportación JSON anidada y señala contraseña ausente sin incluir su contenido", () => {
    const result = parseCredentialImport(JSON.stringify({ items: [
      { name: "Banco", favorite: true, login: { username: "ana", password: "secret-import-only", uris: [{ uri: "https://bank.example" }] } },
      { name: "Sin clave", login: { username: "otro" } },
    ] }), "bitwarden.json");

    expect(result.error).toBeUndefined();
    expect(result.rows[0]).toMatchObject({ serviceName: "Banco", username: "ana", url: "https://bank.example", isFavorite: true, errors: [] });
    expect(result.rows[1].errors).toContain("Falta la contraseña.");
    expect(result.rows[1].errors.join(" ")).not.toContain("secret-import-only");
  });

  test("rechaza formatos, estructura y tamaños desconocidos", () => {
    expect(parseCredentialImport("[]", "backup.txt").error).toContain("CSV o JSON");
    expect(parseCredentialImport("{", "backup.json").error).toContain("JSON no es válido");
    expect(parseCredentialImport(JSON.stringify({ unexpected: [] }), "backup.json").error).toContain("No se reconocen");
  });

  test("genera la misma clave para servicio y usuario con diferencias de mayúsculas y espacios", () => {
    expect(makeCredentialImportDuplicateKey("  Correo ", "Ana@Example.com")).toBe(
      makeCredentialImportDuplicateKey("correo", "ana@example.com"),
    );
  });
});
