import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";
import { toUnlockedNoteDto } from "@/lib/note-security";
import { isValidPinFormat, verifyPinWithLockout } from "@/lib/pin-attempts";
import { hasVaultAccess, lockedVaultResponse } from "@/lib/vault-access";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();

  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const pin = typeof body.pin === "string" ? body.pin : "";
  if (!isValidPinFormat(pin)) return Response.json({ error: "El PIN debe tener entre 4 y 12 dígitos" }, { status: 400 });

  const note = await db.note.findFirst({ where: { id, userId: auth.user.id, deletedAt: null } });
  if (!note) return Response.json({ error: "Nota no encontrada" }, { status: 404 });
  if (!await hasVaultAccess(auth, note.vaultId)) return lockedVaultResponse();
  if (!note.pinHash) return Response.json({ error: "La nota no está protegida con PIN" }, { status: 409 });

  const checked = await verifyPinWithLockout("note", id, auth.user.id, pin);
  if (checked.status === "locked") {
    return Response.json({ error: "pin_locked", message: "Demasiados intentos. Espera antes de volver a probar.", lockedUntil: checked.lockedUntil.toISOString() }, { status: 423, headers: { "Cache-Control": "private, no-store" } });
  }
  if (checked.status === "invalid") {
    return Response.json({ error: "pin_incorrect", message: "No se pudo desbloquear la nota.", attemptsRemaining: checked.attemptsRemaining }, { status: 423, headers: { "Cache-Control": "private, no-store" } });
  }
  if (checked.status !== "ok") return Response.json({ error: "La nota cambió; vuelve a cargarla." }, { status: 409 });

  const freshNote = await db.note.findFirst({ where: { id, userId: auth.user.id, deletedAt: null } });
  if (!freshNote || !freshNote.pinHash) return Response.json({ error: "La nota ya no está disponible" }, { status: 404 });
  return Response.json({ note: toUnlockedNoteDto(freshNote) }, { headers: { "Cache-Control": "private, no-store" } });
}
