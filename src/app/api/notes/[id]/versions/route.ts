import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getAuth, unauthorized } from "@/lib/auth";
import { MAX_NOTE_VERSIONS } from "@/lib/note-versions";
import { authorizeNoteVersionAccess } from "@/lib/note-version-access";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await getAuth(req);
  if (!auth || auth.session.kind !== "AUTH") return unauthorized();

  const { id } = await ctx.params;
  const access = await authorizeNoteVersionAccess(auth, id, req.headers.get("x-note-pin"));
  if (!access.note) return access.response;

  const versionId = req.nextUrl.searchParams.get("versionId");
  if (versionId) {
    const version = await db.noteVersion.findFirst({
      where: { id: versionId, noteId: access.note.id, userId: auth.user.id },
      select: { id: true, title: true, content: true, tags: true, createdAt: true },
    });
    if (!version) return Response.json({ error: "Versión no encontrada" }, { status: 404, headers: PRIVATE_HEADERS });
    return Response.json({ version }, { headers: PRIVATE_HEADERS });
  }

  const versions = await db.noteVersion.findMany({
    where: { noteId: access.note.id, userId: auth.user.id },
    orderBy: { versionNumber: "desc" },
    take: MAX_NOTE_VERSIONS,
    select: { id: true, title: true, createdAt: true },
  });
  return Response.json({ versions }, { headers: PRIVATE_HEADERS });
}
