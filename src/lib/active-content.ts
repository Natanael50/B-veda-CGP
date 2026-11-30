const ACTIVE_CONTENT_EXTENSIONS = new Set([
  "html", "htm", "xhtml", "xht", "shtml", "svg", "svgz", "xml", "xsl", "xslt",
  "js", "mjs", "cjs", "css", "mht", "mhtml", "wasm",
]);

const ACTIVE_CONTENT_MIME_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/vnd.wap.xhtml+xml",
  "image/svg+xml",
  "application/svg+xml",
  "application/xml",
  "text/xml",
  "application/xslt+xml",
  "text/xsl",
  "application/javascript",
  "application/x-javascript",
  "text/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "text/css",
  "application/wasm",
  "application/x-mimearchive",
]);

/** Active documents stay download-only until the app has a genuinely isolated preview origin. */
export function isActiveContent(name: string, mimeType: string): boolean {
  const extension = name.trim().split(/[\\/]/).pop()?.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? "";
  const normalizedMimeType = mimeType.split(";", 1)[0].trim().toLowerCase();
  return ACTIVE_CONTENT_EXTENSIONS.has(extension) || ACTIVE_CONTENT_MIME_TYPES.has(normalizedMimeType);
}
