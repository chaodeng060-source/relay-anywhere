// Keep a CDP connection per emulated target. A browser-wide device setting
// would affect new tabs too, and several tabs can have the same URL.
import { AdapterError } from "./agent-desktop.js";

type Metrics = { width: number; height: number; deviceScaleFactor: number; mobile: boolean };
type Viewport = Metrics & { userAgent?: string };
type Options = Partial<Viewport> & { preset?: "iphone-390" };
type Check = () => Promise<void>;
type Tab = { active: boolean; type: string; targetId: string };
type Run = (args: string[]) => Promise<unknown>;
type VisualViewport = { pageX: number; pageY: number; clientWidth: number; clientHeight: number; scale: number };
type PageResult = { data?: string; cssVisualViewport?: VisualViewport };

const phone: Metrics = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };

function resolveViewport(options: Options): Viewport {
  const { preset, width, height, deviceScaleFactor, mobile, userAgent } = options;
  if (preset && [width, height, deviceScaleFactor, mobile].every((value) => value === undefined)) {
    return { ...phone, userAgent };
  }
  if (preset || width === undefined || height === undefined) {
    throw new AdapterError("BAD_VIEWPORT", "Choose the iphone-390 preset or supply both width and height.");
  }
  // Include rounding for fractional DPRs before asking Chromium to allocate a surface.
  const ratio = deviceScaleFactor ?? 1;
  if (Math.ceil(width * ratio) * Math.ceil(height * ratio) > 12_000_000) {
    throw new AdapterError("BAD_VIEWPORT", "Use a smaller viewport or DPR (12 million physical pixels maximum).");
  }
  return { width, height, mobile: mobile ?? true, deviceScaleFactor: ratio, userAgent };
}

function unavailable() {
  return new AdapterError("VIEWPORT_UNAVAILABLE", "Cannot verify this browser tab. Check browser_status and retry on the intended page.");
}

// Only one command is outstanding. Never expose DevTools addresses, protocol
// responses or page text in an error. No browser-wide commands or user URLs.
class Page {
  private seq = 0;

  private constructor(
    private readonly socket: WebSocket,
    private readonly timeout: number,
  ) {}

  static async open(run: Run, target: string, timeout: number) {
    const info = (await run(["get", "cdp-url"])) as { cdpUrl?: string };
    const local = /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/devtools\/browser\/[a-f0-9-]+$/i.exec(info?.cdpUrl ?? "");
    if (!local || Number(local[1]) > 65535) throw unavailable();
    const ws = new WebSocket("ws://127.0.0.1:" + local[1] + "/devtools/page/" + target);
    const page = new Page(ws, timeout);
    await page.wait("open");
    return page;
  }

  get connected(): boolean {
    return this.socket.readyState === WebSocket.OPEN;
  }

  close(): void {
    this.socket.close();
  }

  private wait(kind: "open" | "response"): Promise<PageResult> {
    return new Promise((resolve, reject) => {
      const ws = this.socket;
      const done = () => {
        clearTimeout(timer);
        ws.onopen = ws.onerror = ws.onclose = ws.onmessage = null;
      };
      const failed = () => {
        done();
        reject(unavailable());
      };
      const timer = setTimeout(() => {
        failed();
        ws.close();
      }, this.timeout);
      ws.onclose = ws.onerror = failed;
      if (kind === "open") {
        ws.onopen = () => {
          done();
          resolve({});
        };
        return;
      }
      ws.onmessage = (event) => {
        try {
          const reply = JSON.parse(event.data);
          if (reply.id !== this.seq) return;
          if (reply.error || !reply.result) return failed();
          done();
          resolve(reply.result);
        } catch {
          failed();
        }
      };
    });
  }

  private call(method: string, params: object = {}) {
    if (!this.connected) throw unavailable();
    this.socket.send(JSON.stringify({ id: ++this.seq, method, params }));
    return this.wait("response");
  }

  async apply(viewport: Viewport | undefined, check: Check): Promise<void> {
    await check();
    await this.call("Emulation.setUserAgentOverride", { userAgent: viewport?.userAgent ?? "" });
    await check();
    await this.call(
      "Emulation.setTouchEmulationEnabled",
      viewport?.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
    );
    await check();
    if (viewport) {
      const { width, height, deviceScaleFactor, mobile } = viewport;
      await this.call("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor,
        mobile,
        screenWidth: width,
        screenHeight: height,
      });
    } else {
      await this.call("Emulation.clearDeviceMetricsOverride");
    }
  }

  private async visibleClip(scale: number) {
    const { cssVisualViewport: view } = await this.call("Page.getLayoutMetrics");
    if (!view) throw unavailable();
    const { pageX: x, pageY: y, clientWidth: width, clientHeight: height } = view;
    const clip = { x, y, width, height, scale: scale * view.scale };
    if (!Object.values(clip).every(Number.isFinite) || width <= 0 || height <= 0 || clip.scale <= 0) {
      throw unavailable();
    }
    return clip;
  }

  async capture({ width, height, deviceScaleFactor, mobile }: Metrics, maxEdge?: number) {
    const nativeEdge = Math.max(width, height) * deviceScaleFactor;
    // At DPR 1 the existing path avoids a visible shrink during a scaled capture.
    const downsample = mobile && deviceScaleFactor > 1 && maxEdge !== undefined && maxEdge < nativeEdge;
    const scale = downsample ? maxEdge / nativeEdge : 1;
    // CDP clips use page coordinates. Account for scrolling and page zoom
    // without changing the emulated metrics, touch settings or selected tab.
    const clip = scale < 1 ? await this.visibleClip(scale) : undefined;
    const { data } = await this.call("Page.captureScreenshot", {
      format: "png", fromSurface: true, captureBeyondViewport: false, clip,
    });
    if (typeof data !== "string") throw unavailable();
    if (clip) {
      const after = await this.visibleClip(scale);
      if (clip.x !== after.x || clip.y !== after.y || clip.width !== after.width ||
          clip.height !== after.height || clip.scale !== after.scale) {
        throw new AdapterError("SOURCE_CHANGED", "The visible region moved during capture.");
      }
    }
    const png = Buffer.from(data, "base64");
    if (
      png.length < 24 ||
      png.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
      png.toString("ascii", 12, 16) !== "IHDR" ||
      Math.abs(png.readUInt32BE(16) - width * deviceScaleFactor * scale) >= 1 ||
      Math.abs(png.readUInt32BE(20) - height * deviceScaleFactor * scale) >= 1
    ) {
      throw unavailable();
    }
    return png;
  }
}

