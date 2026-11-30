import { NextRequest } from "next/server";
import { forbidden, getAuth, unauthorized } from "@/lib/auth";
import { ownerUploadRequestError, revokeOwnerUploadRequest } from "@/lib/upload-requests";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden revocar solicitudes");
  const { id } = await context.params;
  try {
    const revoked = await revokeOwnerUploadRequest(auth.user.id, id);
    if (!revoked) return Response.json({ error: "Solicitud no encontrada" }, { status: 404 });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return ownerUploadRequestError(error);
  }
}
