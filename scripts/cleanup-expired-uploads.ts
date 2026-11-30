import { db } from "../src/lib/db";
import { cleanupExpiredUploadSessions } from "../src/lib/upload-sessions";
import { cleanupIncompleteUploadRequests } from "../src/lib/upload-requests";

try {
  const cleaned = await cleanupExpiredUploadSessions();
  const received = await cleanupIncompleteUploadRequests();
  console.log(`Sesiones de carga limpiadas: ${cleaned}; cargas incompletas de solicitudes: ${received}`);
} catch (error) {
  console.error("No se pudieron limpiar las cargas vencidas o incompletas", error instanceof Error ? error.message : "error desconocido");
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
