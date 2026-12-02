import { z } from "zod";
import { envFlag } from "./env-flag";

const boolish = z
  .string()
  .optional()
  .transform((v) => v === undefined || v === "" ? undefined : envFlag(v));

/**
 * MIN_APP_VERSION as a number, or undefined for no minimum. Read on every request, so a mistyped value (a version name
 * such as 1.2026.1201.2210 instead of the version code) must not take the whole album down: it is ignored, and said so.
 */
function appVersionFloor(v: string | undefined): number | undefined {
  const raw = v?.trim() ?? "";
  if (raw === "" || /^0+$/.test(raw)) return undefined;
  if (/^\d{1,9}$/.test(raw)) return Number(raw);
  console.warn(`[env] MIN_APP_VERSION=${JSON.stringify(raw)} is not a version code (a whole number, such as the "versionCode" the Android release prints), so no minimum is applied`);
  return undefined;
}

/** A URL that may be left blank: .env.example ships the optional endpoints
 *  as `NAME=`, and an empty value means "unset" (zod's url() check would
 *  otherwise reject the empty string before any transform runs). */
const optionalUrl = z.string().optional().transform((v) => (v ? v : undefined)).pipe(z.string().url().optional());
/** A URL with a default that also applies when the variable is present but blank. */
const urlWithDefault = (fallback: string) => z.string().optional().transform((v) => (v ? v : fallback)).pipe(z.string().url());

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: urlWithDefault("http://localhost:3000"),
  // Read by src/proxy.ts on each request: HSTS (sent when APP_URL is https) also covers every subdomain.
  HSTS_INCLUDE_SUBDOMAINS: boolish.transform((v) => v ?? false),
  DATABASE_URL: z.string().min(1),
  ADMIN_EMAIL: z.string().email().optional().or(z.literal("").transform(() => undefined)),
  // All sign-in emails together, per hour: past this nobody is sent a new link until the hour moves on.
  SIGN_IN_MAIL_PER_HOUR: z.coerce.number().int().positive().default(200),
  SMTP_HOST: z.string().optional().transform((v) => (v ? v : undefined)),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional().transform((v) => (v ? v : undefined)),
  SMTP_PASS: z.string().optional().transform((v) => (v ? v : undefined)),
  SMTP_SECURE: boolish.transform((v) => v ?? false),
  // Refuse to send over a mail connection that does not switch to TLS (see smtpRequiresTls in src/lib/auth/email.ts).
  // Unset: on for any relay but one on this machine or this compose network; false turns it off.
  SMTP_REQUIRE_TLS: boolish,
  SMTP_FROM: z.string().default("Family Album <album@localhost>"),
  // "tiered" is Option 2: originals move to S3 once processed, and S3 moves them to Glacier Instant Retrieval later.
  STORAGE_DRIVER: z.enum(["local", "tiered"]).default("local"),
  PHOTO_STORAGE_ROOT: z.string().default("/data/photos"),
  ORIGINALS_S3_BUCKET: z.string().optional().transform((v) => (v ? v : undefined)),
  // Required with "tiered", and different for every install sharing the bucket (live/, staging/): a staging copy of
  // live's database deleting a photo must never delete live's original.
  ORIGINALS_S3_PREFIX: z.string().default("").transform((v) => (v && !v.endsWith("/") ? `${v}/` : v)),
  // How long after an item was last processed its original moves to S3, and how long a copy fetched back for work is kept.
  ORIGINALS_OFFLOAD_AFTER_HOURS: z.coerce.number().positive().default(24),
  // Must match the bucket's lifecycle rule: an original older than this when it first goes up goes straight to Glacier IR.
  ORIGINALS_GLACIER_AFTER_DAYS: z.coerce.number().int().positive().default(90),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(100 * 1024 * 1024),
  MAX_IMPORT_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024 * 1024),
  // Short clips only: longer videos go to YouTube. Phone video runs 65 to 400 MB per minute, hence the separate byte cap.
  MAX_CLIP_SECONDS: z.coerce.number().int().positive().default(90),
  MAX_VIDEO_UPLOAD_BYTES: z.coerce.number().int().positive().default(1024 * 1024 * 1024),
  // The oldest Android app (its version code) the album still answers; older ones are told to update. Blank or 0: no
  // minimum. A value that is not a whole number is ignored with a warning, never a reason for the site not to start.
  MIN_APP_VERSION: z.string().optional().transform(appVersionFloor),
  // 3D scans: a gaussian-splat .ply from a phone scanner is often several hundred MB, so scans get their own cap.
  MAX_SCAN_UPLOAD_BYTES: z.coerce.number().int().positive().default(1024 * 1024 * 1024),
  // Uploads are refused, and the health check reports the disk, once less than this is free on the photo volume (in
  // MB), so a full disk never takes the database down with it. Unset: 2 GB, or 5% of the disk when that is more. Set,
  // exactly this many MB (no percentage); 0 turns the floor off. See freeSpaceFloor in src/lib/health/status.ts.
  MIN_FREE_DISK_MB: z.string().optional().transform((v) => (v ? Number(v) : undefined)).pipe(z.number().int().nonnegative().optional()),
  RUN_WORKER: boolish.transform((v) => v ?? true),
  // External services are reached only through these base URLs so tests can point them at a mock server.
  YOUTUBE_OEMBED_URL: urlWithDefault("https://www.youtube.com/oembed"),
  YOUTUBE_THUMBNAIL_URL: urlWithDefault("https://i.ytimg.com/vi"),
  YOUTUBE_DATA_API_URL: urlWithDefault("https://www.googleapis.com/youtube/v3"),
  YOUTUBE_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  // AI annotation: off until both the operator flag and an admin's opt-in on the disclosure screen are set.
  ANTHROPIC_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  ANTHROPIC_BASE_URL: optionalUrl,
  ANNOTATION_ENABLED: boolish.transform((v) => v ?? false),
  ANNOTATION_MODEL: z.enum(["claude-sonnet-5-5", "claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]).default("claude-sonnet-5-5"),
  ANNOTATION_QUIET_MINUTES: z.coerce.number().int().positive().default(30),
  ANNOTATION_RAW_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  // Local ML sidecar (faces, image and text embeddings). Optional; when set, ML_TOKEN is required so the app fails closed.
  ML_URL: optionalUrl,
  ML_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)),
  // Documented pass-through for the sidecar (compose hands it to the ml service); the app itself does not read it.
  ML_IDLE_UNLOAD_SECONDS: z.coerce.number().int().positive().default(300),
  // Face detection stays off until this flag and an admin's opt-in on the disclosure screen are both set.
  FACE_INDEXING_ENABLED: boolish.transform((v) => v ?? false),
  FACE_UNNAMED_RETENTION_DAYS: z.coerce.number().int().positive().default(180),
  // Google Takeout import: archives are read from this server-side folder (a compose volume); hidden when unset.
  IMPORT_INBOX_DIR: z.string().optional().transform((v) => (v ? v : undefined)),
  // Google Photos Picker: hidden until both OAuth values are set; refresh tokens are encrypted under TOKEN_ENCRYPTION_KEY.
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional().transform((v) => (v ? v : undefined)),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional().transform((v) => (v ? v : undefined)),
  TOKEN_ENCRYPTION_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  // The secret forgotten names are hashed under (32 random bytes, base64). Back it up with the environment, not the database.
  FORGET_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  // The secret cast links and unsubscribe links are signed with (src/lib/security/link-key.ts), and the one it replaced
  // while rotating. At least 32 characters: `openssl rand -base64 32`. Unset, the album uses a key kept in the database.
  LINK_SIGNING_KEY: z.string().optional().transform((v) => (v ? v : undefined)).refine((v) => !v || v.length >= 32, { message: "LINK_SIGNING_KEY must be at least 32 characters (openssl rand -base64 32)" }),
  LINK_SIGNING_KEY_PREVIOUS: z.string().optional().transform((v) => (v ? v : undefined)),
  GOOGLE_ACCOUNTS_URL: urlWithDefault("https://accounts.google.com"),
  GOOGLE_OAUTH_BASE_URL: urlWithDefault("https://oauth2.googleapis.com"),
  GOOGLE_PHOTOS_API_URL: urlWithDefault("https://photospicker.googleapis.com/v1"),
  // Automatic pet matching through the sidecar's animal detector (needs ML_URL); on by default when the sidecar is set.
  PET_MATCHING_ENABLED: boolish.transform((v) => v ?? true),
  // Address lookup for "Set a place": a Nominatim-compatible search endpoint, called server-side only when a member searches. Blank means the public OpenStreetMap server; set GEOCODER_ENABLED=false to turn lookup off.
  GEOCODER_URL: urlWithDefault("https://nominatim.openstreetmap.org/search"),
  GEOCODER_ENABLED: boolish.transform((v) => v ?? true),
  // Visitor statistics: counted on this server, never sent anywhere, and shown only on the Admin page.
  VISITOR_STATS_ENABLED: boolish.transform((v) => v ?? true),
  VISITOR_STATS_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  // Send the page Content-Security-Policy as report-only (browser console warnings instead of blocking) while trying a new tile or style host.
  CSP_REPORT_ONLY: boolish.transform((v) => v ?? false),
})
  .refine((e) => e.STORAGE_DRIVER !== "tiered" || Boolean(e.ORIGINALS_S3_BUCKET), { message: "ORIGINALS_S3_BUCKET is required when STORAGE_DRIVER=tiered", path: ["ORIGINALS_S3_BUCKET"] })
  .refine((e) => e.STORAGE_DRIVER !== "tiered" || /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\/$/.test(e.ORIGINALS_S3_PREFIX), { message: "ORIGINALS_S3_PREFIX is required when STORAGE_DRIVER=tiered (e.g. live/ or staging/)", path: ["ORIGINALS_S3_PREFIX"] })
  .refine((e) => !e.ML_URL || Boolean(e.ML_TOKEN), { message: "ML_TOKEN is required when ML_URL is set", path: ["ML_TOKEN"] })
  .refine((e) => !e.GOOGLE_OAUTH_CLIENT_ID || Boolean(e.GOOGLE_OAUTH_CLIENT_SECRET), { message: "GOOGLE_OAUTH_CLIENT_SECRET is required with GOOGLE_OAUTH_CLIENT_ID", path: ["GOOGLE_OAUTH_CLIENT_SECRET"] })
  .refine((e) => !e.GOOGLE_OAUTH_CLIENT_ID || (Boolean(e.TOKEN_ENCRYPTION_KEY) && Buffer.from(e.TOKEN_ENCRYPTION_KEY ?? "", "base64").length === 32), { message: "TOKEN_ENCRYPTION_KEY (32 bytes, base64) is required when Google OAuth is configured", path: ["TOKEN_ENCRYPTION_KEY"] });

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Validated process.env. Throws with a readable message on first use if misconfigured. */
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}