export class BrowserViewport {
  private readonly pages = new Map<string, { page: Page; viewport: Viewport }>();
  private readonly run: Run;
  private busy = false;

  constructor(
    run: Run,
    private readonly sessionName: string,
    private readonly timeout: number,
  ) {
    // CLI diagnostics during target discovery may include a DevTools URL.
    this.run = async (args) => {
      try {
        return await run(args);
      } catch {
        throw unavailable();
      }
    };
  }

  private async exclusive<T>(fn: () => Promise<T>) {
    if (this.busy) throw new AdapterError("VIEWPORT_BUSY", "Wait for the current viewport operation to finish.");
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }

  private async current(): Promise<string | undefined> {
    // Asking for tab list with no active daemon could launch Chromium.
    const list = (await this.run(["session", "list"])) as { sessions?: string[] };
    if (!Array.isArray(list?.sessions)) throw unavailable();
    const running = list.sessions.includes(this.sessionName);
    if (!running && [...this.pages.values()].some((entry) => entry.page.connected)) throw unavailable();
    const tabs = running ? ((await this.run(["tab", "list"])) as { tabs?: Tab[] })?.tabs : [];
    if (!Array.isArray(tabs)) throw unavailable();
    const active = tabs.filter((tab) => tab.active);
    if (running && (active.length !== 1 || active[0].type !== "page" || !/^[A-F0-9]{32}$/i.test(active[0].targetId))) {
      throw unavailable();
    }
    for (const [id, entry] of this.pages) {
      if (!entry.page.connected && !tabs.some((t) => t.targetId === id)) {
        entry.page.close();
        this.pages.delete(id);
      }
    }
    return active[0]?.targetId;
  }

  private change(viewport: Viewport | undefined, check: Check) {
    return this.exclusive(async () => {
      const id = viewport || this.pages.size ? await this.current() : undefined;
      if (!viewport && (!id || !this.pages.has(id))) return { emulated: false, changed: false };
      if (!id) throw new AdapterError("NO_BROWSER_TAB", "Open a page with browser_open first.");
      const prior = this.pages.get(id);
      // Reattach only for an explicit, controlled request. A failed screenshot
      // must never reconnect, change state, or fall through to the desktop.
      const page = prior?.page.connected ? prior.page : await Page.open(this.run, id, this.timeout);
      try {
        if ((await this.current()) !== id) throw unavailable();
      } catch (error) {
        if (page !== prior?.page) page.close();
        throw error;
      }
      // Discovery and each DevTools response can span a human takeover.
      // Never issue a compensating write after a failed ownership check.
      let authorized = false;
      const guard = async () => {
        authorized = false;
        await check();
        authorized = true;
      };
      try {
        await page.apply(viewport, guard);
      } catch (error) {
        // Preserve the previous settings when updating a tab fails partway.
        if (authorized && page === prior?.page) {
          try {
            await page.apply(prior.viewport, guard);
          } catch {
            page.close();
          }
        } else {
          page.close();
        }
        throw error;
      }
      if (viewport) {
        this.pages.set(id, { page, viewport });
        const { width, height, deviceScaleFactor, mobile } = viewport;
        return { emulated: true, width, height, deviceScaleFactor, mobile };
      }
      page.close();
      this.pages.delete(id);
      return { emulated: false, changed: true };
    });
  }

  set(options: Options, check: Check) {
    return this.change(resolveViewport(options), check);
  }

  reset(check: Check) {
    return this.change(undefined, check);
  }

  private async source(expected?: object | null) {
    const id = this.pages.size ? await this.current() : undefined;
    const entry = id ? this.pages.get(id) : undefined;
    if (expected !== undefined && (entry ?? null) !== expected) {
      throw new AdapterError("SOURCE_CHANGED", "The emulated viewport changed during capture.");
    }
    if (entry && !entry.page.connected) throw unavailable();
    return entry;
  }

  async verifySource(expected: object | null) {
    await this.exclusive(() => this.source(expected));
  }

  async screenshot(windowId?: string, expected?: object | null, maxEdge?: number) {
    if (!this.busy && !this.pages.size && !expected) return;
    return this.exclusive(async () => {
      const entry = await this.source(expected);
      if (!entry) return;
      if (windowId !== undefined) {
        throw new AdapterError("VIEWPORT_ONLY", "Omit window_id to capture the emulated page, or reset emulation first.");
      }
      return { source: entry, png: await entry.page.capture(entry.viewport, maxEdge) };
    });
  }
}
