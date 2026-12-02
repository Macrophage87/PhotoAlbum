import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import sharp from "sharp";
import type { StorageProvider } from "@/lib/storage";

export function isHeic(mimeType: string, fileName: string): boolean {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return mimeType === "image/heic" || mimeType === "image/heif" || ext === "heic" || ext === "heif";
}

/**
 * The largest HEIC picture decoded without sharp: an iPhone's "HEIF Max" is 48 MP, so twice that leaves room for any
 * phone, while a crafted file claiming 30,000 x 30,000 is refused before its pixels (3.6 GB of them) are made.
 */
export const HEIC_MAX_PIXELS = 100_000_000;
/** One decode can take a minute on a small server; one that runs past this is stopped. */
export const HEIC_DECODE_TIMEOUT_MS = 3 * 60_000;

/**
 * The fallback decoder (libheif compiled to WebAssembly) is synchronous CPU work for seconds per photo. It runs in a
 * thread of its own so the website keeps answering meanwhile, with a heap cap, and one at a time per process so a
 * batch of iPhone photos never holds several 48 MP pictures at once. The thread hands back the raw pixels (moved,
 * not copied) and sharp, which works off the main thread too, makes the JPEG.
 *
 * Written as source rather than a file of its own so the bundler has nothing to resolve: the thread loads
 * heic-convert's decoder from node_modules, which the image ships whole.
 */
const DECODER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
(async () => {
  const fromConvert = createRequire(require.resolve("heic-convert"));
  const decodeAll = fromConvert("heic-decode").all;
  const images = await decodeAll({ buffer: new Uint8Array(workerData.input) });
  try {
    const first = images[0];
    if (first.width * first.height > workerData.maxPixels) {
      parentPort.postMessage({ error: "too-large", width: first.width, height: first.height });
      return;
    }
    const { width, height, data } = await first.decode();
    parentPort.postMessage({ width, height, data }, [data.buffer]);
  } finally {
    images.dispose();
  }
})().catch((err) => parentPort.postMessage({ error: String(err && err.message ? err.message : err) }));
`;

export class HeicTooLargeError extends Error {
  constructor(public width: number, public height: number) {
    super(`This picture is ${width} x ${height} pixels, more than the album can open (${HEIC_MAX_PIXELS / 1_000_000} million).`);
  }
}

type Decoded = { width: number; height: number; data: Uint8ClampedArray };
type DecodeFn = (input: Buffer) => Promise<Decoded>;

/** Heap the decoder thread may use, in MB (HEIC_WORKER_MEMORY_MB, default 768). WebAssembly memory is apart from it. */
function heapCapMb(): number {
  const v = Number(process.env.HEIC_WORKER_MEMORY_MB);
  return Number.isFinite(v) && v >= 128 ? Math.floor(v) : 768;
}

function decodeInThread(input: Buffer): Promise<Decoded> {
  return new Promise<Decoded>((resolve, reject) => {
    // Its own copy of the bytes, moved to the thread rather than shared.
    const bytes = new Uint8Array(input).buffer;
    const worker = new Worker(DECODER_SOURCE, {
      eval: true,
      workerData: { input: bytes, maxPixels: HEIC_MAX_PIXELS },
      transferList: [bytes],
      resourceLimits: { maxOldGenerationSizeMb: heapCapMb() },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("Decoding the HEIC picture took too long"))), HEIC_DECODE_TIMEOUT_MS);
    worker.once("message", (m: { error?: string; width: number; height: number; data?: Uint8ClampedArray }) =>
      finish(() => {
        if (m.error === "too-large") reject(new HeicTooLargeError(m.width, m.height));
        else if (m.error || !m.data) reject(new Error(`Could not decode the HEIC picture: ${m.error ?? "no pixels"}`));
        else resolve({ width: m.width, height: m.height, data: m.data });
      }),
    );
    // Out of its heap (ERR_WORKER_OUT_OF_MEMORY) or any other failure: the thread dies, the website does not.
    worker.once("error", (err) => finish(() => reject(err)));
    worker.once("exit", (code) => finish(() => reject(new Error(`The HEIC decoder stopped (code ${code})`))));
  });
}

/** One decode at a time in this process; the rest wait their turn. */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

let decoder: DecodeFn = decodeInThread;
/** Tests replace the thread with a stand-in. */
export function setHeicDecoderForTests(fn: DecodeFn | null): void {
  decoder = fn ?? decodeInThread;
}

/**
 * Returns a sharp-readable buffer for a HEIC file. Tries sharp's libheif first (a build with an HEVC decoder does it
 * in its own threads, fast); prebuilt binaries usually lack one, and then the WebAssembly decoder runs in a thread.
 */
export async function heicToJpegBuffer(filePath: string): Promise<Buffer> {
  try {
    return await sharp(filePath).rotate().jpeg({ quality: 92 }).toBuffer();
  } catch {
    const input = await readFile(filePath);
    const { width, height, data } = await oneAtATime(() => decoder(input));
    return sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 }, limitInputPixels: HEIC_MAX_PIXELS })
      .jpeg({ quality: 92 })
      .toBuffer();
  }
}

/** A HEIC original cannot be read by sharp, so a re-render uses the JPEG made at upload, or makes one again. */
export async function heicSource(store: StorageProvider, storageKey: string, localPath: string): Promise<string | Buffer> {
  const converted = store.localPath?.(`${storageKey}/original-converted.jpg`);
  if (converted && existsSync(converted)) return converted;
  return heicToJpegBuffer(localPath);
}
