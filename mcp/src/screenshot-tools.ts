import { setTimeout as wait } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDeps, mapError, imageResult } from "./tools.js";
import { AdapterError } from "./adapters/agent-desktop.js";
import { BurstImages } from "./adapters/burst-images.js";
import { recordCapture, screenshotSource } from "./adapters/screenshot-source.js";

const sourceArgs = {
  window_id: z.string().trim().min(1).optional().describe("Window id from list_windows. Omit when emulating."),
  reason: z.string().trim().min(1).max(512).describe("Why element lists cannot show this target. Logged."),
};
const active = new WeakSet<ToolDeps["relay"]>();

export function registerScreenshots(
  server: McpServer,
  deps: ToolDeps,
  results: { mapError: typeof mapError; imageResult: typeof imageResult },
) {
  server.registerTool(
    "screenshot",
    {
      description:
        "LAST RESORT. Capture a PNG when element lists cannot show a canvas, custom control or image, or snapshot tools failed. An emulated tab returns only its viewport. Read-only.",
      inputSchema: {
        window_id: sourceArgs.window_id,
        reason: z.string().describe("Why element lists cannot show this target. Logged."),
      },
    },
    async ({ window_id, reason }) => {
      try {
        try {
          recordCapture(deps.stateDir, reason, window_id);
        } catch {
          // Preserve best-effort logging for existing single captures.
        }
        const { png, label } = await screenshotSource(deps, window_id).capture();
        return results.imageResult(png, label);
      } catch (error) {
        return results.mapError(deps, error);
      }
    },
  );

  server.registerTool(
    "screenshot_burst",
    {
      description:
        "Read-only visual fallback for short animations invisible to element lists. Returns ordered PNGs with relative request times. Same source as screenshot. Up to 5 seconds between first and last scheduled sample, 8 MiB total PNGs. If sampling falls behind, completed frames include a partial result summary with stop_reason.",
      inputSchema: {
        ...sourceArgs,
        count: z.number().int().min(2).max(12).default(6),
        interval_ms: z.number().int().min(150).max(1000).default(250),
        max_edge: z.number().int().min(240).max(4096).default(960).describe("Longest output edge in pixels. Never upscales."),
      },
    },
    async ({ window_id, reason, count, interval_ms, max_edge }, { signal }) => {
      if ((count - 1) * interval_ms > 5000) {
        return results.mapError(deps, new AdapterError("BURST_DURATION", "Choose (count - 1) × interval_ms <= 5000."));
      }
      if (active.has(deps.relay)) {
        return results.mapError(deps, new AdapterError("BURST_BUSY", "A burst is already running."));
      }
      active.add(deps.relay);
      const images = new BurstImages();
      try {
        recordCapture(deps.stateDir, reason, window_id, { count, interval_ms, max_edge });
        const { capture, verify } = screenshotSource(deps, window_id, max_edge);
        const content: ReturnType<typeof imageResult>["content"] = [];
        const start = performance.now();
        let next = start;
        let captured = 0;
        for (; captured < count; captured++) {
          const delay = Math.ceil(next - performance.now());
          if (delay > 0) await wait(delay, undefined, { signal });
          signal.throwIfAborted();
          const now = performance.now();
          if (now - start > 5500) {
            if (!captured) throw new AdapterError("BURST_TIMEOUT", "No frame captured before the deadline.");
            break;
          }
          next = now + interval_ms;
          const { png, label } = await capture();
          signal.throwIfAborted();
          const frame = await images.encode(png, max_edge);
          signal.throwIfAborted();
          const note = `${label} · ${captured + 1}/${count} · request +${Math.round(now - start)} ms`;
          content.push(...results.imageResult(frame, note).content);
        }
        await verify();
        signal.throwIfAborted();
        if (captured < count) {
          const summary = { partial: true, stop_reason: "BURST_TIMEOUT", captured, requested: count };
          content.push({ type: "text", text: JSON.stringify(summary) });
          return { content, structuredContent: summary };
        }
        return { content };
      } catch (error) {
        return results.mapError(deps, error);
      } finally {
        active.delete(deps.relay);
        await images.dispose();
      }
    },
  );
}
