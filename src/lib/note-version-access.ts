import type { AuthContext } from "@/lib/auth";
import { db } from "@/lib/db";
import { isValidPinFormat, verifyPinWithLockout } from "@/lib/pin-attempts";
import { hasVaultAccess, lockedVaultResponse } from "@/lib/vault-access";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };

function pinError(result: Awaited<ReturnType<typeof verifyPinWithLockout>>) {
  if (result.status === "locked") {
    return Response.json(
      { error: "pin_locked", message: "Demasiados intentos. Espera antes de volver a probar.", lockedUntil: result.lockedUntil.toISOString() },
      { status: 423, headers: PRIVATE_HEADERS },
    );
  }
  if (result.status === "invalid") {
    return Response.json(
      { error: "pin_incorrect", message: "El PIN de la nota es incorrecto.", attemptsRemaining: result.attemptsRemaining },
      { status: 423, headers: PRIVATE_HEADERS },
    );
  }
  return Response.json({ error: "pin_unavailable" }, { status: 409, headers: PRIVATE_HEADERS });
}

export type AuthorizedNoteVersion = {
  id: string;
  userId: string;
  vaultId: string | null;
  title: string;
  content: string;
  tags: string;
  pinHash: string;
  updatedAt: Date;
  deletedAt: Date | null;
};

export type NoteVersionAccessResult =
  | { note: AuthorizedNoteVersion; response?: never }
  | { note?: never; response: Response };

/** Rechecks ownership, vault access and the current note PIN before history data is read or restored. */
export async function authorizeNoteVersionAccess(
  auth: AuthContext,
  noteId: string,
  suppliedPin: unknown,
): Promise<NoteVersionAccessResult> {
  const where = { id: noteId, userId: auth.user.id, deletedAt: null };
  const note = await db.note.findFirst({ where });
  if (!note) return { response: Response.json({ error: "Nota no encontrada" }, { status: 404, headers: PRIVATE_HEADERS }) };
  if (!await hasVaultAccess(auth, note.vaultId)) return { response: lockedVaultResponse() };

  if (note.pinHash) {
    if (!isValidPinFormat(suppliedPin)) {
      return { response: Response.json({ error: "Se requiere el PIN de la nota (4 a 12 dígitos)" }, { status: 400, headers: PRIVATE_HEADERS }) };
    }
    const checked = await verifyPinWithLockout("note", note.id, auth.user.id, suppliedPin);
    if (checked.status !== "ok") return { response: pinError(checked) };
  }

  const freshNote = await db.note.findFirst({ where });
  if (!freshNote) return { response: Response.json({ error: "Nota no encontrada" }, { status: 404, headers: PRIVATE_HEADERS }) };
  if (freshNote.pinHash !== note.pinHash) {
    return { response: Response.json({ error: "La nota cambió; vuelve a verificar el PIN." }, { status: 409, headers: PRIVATE_HEADERS }) };
  }
  if (!await hasVaultAccess(auth, freshNote.vaultId)) return { response: lockedVaultResponse() };

  return { note: freshNote };
}
