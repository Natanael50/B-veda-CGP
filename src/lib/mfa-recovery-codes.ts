import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";

export const MFA_RECOVERY_CODE_COUNT = 10;
const RAW_CODE_BYTES = 16; // 128 bits de entropía criptográfica
const HASH_CONTEXT = "aegis-vault:mfa-recovery:v1:";

export type GeneratedMfaRecoveryCode = {
  code: string;
  salt: string;
  codeHash: string;
};

type StoredMfaRecoveryCode = {
  id: string;
  salt: string;
  codeHash: string;
};

function normalizeMfaRecoveryCode(value: string): string | null {
  const normalized = value.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-F0-9]{32}$/.test(normalized) ? normalized : null;
}

function digestCode(normalizedCode: string, salt: string): string {
  return createHash("sha256")
    .update(HASH_CONTEXT)
    .update(salt)
    .update(":")
    .update(normalizedCode)
    .digest("hex");
}

export function generateMfaRecoveryCode(): GeneratedMfaRecoveryCode {
  const rawCode = randomBytes(RAW_CODE_BYTES).toString("hex").toUpperCase();
  const salt = randomBytes(16).toString("hex");
  const code = rawCode.match(/.{1,8}/g)!.join("-");
  return { code, salt, codeHash: digestCode(rawCode, salt) };
}

export function matchesMfaRecoveryCode(
  submittedCode: string,
  stored: Pick<GeneratedMfaRecoveryCode, "salt" | "codeHash">,
): boolean {
  const normalized = normalizeMfaRecoveryCode(submittedCode);
  if (!normalized || !/^[a-f0-9]{32}$/.test(stored.salt) || !/^[a-f0-9]{64}$/.test(stored.codeHash)) return false;
  const candidate = Buffer.from(digestCode(normalized, stored.salt), "hex");
  const expected = Buffer.from(stored.codeHash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/**
 * Consumes one matching code with a conditional database update. Concurrent
 * attempts may both read it, but exactly one can change consumedAt from null.
 */
export async function consumeMfaRecoveryCode(userId: string, submittedCode: string): Promise<boolean> {
  const codes: StoredMfaRecoveryCode[] = await db.mfaRecoveryCode.findMany({
    where: { userId, consumedAt: null },
    select: { id: true, salt: true, codeHash: true },
  });

  for (const stored of codes) {
    if (!matchesMfaRecoveryCode(submittedCode, stored)) continue;
    const result = await db.mfaRecoveryCode.updateMany({
      where: { id: stored.id, userId, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    return result.count === 1;
  }

  return false;
}
