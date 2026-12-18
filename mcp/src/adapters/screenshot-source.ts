import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDeps } from "../tools.js";
import { AdapterError } from "./agent-desktop.js";

export function recordCapture(dir: string, reason: string, windowId?: string, burst?: object) {
  mkdirSync(dir, { recursive: true });
  const event = { at: new Date().toISOString(), reason, windowId: windowId ?? null, burst };
  appendFileSync(join(dir, "screenshot-fallback.jsonl"), JSON.stringify(event) + "\n", "utf8");
}

// A lost emulated target must never turn a page capture into a desktop capture.
export function screenshotSource(deps: ToolDeps, windowId?: string, maxEdge?: number) {
  let expected: object | null | undefined;
  const capture = async () => {
    const page = await deps.browser.viewport.screenshot(windowId, expected, maxEdge);
    if (page) {
      expected = page.source;
      return { png: page.png, label: "emulated page viewport" };
    }
    if (expected) throw new AdapterError("SOURCE_CHANGED", "The emulated viewport closed during capture.");
    expected = null;
    if (windowId) {
      const dir = mkdtempSync(join(tmpdir(), "relay-mcp-shot-"));
      try {
        const file = join(dir, "window.png");
        await deps.desktop.screenshotWindow(windowId, file);
        return { png: readFileSync(file), label: "window " + windowId };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const png = deps.relay.connected ? await deps.relay.screenshot() : await deps.relay.screenshotReadOnly();
    return { png, label: "full screen" };
  };
  // A timed-out burst has no next capture to notice a lost target.
  const verify = async () => {
    if (expected !== undefined) await deps.browser.viewport.verifySource(expected);
  };
  return { capture, verify };
}
