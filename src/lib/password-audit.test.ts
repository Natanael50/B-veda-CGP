import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PasswordAuditPanel } from "@/components/aegis/password-audit-panel";
import { loadLocalPasswordAudit } from "@/components/aegis/password-audit-client";
import { clearVaultKey, encryptSecret, setVaultKey } from "@/components/aegis/crypto";
import { auditEncryptedCredentials } from "@/lib/password-audit";

describe("revisión local de higiene de contraseñas", () => {
  test("detecta claves débiles y reutilizadas sin devolver el texto claro", async () => {
    const weakSecret = "123456";
    const reusedSecret = "Nubes!2025.x";
    const clearByCiphertext: Record<string, string> = {
      "cipher-a": weakSecret,
      "cipher-b": reusedSecret,
      "cipher-c": reusedSecret,
      "cipher-d": "R4nd0m!muy-larga-88",
    };
    const result = await auditEncryptedCredentials([
      { id: "credential-a", serviceName: "Tienda", passwordEnc: "cipher-a" },
      { id: "credential-b", serviceName: "Correo", passwordEnc: "cipher-b" },
      { id: "credential-c", serviceName: "Nube", passwordEnc: "cipher-c" },
      { id: "credential-d", serviceName: "Trabajo", passwordEnc: "cipher-d" },
    ], async (ciphertext) => clearByCiphertext[ciphertext]);

    expect(result.checkedCount).toBe(4);
    expect(result.unreadableCount).toBe(0);
    expect(result.findings).toEqual([
      { credentialId: "credential-a", serviceName: "Tienda", weak: true, reused: false },
      { credentialId: "credential-b", serviceName: "Correo", weak: false, reused: true },
      { credentialId: "credential-c", serviceName: "Nube", weak: false, reused: true },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(weakSecret);
    expect(serialized).not.toContain(reusedSecret);
  });

  test("no clasifica credenciales que no pudieron descifrarse como seguras", async () => {
    const result = await auditEncryptedCredentials([
      { id: "ok", serviceName: "Cuenta válida", passwordEnc: "cipher-ok" },
      { id: "broken", serviceName: "Cuenta ilegible", passwordEnc: "cipher-bad" },
    ], async (ciphertext) => {
      if (ciphertext === "cipher-bad") throw new Error("No se pudo descifrar");
      return "Long!SecureKey2026";
    });

    expect(result.checkedCount).toBe(1);
    expect(result.unreadableCount).toBe(1);
    expect(result.findings).toEqual([]);
  });

  test("la UI presenta hallazgos sin renderizar contraseñas y ofrece abrir la entrada", () => {
    const secret = "SyntheticSecret!NotForDisplay";
    const markup = renderToStaticMarkup(createElement(PasswordAuditPanel, {
      status: "ready",
      summary: {
        checkedCount: 1,
        unreadableCount: 0,
        findings: [{ credentialId: "credential-ui", serviceName: "Cuenta demostración", weak: true, reused: false }],
      },
      onOpenCredential: () => {},
      onUnlockManager: () => {},
    }));

    expect(markup).toContain("Cuenta demostración");
    expect(markup).toContain("Débil");
    expect(markup).toContain("Abrir en gestor");
    expect(markup).not.toContain(secret);
    expect(markup).not.toContain("passwordEnc");
  });

  test("el flujo de UI solo hace GET sin cuerpo y no conserva texto claro en su respuesta", async () => {
    const originalFetch = globalThis.fetch;
    const weakSecret = "Abc123!";
    const reusedSecret = "AuditSynthetic!NoSend-2026";
    const calls: { url: string; method: string; body: BodyInit | null | undefined }[] = [];
    try {
      await setVaultKey("password-audit-ui-test", "synthetic test key phrase");
      const weakCipher = await encryptSecret(weakSecret);
      const firstReusedCipher = await encryptSecret(reusedSecret);
      const secondReusedCipher = await encryptSecret(reusedSecret);
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body });
        return Response.json({ credentials: [
          { id: "weak", serviceName: "Tienda sintética", passwordEnc: weakCipher },
          { id: "reuse-a", serviceName: "Correo sintético", passwordEnc: firstReusedCipher },
          { id: "reuse-b", serviceName: "Nube sintética", passwordEnc: secondReusedCipher },
        ] });
      }) as typeof fetch;

      const result = await loadLocalPasswordAudit();
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("/api/credentials");
      expect(calls[0].method).toBe("GET");
      expect(calls[0].body).toBeUndefined();
      expect(JSON.stringify(calls)).not.toContain(weakSecret);
      expect(JSON.stringify(calls)).not.toContain(reusedSecret);
      expect(result.findings.map((finding) => finding.credentialId)).toEqual(["weak", "reuse-a", "reuse-b"]);
      expect(JSON.stringify(result)).not.toContain(weakSecret);
      expect(JSON.stringify(result)).not.toContain(reusedSecret);
    } finally {
      globalThis.fetch = originalFetch;
      clearVaultKey();
    }
  });
});
