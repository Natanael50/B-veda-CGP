import { NextRequest } from "next/server";
import { getAuth, forbidden, unauthorized } from "@/lib/auth";
import { cleanupExpiredUploadSessions, createUploadSession, getUploadStorageSummary, toSessionInput, UploadDatabaseBusyError, UploadDestinationError, UploadDiskCapacityError, UploadFolderPathError, UploadQuotaError, validateUploadDestination, sessionDto } from "@/lib/upload-sessions";
import { resumableUploadInputSchema, uploadPolicyPayload } from "@/lib/upload-policy";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden iniciar cargas");

  try {
    await cleanupExpiredUploadSessions();
    const storage = await getUploadStorageSummary(auth.user.id);
    if (!storage) return unauthorized();
    return Response.json({ ...uploadPolicyPayload(), storage }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return Response.json({ error: "No se pudo consultar la política de carga" }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await getAuth(req);
  if (!auth) return unauthorized();
  if (auth.session.kind !== "AUTH") return forbidden("Los invitados no pueden iniciar cargas");

  const body = await req.json().catch(() => null);
  const parsed = resumableUploadInputSchema.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Datos de carga no válidos", details: parsed.error.flatten() }, { status: 400 });

  const destination = await validateUploadDestination(auth, parsed.data.folderId ?? null, parsed.data.vaultId ?? null);
  if ("response" in destination) return destination.response;

  try {
    await cleanupExpiredUploadSessions();
    const session = await createUploadSession(auth.user.id, toSessionInput(parsed.data, destination.destination));
    return Response.json({ upload: sessionDto(session) }, {
      status: 201,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof UploadQuotaError) return Response.json({ error: error.message }, { status: 507 });
    if (error instanceof UploadDiskCapacityError) return Response.json({ error: error.message }, { status: 507 });
    if (error instanceof UploadDestinationError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof UploadFolderPathError) return Response.json({ error: error.message }, { status: 400 });
    if (error instanceof UploadDatabaseBusyError) return Response.json({ error: "La base de datos está ocupada; vuelve a intentarlo" }, { status: 503 });
    return Response.json({ error: "No se pudo reservar la carga" }, { status: 503 });
  }
}
