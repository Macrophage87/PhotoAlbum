/**
 * A Content-Disposition header that names the file the same in every browser: a plain ASCII name for the old ones
 * (anything else made "_"), and the real name, UTF-8 and percent-encoded, in `filename*` (RFC 5987), which the rest
 * prefer. Percent-encoding inside the plain `filename=` is kept literally by Firefox and Safari ("Caf%C3%A9.jpg").
 */
export function contentDisposition(kind: "inline" | "attachment", fileName: string): string {
  // Never a path, a line break, or nothing at all.
  const name = fileName.replace(/[\\/\r\n\t\0]/g, "_").trim() || "download";
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  // encodeURIComponent leaves ' ( ) * ! as they are; RFC 5987's attr-char does not allow them.
  const encoded = encodeURIComponent(name).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** The file extension a 3D scan's format is saved with, so a phone or computer knows what opens it. */
export const SCAN_EXT: Record<string, string> = { "model/gltf-binary": "glb", "model/vnd.usdz+zip": "usdz", "application/x-ply": "ply", "application/x-spz": "spz" };

/** `name` with `ext` on the end unless it already ends so (in any case). */
export function withExtension(name: string, ext: string): string {
  const base = name.trim() || "scan";
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base.replace(/\.[A-Za-z0-9]{1,5}$/, "")}.${ext}`;
}
