"use client";

import { auditEncryptedCredentials, type EncryptedPasswordCredential, type PasswordAuditSummary } from "@/lib/password-audit";
import { api } from "./api-client";
import { decryptSecret } from "./crypto";

/** Obtiene el ciphertext por la API autenticada y descifra/anota solo en este dispositivo. */
export async function loadLocalPasswordAudit(signal?: AbortSignal): Promise<PasswordAuditSummary> {
  const { credentials } = await api<{ credentials: EncryptedPasswordCredential[] }>(
    "/api/credentials",
    signal ? { signal } : {},
  );
  return auditEncryptedCredentials(credentials, decryptSecret, signal);
}
