import { NextRequest } from "next/server";
import { z } from "zod";
import { forbidden, getAuth, unauthorized } from "@/lib/auth";
import { validateUploadDestination } from "@/lib/upload-sessions";
import { acceptUploadRequestItemSchema } from "@/lib/upload-request-policy";
import {
  acceptOwnerUploadRequestItem,
  declineOwnerUploadRequestItem,
  ownerUploadRequestError,
} from "@/lib/upload-requests";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };
const declineSchema = z.object({ action: z.literal("decline") }).strict();

export async function POST(req: NextRequest, context: RouteContext) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden gestionar archivos recibidos");
  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  const action = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).action : null;

  if (action === "decline") {
    if (!declineSchema.safeParse(body).success) return Response.json({ error: "Acción no válida" }, { status: 400 });
    try {
      const declined = await declineOwnerUploadRequestItem(auth.user.id, id);
      if (!declined) return Response.json({ error: "Archivo pendiente no encontrado" }, { status: 404 });
      return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      return ownerUploadRequestError(error);
    }
  }

  const parsed = acceptUploadRequestItemSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Destino de aceptación no válido", details: parsed.error.flatten() }, { status: 400 });
  const destination = await validateUploadDestination(auth, parsed.data.folderId ?? null, null);
  if ("response" in destination) return destination.response;
  try {
    const result = await acceptOwnerUploadRequestItem(auth, id, destination.destination);
    if ("response" in result) return result.response;
    return Response.json(result, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return ownerUploadRequestError(error);
  }
}
