// Copies the MediaPipe vision WASM runtime from node_modules into public/ so
// the posture tracker loads it from our own origin instead of a CDN.
// Runs automatically before `npm run dev` and `npm run build`.
import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const target = path.join(root, "public", "mediapipe", "wasm");
const files = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"];

async function isCurrent(from, to) {
  try {
    const [a, b] = await Promise.all([stat(from), stat(to)]);
    return a.size === b.size && a.mtimeMs <= b.mtimeMs;
  } catch {
    return false;
  }
}

await mkdir(target, { recursive: true });
for (const file of files) {
  const from = path.join(source, file);
  const to = path.join(target, file);
  if (await isCurrent(from, to)) continue;
  await copyFile(from, to);
  console.log(`Copied ${file} to public/mediapipe/wasm`);
}
