import { NextRequest } from "next/server";
import { forbidden, getAuth, unauthorized } from "@/lib/auth";
import { createUploadRequestSchema } from "@/lib/upload-request-policy";
import {
  cleanupIncompleteUploadRequests,
  createUploadRequest,
  listOwnerUploadRequests,
  ownerUploadRequestError,
} from "@/lib/upload-requests";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden ver solicitudes de recepción");
  try {
    await cleanupIncompleteUploadRequests();
    const requests = await listOwnerUploadRequests(auth.user.id);
    return Response.json({ requests }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return ownerUploadRequestError(error);
  }
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden crear solicitudes de recepción");
  const body = await req.json().catch(() => null);
  const parsed = createUploadRequestSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Límites de solicitud no válidos", details: parsed.error.flatten() }, { status: 400 });
  try {
    const { request, token } = await createUploadRequest(auth.user.id, parsed.data);
    const requests = await listOwnerUploadRequests(auth.user.id);
    const dto = requests.find((item) => item.id === request.id);
    return Response.json({ request: dto, token }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return ownerUploadRequestError(error);
  }
}
