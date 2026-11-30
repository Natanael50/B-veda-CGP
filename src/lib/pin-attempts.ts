import { db } from "@/lib/db";
import { verifyPin } from "@/lib/auth";

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 12;
export const PIN_MAX_FAILED_ATTEMPTS = 5;
export const PIN_LOCK_MINUTES = 15;

export function isValidPinFormat(pin: unknown): pin is string {
  return typeof pin === "string" && /^\d{4,12}$/.test(pin);
}

export type ProtectedPinKind = "note" | "vault";
export type PinCheckResult =
  | { status: "ok" }
  | { status: "invalid"; attemptsRemaining: number }
  | { status: "locked"; lockedUntil: Date }
  | { status: "missing" }
  | { status: "changed" };

type PinRecord = { id: string; pinHash: string; pinFailedAttempts: number; pinLockedUntil: Date | null };
type PinCompare = PinRecord & { userId: string };
type PinModelDelegate = {
  findFirst(args: { where: { id: string; userId: string }; select: { id: true; pinHash: true; pinFailedAttempts: true; pinLockedUntil: true } }): Promise<PinRecord | null>;
  updateMany(args: { where: PinCompare; data: { pinFailedAttempts: number; pinLockedUntil: Date | null } }): Promise<{ count: number }>;
};

/**
 * Verifica un PIN y mantiene en SQLite su contador de fallos. El updateMany incluye
 * los valores leídos como compare-and-set para que dos peticiones no pierdan incrementos.
 */
export async function verifyPinWithLockout(
  kind: ProtectedPinKind,
  id: string,
  userId: string,
  pin: string,
): Promise<PinCheckResult> {
  for (let retry = 0; retry < 3; retry++) {
    const result = await db.$transaction(async (tx): Promise<PinCheckResult | { status: "retry" }> => {
      const model = (kind === "note" ? tx.note : tx.vault) as unknown as PinModelDelegate;
      const record = await model.findFirst({
        where: { id, userId },
        select: { id: true, pinHash: true, pinFailedAttempts: true, pinLockedUntil: true },
      });
      if (!record || !record.pinHash) return { status: "missing" };

      const now = new Date();
      if (record.pinLockedUntil && record.pinLockedUntil > now) {
        return { status: "locked", lockedUntil: record.pinLockedUntil };
      }

      const current: PinCompare = {
        id,
        userId,
        pinHash: record.pinHash,
        pinFailedAttempts: record.pinFailedAttempts,
        pinLockedUntil: record.pinLockedUntil,
      };

      if (verifyPin(pin, record.pinHash)) {
        const changed = await model.updateMany({
          where: current,
          data: { pinFailedAttempts: 0, pinLockedUntil: null },
        });
        return changed.count === 1 ? { status: "ok" } : { status: "retry" };
      }

      // Al expirar un bloqueo, la siguiente ventana empieza con cero fallos.
      const baseAttempts = record.pinLockedUntil ? 0 : record.pinFailedAttempts;
      const attempts = baseAttempts + 1;
      const lockedUntil = attempts >= PIN_MAX_FAILED_ATTEMPTS
        ? new Date(now.getTime() + PIN_LOCK_MINUTES * 60_000)
        : null;
      const changed = await model.updateMany({
        where: current,
        data: { pinFailedAttempts: attempts, pinLockedUntil: lockedUntil },
      });
      if (changed.count !== 1) return { status: "retry" };
      return lockedUntil
        ? { status: "locked", lockedUntil }
        : { status: "invalid", attemptsRemaining: PIN_MAX_FAILED_ATTEMPTS - attempts };
    });

    if (result.status !== "retry") return result;
  }
  // Ante contención, fallar cerrado; el cliente puede reintentar sin perder intentos.
  return { status: "locked", lockedUntil: new Date(Date.now() + 1_000) };
}
