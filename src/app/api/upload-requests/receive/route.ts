import { NextRequest } from "next/server";
import { startUploadRequestItem, uploadRequestTokenFromHeader, publicUploadRequestError, cleanupIncompleteUploadRequests, UploadRequestFault } from "@/lib/upload-requests";
import { startUploadRequestItemSchema } from "@/lib/upload-request-policy";
import { uploadRequestSessionDto } from "@/lib/upload-requests";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const token = uploadRequestTokenFromHeader(req);
  if (!token) return Response.json({ error: "Solicitud no disponible" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  const body = await req.json().catch(() => null);
  const parsed = startUploadRequestItemSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Archivo o tamaño no válido", details: parsed.error.flatten() }, { status: 400, headers: { "Cache-Control": "no-store" } });
  try {
    await cleanupIncompleteUploadRequests();
    const item = await startUploadRequestItem(token, parsed.data);
    return Response.json({ upload: uploadRequestSessionDto(item) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof UploadRequestFault) return publicUploadRequestError(error);
    return publicUploadRequestError(error);
  }
}
