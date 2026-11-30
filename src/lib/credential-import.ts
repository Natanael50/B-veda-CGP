export const MAX_CREDENTIAL_IMPORT_ROWS = 500;
export const MAX_CREDENTIAL_IMPORT_BYTES = 5 * 1024 * 1024;

export type ImportedCredential = {
  sourceRow: number;
  serviceName: string;
  username: string;
  password: string;
  url: string;
  category: string;
  notes: string;
  isFavorite: boolean;
  errors: string[];
};

export type CredentialImportParseResult = {
  rows: ImportedCredential[];
  error?: string;
};

const CATEGORIES = new Set(["general", "redes", "bancos", "trabajo", "correo", "entretenimiento"]);

function normalizeHeader(value: string): string {
  return value.toLocaleLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

const HEADER_ALIASES: Record<string, keyof RawCredential> = {
  name: "serviceName",
  title: "serviceName",
  servicename: "serviceName",
  service: "serviceName",
  site: "serviceName",
  app: "serviceName",
  username: "username",
  user: "username",
  email: "username",
  account: "username",
  loginusername: "username",
  loginuser: "username",
  emailaddress: "username",
  password: "password",
  pass: "password",
  loginpassword: "password",
  url: "url",
  website: "url",
  websiteurl: "url",
  uri: "url",
  loginuri: "url",
  loginurl: "url",
  hostname: "url",
  domain: "url",
  notes: "notes",
  note: "notes",
  comment: "notes",
  category: "category",
  folder: "category",
  favorite: "isFavorite",
  isfavorite: "isFavorite",
};

type RawCredential = {
  serviceName?: string;
  username?: string;
  password?: string;
  url?: string;
  category?: string;
  notes?: string;
  isFavorite?: string;
};

function parseCsv(source: string): string[][] {
  const text = source.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error("El CSV contiene comillas sin cerrar.");
  row.push(field);
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function objectValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const text = textValue(value);
    if (text.length > 0) return text;
  }
  return "";
}

function jsonRecords(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  const root = objectValue(parsed);
  for (const key of ["credentials", "logins", "items"]) {
    if (Array.isArray(root[key])) return root[key] as unknown[];
  }
  if (["name", "title", "serviceName", "password", "login"].some((key) => key in root)) return [root];
  return null;
}

function mapJsonRecord(value: unknown, sourceRow: number): ImportedCredential {
  const item = objectValue(value);
  const login = objectValue(item.login);
  const uris = Array.isArray(login.uris) ? login.uris : [];
  const firstUri = objectValue(uris[0]);
  const favorite = item.favorite ?? item.isFavorite;
  const raw: RawCredential = {
    serviceName: firstText(item.serviceName, item.title, item.name, login.name),
    username: firstText(item.username, item.login_username, item.email, login.username, item.loginUsername),
    password: firstText(item.password, item.login_password, login.password, item.loginPassword),
    url: firstText(item.url, item.website, item.login_uri, item.loginUri, login.url, firstUri.uri, item.hostname),
    notes: firstText(item.notes, item.note, login.notes),
    category: firstText(item.category, item.folderName, item.folder),
    isFavorite: typeof favorite === "boolean" ? String(favorite) : textValue(favorite),
  };
  return validateRaw(raw, sourceRow);
}

function validateRaw(raw: RawCredential, sourceRow: number): ImportedCredential {
  const serviceName = (raw.serviceName ?? "").trim();
  const username = raw.username ?? "";
  const password = raw.password ?? "";
  const url = (raw.url ?? "").trim();
  const notes = raw.notes ?? "";
  const requestedCategory = (raw.category ?? "").trim().toLocaleLowerCase();
  const category = CATEGORIES.has(requestedCategory) ? requestedCategory : "general";
  const favorite = (raw.isFavorite ?? "").trim().toLocaleLowerCase();
  const errors: string[] = [];

  if (!serviceName) errors.push("Falta el nombre del servicio.");
  else if (serviceName.length > 100) errors.push("El nombre del servicio supera 100 caracteres.");
  if (!password) errors.push("Falta la contraseña.");
  else if (password.length > 9_000) errors.push("La contraseña supera el límite permitido.");
  if (username.length > 160) errors.push("El usuario supera 160 caracteres.");
  if (url.length > 400) errors.push("La URL supera 400 caracteres.");
  if (notes.length > 2_000) errors.push("Las notas superan 2000 caracteres.");

  return {
    sourceRow,
    serviceName,
    username,
    password,
    url,
    category,
    notes,
    isFavorite: ["true", "1", "yes", "sí", "si"].includes(favorite),
    errors,
  };
}

function parseCsvRecords(source: string): CredentialImportParseResult {
  let records: string[][];
  try {
    records = parseCsv(source);
  } catch {
    return { rows: [], error: "No se pudo leer el CSV. Revisa las comillas y vuelve a intentarlo." };
  }
  if (records.length < 2) return { rows: [], error: "El CSV no contiene filas para importar." };
  const headers = records[0].map((header) => HEADER_ALIASES[normalizeHeader(header)]);
  if (!headers.includes("serviceName") || !headers.includes("password")) {
    return { rows: [], error: "No se reconocen las columnas. El CSV necesita nombre del servicio y contraseña." };
  }
  const dataRows = records.slice(1).filter((cells) => cells.some((cell) => cell.trim().length > 0));
  if (dataRows.length > MAX_CREDENTIAL_IMPORT_ROWS) {
    return { rows: [], error: `El archivo supera el límite de ${MAX_CREDENTIAL_IMPORT_ROWS} registros.` };
  }
  return {
    rows: dataRows.map((cells, index) => {
      const raw: RawCredential = {};
      headers.forEach((field, column) => {
        if (field && raw[field] === undefined) raw[field] = cells[column] ?? "";
      });
      return validateRaw(raw, index + 2);
    }),
  };
}

export function makeCredentialImportDuplicateKey(serviceName: string, username: string): string {
  const normalize = (value: string) => value.trim().normalize("NFKC").toLocaleLowerCase();
  return JSON.stringify([normalize(serviceName), normalize(username)]);
}

export function parseCredentialImport(source: string, filename: string): CredentialImportParseResult {
  if (new TextEncoder().encode(source).byteLength > MAX_CREDENTIAL_IMPORT_BYTES) {
    return { rows: [], error: "El archivo supera el límite de 5 MiB." };
  }
  const extension = filename.toLocaleLowerCase().split(".").pop();
  if (extension === "csv") return parseCsvRecords(source);
  if (extension !== "json") return { rows: [], error: "Elige un archivo CSV o JSON." };

  let parsed: unknown;
  try {
    parsed = JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {
    return { rows: [], error: "El JSON no es válido. Revisa el archivo y vuelve a intentarlo." };
  }
  const records = jsonRecords(parsed);
  if (!records) return { rows: [], error: "No se reconocen registros de contraseñas en este JSON." };
  if (records.length > MAX_CREDENTIAL_IMPORT_ROWS) {
    return { rows: [], error: `El archivo supera el límite de ${MAX_CREDENTIAL_IMPORT_ROWS} registros.` };
  }
  return { rows: records.map((record, index) => mapJsonRecord(record, index + 1)) };
}
