// Decode off the bridge thread. Only one frame is in this worker at a time.
import { parentPort } from "node:worker_threads";
import { PNG } from "pngjs";

parentPort?.on("message", ({ bytes, limit }: { bytes: Uint8Array; limit: number }) => {
  const src = PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  const scale = limit / Math.max(src.width, src.height);
  const width = Math.max(1, Math.round(src.width * scale));
  const height = Math.max(1, Math.round(src.height * scale));
  const output = new PNG({ width, height });
  const pixels = new Uint32Array(src.data.buffer, src.data.byteOffset, src.width * src.height);
  const dest = new Uint32Array(output.data.buffer, output.data.byteOffset, width * height);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / scale) * src.width;
    for (let x = 0; x < width; x++) dest[y * width + x] = pixels[row + Math.floor(x / scale)];
  }
  parentPort!.postMessage(PNG.sync.write(output, { deflateLevel: 2 }));
});
