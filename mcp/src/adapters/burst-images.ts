import { Worker } from "node:worker_threads";
import { AdapterError } from "./agent-desktop.js";

export class BurstImages {
  private worker?: Worker;
  private bytes = 0;

  async encode(bytes: Uint8Array, limit: number) {
    const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (png.length < 24 || png.readBigUInt64BE(0) !== 0x89504e470d0a1a0an) {
      throw new AdapterError("INVALID_FRAME", "Expected a PNG screenshot.");
    }
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    if (!width || !height || width * height > 16_000_000) {
      throw new AdapterError("FRAME_TOO_LARGE", "Choose a smaller surface (maximum 16 million pixels).");
    }
    const frame = Math.max(width, height) > limit ? await this.resize(bytes, limit) : bytes;
    this.bytes += frame.byteLength;
    if (this.bytes > 8 * 1024 * 1024) {
      throw new AdapterError("BURST_TOO_LARGE", "Burst exceeds 8 MiB of PNG data. Reduce max_edge or count.");
    }
    return frame;
  }

  private resize(bytes: Uint8Array, limit: number) {
    const worker = (this.worker ??= new Worker(new URL("./burst-resize.js", import.meta.url)));
    return new Promise<Uint8Array>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        worker.off("message", done);
        worker.off("error", fail);
        worker.off("exit", fail);
      };
      const fail = () => {
        cleanup();
        reject(new AdapterError("RESIZE_FAILED", "Could not resize this frame."));
      };
      const done = (frame: Uint8Array) => {
        cleanup();
        resolve(frame);
      };
      const timer = setTimeout(fail, 4000);
      worker.once("message", done).once("error", fail).once("exit", fail);
      worker.postMessage({ bytes, limit });
    });
  }

  dispose() {
    return this.worker?.terminate();
  }
}
