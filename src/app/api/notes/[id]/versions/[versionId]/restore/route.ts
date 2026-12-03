import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, logActivity, unauthorized } from "@/lib/auth";
import { toNoteListDto } from "@/lib/note-security";
import { createNoteVersion, pruneNoteVersions } from "@/lib/note-versions";
import { authorizeNoteVersionAccess } from "@/lib/note-version-access";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };
const NOTE_TITLE_MAX_LENGTH = 140;
const NOTE_CONTENT_MAX_LENGTH = 200_000;

class NoteChangedDuringRestoreError extends Error {}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string; versionId: string }> }) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();

  const { id, versionId } = await ctx.params;
  if (!versionId || versionId.length > 100) {
    return Response.json({ error: "Versión no encontrada" }, { status: 404, headers: PRIVATE_HEADERS });
  }

  const parsedBody = await req.json().catch(() => null);
  const body = parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)
    ? parsedBody as Record<string, unknown>
    : {};
  const suppliedPin = typeof body.unlockPin === "string" ? body.unlockPin : typeof body.pin === "string" ? body.pin : "";
  const access = await authorizeNoteVersionAccess(auth, id, suppliedPin);
  if (!access.note) return access.response;

  const version = await db.noteVersion.findFirst({
    where: { id: versionId, noteId: access.note.id, userId: auth.user.id },
    select: { id: true, title: true, content: true, tags: true },
  });
  if (!version) return Response.json({ error: "Versión no encontrada" }, { status: 404, headers: PRIVATE_HEADERS });
  if (version.title.length > NOTE_TITLE_MAX_LENGTH || version.content.length > NOTE_CONTENT_MAX_LENGTH) {
    return Response.json({ error: "La versión excede los límites admitidos y no se puede restaurar." }, { status: 409, headers: PRIVATE_HEADERS });
  }

  if (version.title === access.note.title && version.content === access.note.content && version.tags === access.note.tags) {
    return Response.json({ note: toNoteListDto(access.note), restored: false }, { headers: PRIVATE_HEADERS });
  }

  let updated;
  try {
    updated = await db.$transaction(async (tx) => {
      await createNoteVersion(tx, access.note);
      const changed = await tx.note.updateMany({
        where: {
          id: access.note.id,
          userId: auth.user.id,
          deletedAt: null,
          updatedAt: access.note.updatedAt,
          pinHash: access.note.pinHash,
          vaultId: access.note.vaultId,
        },
        data: { title: version.title, content: version.content, tags: version.tags },
      });
      if (changed.count !== 1) throw new NoteChangedDuringRestoreError();

      await pruneNoteVersions(tx, access.note.id, auth.user.id);

      return tx.note.findFirst({ where: { id: access.note.id, userId: auth.user.id, deletedAt: null } });
    });
  } catch (error) {
    if (error instanceof NoteChangedDuringRestoreError) {
      return Response.json({ error: "La nota cambió; vuelve a cargar el historial." }, { status: 409, headers: PRIVATE_HEADERS });
    }
    throw error;
  }

  if (!updated) return Response.json({ error: "Nota no encontrada" }, { status: 404, headers: PRIVATE_HEADERS });
  await logActivity(auth.user.id, "note_restore", `Restauraste una versión de la nota "${updated.title}"`);
  return Response.json({ note: toNoteListDto(updated), restored: true }, { headers: PRIVATE_HEADERS });
}
