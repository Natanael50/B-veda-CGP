import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized, forbidden, logActivity, hashPin } from "@/lib/auth";
import { toNoteListDto } from "@/lib/note-security";
import { createNoteVersion, hasVersionableNoteChange, pruneNoteVersions } from "@/lib/note-versions";
import { isValidPinFormat, verifyPinWithLockout } from "@/lib/pin-attempts";
import { getVaultScope, hasVaultAccess, lockedVaultResponse, vaultScopeWhere } from "@/lib/vault-access";

/* Notas privadas: CRUD con PIN y autorización temporal de bóveda. */
function pinFailure(result: Awaited<ReturnType<typeof verifyPinWithLockout>>) {
  if (result.status === "locked") {
    return Response.json({ error: "pin_locked", message: "Demasiados intentos. Espera antes de volver a probar.", lockedUntil: result.lockedUntil.toISOString() }, { status: 423, headers: { "Cache-Control": "private, no-store" } });
  }
  if (result.status === "invalid") {
    return Response.json({ error: "pin_incorrect", message: "El PIN de la nota es incorrecto.", attemptsRemaining: result.attemptsRemaining }, { status: 423, headers: { "Cache-Control": "private, no-store" } });
  }
  return Response.json({ error: "pin_unavailable" }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
}

async function canAccessNoteVault(auth: NonNullable<Awaited<ReturnType<typeof getAuth>>>, vaultId: string | null) {
  return hasVaultAccess(auth, vaultId);
}

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const sp = req.nextUrl.searchParams;
  const requestedVault = sp.get("vaultId");
  if (requestedVault && !await canAccessNoteVault(auth, requestedVault)) {
    const exists = await db.vault.findFirst({ where: { id: requestedVault, userId }, select: { id: true } });
    return exists ? lockedVaultResponse() : Response.json({ error: "Bóveda no encontrada" }, { status: 404 });
  }
  const scope = await getVaultScope(userId, auth.session.id);
  const where: Record<string, unknown> = { userId, deletedAt: null, AND: [vaultScopeWhere(scope)] };
  if (requestedVault) where.vaultId = requestedVault;
  if (sp.get("favorite") === "1") where.isFavorite = true;
  const search = (sp.get("search") || "").trim().slice(0, 120);
  if (search) where.OR = [{ title: { contains: search } }, { pinHash: "", content: { contains: search } }];
  const notes = await db.note.findMany({ where, orderBy: { updatedAt: "desc" } });
  return Response.json({ notes: notes.map(toNoteListDto) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden crear notas");
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const title = String(body.title ?? "").trim().slice(0, 140) || "Nota sin título";
  const vaultId = String(body.vaultId ?? "") || null;
  if (vaultId && !await db.vault.findFirst({ where: { id: vaultId, userId } })) {
    return Response.json({ error: "La bóveda no existe o no te pertenece" }, { status: 404 });
  }
  if (!await canAccessNoteVault(auth, vaultId)) return lockedVaultResponse();
  if (body.pin !== undefined && body.pin !== null && body.pin !== "" && !isValidPinFormat(body.pin)) {
    return Response.json({ error: "El PIN debe tener entre 4 y 12 dígitos" }, { status: 400 });
  }
  const note = await db.note.create({
    data: {
      userId,
      title,
      content: String(body.content ?? "").slice(0, 200_000),
      tags: Array.isArray(body.tags) ? JSON.stringify(body.tags.slice(0, 12).map(String)) : "[]",
      vaultId,
      pinHash: typeof body.pin === "string" && body.pin ? hashPin(body.pin) : "",
    },
  });
  await logActivity(userId, "note_create", `Creaste la nota "${title}"`);
  return Response.json({ note: toNoteListDto(note) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  let note = await db.note.findFirst({ where: { id, userId, deletedAt: null } });
  if (!note) return Response.json({ error: "Nota no encontrada" }, { status: 404 });
  if (!await canAccessNoteVault(auth, note.vaultId)) return lockedVaultResponse();

  if (note.pinHash) {
    const suppliedPin = typeof body.unlockPin === "string" ? body.unlockPin : typeof body.pin === "string" ? body.pin : "";
    if (!isValidPinFormat(suppliedPin)) return Response.json({ error: "El PIN debe tener entre 4 y 12 dígitos" }, { status: 400 });
    const checked = await verifyPinWithLockout("note", id, userId, suppliedPin);
    if (checked.status !== "ok") return pinFailure(checked);
  }

  const refreshed = await db.note.findFirst({ where: { id, userId, deletedAt: null } });
  if (!refreshed) return Response.json({ error: "Nota no encontrada" }, { status: 404 });
  if (refreshed.pinHash !== note.pinHash) return Response.json({ error: "La nota cambió; vuelve a verificar el PIN." }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
  note = refreshed;
  if (!await canAccessNoteVault(auth, note.vaultId)) return lockedVaultResponse();

  if (body.pin !== undefined && body.pin !== null && body.pin !== "" && !isValidPinFormat(body.pin)) {
    return Response.json({ error: "El PIN debe tener entre 4 y 12 dígitos" }, { status: 400 });
  }
  const data: Record<string, unknown> = {};
  if (typeof body.title === "string" && body.title.trim()) data.title = body.title.trim().slice(0, 140);
  if (typeof body.content === "string") data.content = body.content.slice(0, 200_000);
  if (Array.isArray(body.tags)) data.tags = JSON.stringify(body.tags.slice(0, 12).map(String));
  if (typeof body.isFavorite === "boolean") data.isFavorite = body.isFavorite;
  if (body.vaultId !== undefined) {
    const vaultId = String(body.vaultId ?? "") || null;
    if (vaultId && !await db.vault.findFirst({ where: { id: vaultId, userId } })) {
      return Response.json({ error: "La bóveda no existe o no te pertenece" }, { status: 404 });
    }
    if (!await canAccessNoteVault(auth, vaultId)) return lockedVaultResponse();
    data.vaultId = vaultId;
  }
  if (body.pin === null) {
    data.pinHash = "";
    data.pinFailedAttempts = 0;
    data.pinLockedUntil = null;
  } else if (typeof body.pin === "string" && body.pin) {
    data.pinHash = hashPin(body.pin);
    data.pinFailedAttempts = 0;
    data.pinLockedUntil = null;
  }

  let updated: typeof note | null;
  if (hasVersionableNoteChange(note, data)) {
    try {
      updated = await db.$transaction(async (tx) => {
        await createNoteVersion(tx, note);
        const changed = await tx.note.updateMany({
          where: { id, userId, deletedAt: null, updatedAt: note.updatedAt, pinHash: note.pinHash, vaultId: note.vaultId },
          data,
        });
        if (changed.count !== 1) throw new Error("note_changed_during_versioned_update");

        await pruneNoteVersions(tx, id, userId);
        return tx.note.findFirst({ where: { id, userId, deletedAt: null } });
      });
    } catch (error) {
      if (error instanceof Error && error.message === "note_changed_during_versioned_update") {
        return Response.json({ error: "La nota cambió; vuelve a cargarla antes de guardar." }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
      }
      throw error;
    }
  } else {
    updated = await db.note.update({ where: { id }, data });
  }
  if (!updated) return Response.json({ error: "Nota no encontrada" }, { status: 404 });
  await logActivity(userId, "note_update", `Modificaste la nota "${updated.title}"`);
  return Response.json({ note: toNoteListDto(updated) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();
  const userId = auth.user.id;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const permanent = body.permanent === true;
  const note = await db.note.findFirst({ where: { id, userId, deletedAt: permanent ? { not: null } : null } });
  if (!note) return Response.json({ error: permanent ? "Nota no encontrada en la papelera" : "Nota no encontrada" }, { status: 404 });
  if (!await canAccessNoteVault(auth, note.vaultId)) return lockedVaultResponse();
  if (note.pinHash) {
    const suppliedPin = typeof body.pin === "string" ? body.pin : "";
    if (!isValidPinFormat(suppliedPin)) return Response.json({ error: "Se requiere el PIN de la nota (4 a 12 dígitos)" }, { status: 400 });
    const checked = await verifyPinWithLockout("note", id, userId, suppliedPin);
    if (checked.status !== "ok") return pinFailure(checked);
  }
  if (permanent) {
    await db.note.delete({ where: { id } });
    await logActivity(userId, "note_delete", `Eliminaste permanentemente la nota "${note.title}"`);
  } else {
    await db.note.update({ where: { id }, data: { deletedAt: new Date() } });
    await logActivity(userId, "note_delete", `Enviaste la nota "${note.title}" a la papelera`);
  }
  return Response.json({ ok: true });
}
