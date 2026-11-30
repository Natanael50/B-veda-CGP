import { passwordStrength } from "./aegis";

export type EncryptedPasswordCredential = {
  id: string;
  serviceName: string;
  passwordEnc: string;
};

export type PasswordAuditFinding = {
  credentialId: string;
  serviceName: string;
  weak: boolean;
  reused: boolean;
};

export type PasswordAuditSummary = {
  checkedCount: number;
  unreadableCount: number;
  findings: PasswordAuditFinding[];
};

export type PasswordDecryptor = (ciphertext: string) => Promise<string>;

function abortError(): Error {
  const error = new Error("La revisión local fue cancelada");
  error.name = "AbortError";
  return error;
}

/**
 * Analiza credenciales descifradas únicamente durante esta llamada. El resultado
 * contiene metadatos de hallazgos, nunca las contraseñas ni sus derivados.
 */
export async function auditEncryptedCredentials(
  credentials: EncryptedPasswordCredential[],
  decrypt: PasswordDecryptor,
  signal?: AbortSignal,
): Promise<PasswordAuditSummary> {
  const decrypted: { credentialId: string; serviceName: string; password: string }[] = [];
  let unreadableCount = 0;

  for (const credential of credentials) {
    if (signal?.aborted) throw abortError();
    try {
      const password = await decrypt(credential.passwordEnc);
      if (signal?.aborted) throw abortError();
      decrypted.push({ credentialId: credential.id, serviceName: credential.serviceName, password });
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw abortError();
      unreadableCount += 1;
    }
  }

  const occurrences = new Map<string, string[]>();
  for (const item of decrypted) {
    if (!item.password) continue;
    const ids = occurrences.get(item.password) ?? [];
    ids.push(item.credentialId);
    occurrences.set(item.password, ids);
  }

  const reusedIds = new Set<string>();
  for (const ids of occurrences.values()) {
    if (ids.length > 1) ids.forEach((id) => reusedIds.add(id));
  }

  const findings = decrypted.flatMap((item): PasswordAuditFinding[] => {
    const weak = passwordStrength(item.password).score < 55;
    const reused = reusedIds.has(item.credentialId);
    return weak || reused
      ? [{ credentialId: item.credentialId, serviceName: item.serviceName, weak, reused }]
      : [];
  });

  // Soltar referencias locales cuanto antes. Ningún secreto forma parte del resultado.
  occurrences.clear();
  decrypted.forEach((item) => { item.password = ""; });
  decrypted.length = 0;
  reusedIds.clear();

  return { checkedCount: credentials.length - unreadableCount, unreadableCount, findings };
}
