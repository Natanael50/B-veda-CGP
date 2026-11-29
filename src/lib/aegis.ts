/* Utilidades compartidas de AEGIS VAULT (seguras para cliente y servidor) */

export const APP_NAME = "AEGIS VAULT";
export const APP_SLOGAN = "Tu espacio digital. Bajo tu control.";

export const PLANS = {
  FREE: { label: "Gratuito", storage: 5 * 1024 ** 3, color: "#737D90" },
  PERSONAL: { label: "Personal", storage: 50 * 1024 ** 3, color: "#315EFB" },
  AVANZADO: { label: "Avanzado", storage: 200 * 1024 ** 3, color: "#159B78" },
} as const;

export type PlanId = keyof typeof PLANS;

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** i;
  return `${val >= 100 || i === 0 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

export const FILE_CATEGORIES: Record<string, { label: string; color: string; icon: string }> = {
  imagen: { label: "Imágenes", color: "#8B5CF6", icon: "image" },
  video: { label: "Vídeos", color: "#EC4899", icon: "video" },
  audio: { label: "Audio", color: "#F59E0B", icon: "music" },
  pdf: { label: "PDF", color: "#EF4444", icon: "pdf" },
  documento: { label: "Documentos", color: "#315EFB", icon: "doc" },
  hoja_calculo: { label: "Hojas de cálculo", color: "#159B78", icon: "sheet" },
  presentacion: { label: "Presentaciones", color: "#F97316", icon: "slides" },
  comprimido: { label: "Comprimidos", color: "#A16207", icon: "zip" },
  texto: { label: "Texto y código", color: "#64748B", icon: "txt" },
  otros: { label: "Otros", color: "#737D90", icon: "file" },
};

export function detectCategory(mime: string, name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (mime.startsWith("image/")) return "imagen";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (["doc", "docx", "odt", "rtf"].includes(ext) || mime.includes("word")) return "documento";
  if (["xls", "xlsx", "ods", "csv"].includes(ext) || mime.includes("sheet") || mime.includes("excel") || mime === "text/csv") return "hoja_calculo";
  if (["ppt", "pptx", "odp"].includes(ext) || mime.includes("presentation")) return "presentacion";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext) || mime.includes("zip") || mime.includes("compressed")) return "comprimido";
  if (["txt", "md", "json", "js", "ts", "py", "html", "css", "xml", "yml", "yaml"].includes(ext) || mime.startsWith("text/")) return "texto";
  return "otros";
}

export const VAULT_ICONS = ["vault", "user", "graduation", "briefcase", "folder-star", "file-text", "shield", "home", "heart", "star"] as const;

export const THEME_PALETTES: Record<string, { name: string; primary: string; bg: string; surface: string; text: string; secondary: string }> = {
  blue: { name: "Minimal Blue", primary: "#315EFB", bg: "#F7F8FC", surface: "#FFFFFF", text: "#182033", secondary: "#737D90" },
  graphite: { name: "Graphite", primary: "#343A40", bg: "#F5F6F7", surface: "#FFFFFF", text: "#20252B", secondary: "#6C757D" },
  emerald: { name: "Emerald", primary: "#159B78", bg: "#F5FAF8", surface: "#FFFFFF", text: "#172923", secondary: "#5C7A6E" },
  violet: { name: "Violet", primary: "#7656E8", bg: "#F8F6FF", surface: "#FFFFFF", text: "#242036", secondary: "#7E7691" },
  sand: { name: "Sand", primary: "#B58A5A", bg: "#FAF8F4", surface: "#FFFFFF", text: "#29251F", secondary: "#8A7E6D" },
  midnight: { name: "Midnight", primary: "#668BFF", bg: "#10141D", surface: "#191F2B", text: "#F3F5FA", secondary: "#8B94A9" },
};

export const DARK_VARIANTS: Record<string, { primary: string; bg: string; surface: string; text: string; secondary: string }> = {
  blue: { primary: "#5B82FF", bg: "#0E1118", surface: "#161B26", text: "#EEF1F8", secondary: "#8B94A9" },
  graphite: { primary: "#ADB5BD", bg: "#0D0F11", surface: "#17191C", text: "#EEF0F2", secondary: "#868E96" },
  emerald: { primary: "#2FC79E", bg: "#0A120F", surface: "#12201A", text: "#EAF6F1", secondary: "#7FA898" },
  violet: { primary: "#9C84F5", bg: "#0F0C1A", surface: "#191527", text: "#F1EFFA", secondary: "#9A92B5" },
  sand: { primary: "#D2A877", bg: "#12100C", surface: "#1D1A15", text: "#F5F1EA", secondary: "#A3977F" },
  midnight: { primary: "#668BFF", bg: "#10141D", surface: "#191F2B", text: "#F3F5FA", secondary: "#8B94A9" },
};

export function timeAgo(date: string | Date): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  const days = Math.floor(h / 24);
  if (days === 1) return "ayer";
  if (days < 30) return `hace ${days} días`;
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
}

export function formatDate(date: string | Date): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
}

export function formatDateTime(date: string | Date): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleString("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/* Evaluación de fortaleza de contraseñas (0-100) */
export function passwordStrength(pw: string): { score: number; label: string } {
  if (!pw) return { score: 0, label: "Vacía" };
  let score = 0;
  const length = pw.length;
  if (length >= 8) score += 20;
  if (length >= 12) score += 15;
  if (length >= 16) score += 10;
  if (/[a-z]/.test(pw)) score += 10;
  if (/[A-Z]/.test(pw)) score += 15;
  if (/\d/.test(pw)) score += 10;
  if (/[^A-Za-z0-9]/.test(pw)) score += 15;
  if (/(.)\1{2,}/.test(pw)) score -= 10;
  if (/^(?:password|123456|qwerty|admin|welcome)/i.test(pw)) score = 5;
  score = Math.max(0, Math.min(100, score));
  const label = score >= 80 ? "Fuerte" : score >= 55 ? "Media" : score >= 30 ? "Débil" : "Muy débil";
  return { score, label };
}

export function generatePasswordClient(length: number, useLetters: boolean, useNumbers: boolean, useSymbols: boolean): string {
  const letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const numbers = "0123456789";
  const symbols = "!@#$%^&*()-_=+[]{};:,.?/";
  let pool = "";
  if (useLetters) pool += letters;
  if (useNumbers) pool += numbers;
  if (useSymbols) pool += symbols;
  if (!pool) pool = letters;
  const arr = new Uint32Array(length);
  crypto.getRandomValues(arr);
  let out = "";
  for (let i = 0; i < length; i++) out += pool[arr[i] % pool.length];
  return out;
}

export const ACTIVITY_TYPES: Record<string, string> = {
  file_upload: "Archivo subido",
  file_download: "Archivo descargado",
  file_rename: "Archivo renombrado",
  file_delete: "Archivo eliminado",
  file_restore: "Archivo restaurado",
  folder_create: "Carpeta creada",
  folder_delete: "Carpeta eliminada",
  note_create: "Nota creada",
  note_update: "Nota modificada",
  note_delete: "Nota eliminada",
  credential_create: "Contraseña creada",
  credential_update: "Contraseña actualizada",
  credential_delete: "Contraseña eliminada",
  vault_create: "Bóveda creada",
  vault_update: "Bóveda modificada",
  vault_delete: "Bóveda eliminada",
  vault_unlock: "Bóveda desbloqueada",
  invite_create: "Código de invitación creado",
  invite_used: "Código de invitación usado",
  invite_revoke: "Código de invitación revocado",
  login: "Sesión iniciada",
  logout: "Sesión cerrada",
  register: "Cuenta creada",
  settings_update: "Ajustes modificados",
  password_change: "Contraseña cambiada",
  security_2fa: "Autenticación de dos factores",
  session_revoke: "Sesión cerrada remotamente",
  backup_create: "Copia de seguridad creada",
  trash_empty: "Papelera vaciada",
  export_data: "Datos exportados",
  notification: "Notificación",
};
