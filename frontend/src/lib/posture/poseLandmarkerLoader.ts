import { PoseLandmarker } from "@mediapipe/tasks-vision";

// MediaPipe does not export its WasmFileset type, so derive it.
type WasmFileset = Parameters<typeof PoseLandmarker.createFromOptions>[0];

// Served from our own origin first (see scripts/copy-mediapipe-assets.mjs and
// public/models); the CDNs are fallbacks.
const WASM_SOURCES = [
  "/mediapipe/wasm",
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm",
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
];
const WASM_FILE = "vision_wasm_internal";
const POSE_MODEL_SOURCES = [
  "/models/pose_landmarker_lite.task",
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
];
const POSE_DELEGATES = ["GPU", "CPU"] as const;

// Uncompressed sizes of the files above. Used for the progress bar because
// Content-Length is missing or compressed when the server gzips the response.
const EXPECTED_WASM_BYTES = 14_665_716;
const EXPECTED_MODEL_BYTES = 5_777_746;

// A slow download is fine; give up only when no data arrives for this long.
const DOWNLOAD_STALL_TIMEOUT_MS = 20_000;
// Building the model from bytes that are already downloaded should be quick.
const INIT_TIMEOUT_MS = 20_000;

/** Reports overall download progress as a fraction from 0 to 1. */
export type ModelLoadProgress = (fraction: number) => void;

async function download(
  url: string,
  signal: AbortSignal,
  onBytes: (received: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const controller = new AbortController();
  const abortFromParent = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abortFromParent, { once: true });
  let stallTimer = 0;
  const armStallTimer = () => {
    window.clearTimeout(stallTimer);
    stallTimer = window.setTimeout(
      () => controller.abort(new Error(`download of ${url} stalled`)),
      DOWNLOAD_STALL_TIMEOUT_MS,
    );
  };

  try {
    armStallTimer();
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    onBytes(0);

    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      onBytes(bytes.byteLength);
      return bytes;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      armStallTimer();
      onBytes(received);
    }

    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    window.clearTimeout(stallTimer);
    signal.removeEventListener("abort", abortFromParent);
  }
}

/** Tries each source in order and returns the first successful result. */
async function firstAvailable<T>(
  sources: string[],
  signal: AbortSignal,
  load: (source: string) => Promise<T>,
): Promise<T> {
  let lastError: unknown = null;
  for (const source of sources) {
    signal.throwIfAborted();
    try {
      return await load(source);
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error("no source available");
}

function initialise(
  fileset: WasmFileset,
  modelBytes: Uint8Array,
  delegate: (typeof POSE_DELEGATES)[number],
): Promise<PoseLandmarker> {
  return new Promise((resolve, reject) => {
    let expired = false;
    const timer = window.setTimeout(() => {
      expired = true;
      reject(new Error("the posture model took too long to start"));
    }, INIT_TIMEOUT_MS);

    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: modelBytes, delegate },
      runningMode: "VIDEO",
      numPoses: 1,
    })
      .then((instance) => {
        if (expired) {
          instance.close();
          return;
        }
        window.clearTimeout(timer);
        resolve(instance);
      })
      .catch((error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      });
  });
}

/**
 * Downloads the MediaPipe WASM runtime and pose model with progress, then
 * builds a PoseLandmarker, preferring the GPU delegate. Rejects if `signal`
 * is aborted or nothing could be loaded.
 */
export async function createPoseLandmarker(
  signal: AbortSignal,
  onProgress: ModelLoadProgress,
): Promise<PoseLandmarker> {
  const received = { wasm: 0, model: 0 };
  const expected = { wasm: EXPECTED_WASM_BYTES, model: EXPECTED_MODEL_BYTES };
  const track = (file: keyof typeof received) => (bytes: number) => {
    received[file] = bytes;
    expected[file] = Math.max(expected[file], bytes);
    const fraction =
      (received.wasm + received.model) / (expected.wasm + expected.model);
    onProgress(Math.min(0.99, fraction));
  };

  // If one download fails everywhere, stop the other instead of letting it
  // keep using bandwidth.
  const downloads = new AbortController();
  const abortDownloads = () => downloads.abort(signal.reason);
  signal.addEventListener("abort", abortDownloads, { once: true });

  let wasm: { base: string; bytes: Uint8Array<ArrayBuffer> };
  let modelBytes: Uint8Array;
  try {
    [wasm, modelBytes] = await Promise.all([
      firstAvailable(WASM_SOURCES, downloads.signal, async (base) => ({
        base,
        bytes: await download(`${base}/${WASM_FILE}.wasm`, downloads.signal, track("wasm")),
      })),
      firstAvailable(POSE_MODEL_SOURCES, downloads.signal, (url) =>
        download(url, downloads.signal, track("model")),
      ),
    ]);
  } catch (error) {
    downloads.abort(error);
    signal.throwIfAborted();
    throw new Error(
      "Posture tracking could not be downloaded. Check your connection and press Start Camera to retry.",
    );
  } finally {
    signal.removeEventListener("abort", abortDownloads);
  }
  onProgress(1);

  const wasmUrl = URL.createObjectURL(new Blob([wasm.bytes], { type: "application/wasm" }));
  const fileset: WasmFileset = {
    wasmLoaderPath: `${wasm.base}/${WASM_FILE}.js`,
    wasmBinaryPath: wasmUrl,
  };
  try {
    for (const delegate of POSE_DELEGATES) {
      signal.throwIfAborted();
      try {
        return await initialise(fileset, modelBytes, delegate);
      } catch {
        if (signal.aborted) break;
      }
    }
  } finally {
    URL.revokeObjectURL(wasmUrl);
  }
  signal.throwIfAborted();
  throw new Error(
    "Posture tracking could not start on this device. Press Start Camera to retry.",
  );
}
