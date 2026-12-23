// Fullscreen and Android landscape orientation controller for the viewer:
// enters browser fullscreen on the viewer host and, when requested, locks
// screen orientation to landscape (requestFullscreen + orientation.lock),
// always unlocking on toggle off, fullscreen exit, or teardown.
import { tr } from '../shared/i18n.js';

interface LockableOrientation {
  lock?: (orientation: 'landscape' | 'portrait' | 'any') => Promise<void>;
  unlock?: () => void;
}

const FEEDBACK_MS = 4000;

export class ViewerFullscreen {
  private fullscreenActive = false;
  private landscapeLocked = false;
  private feedbackTimer = 0;
  private readonly lifecycle = new AbortController();

  constructor(
    private readonly host: HTMLElement,
    private readonly viewer: HTMLElement,
    private readonly fsButton: HTMLButtonElement,
    private readonly landButton: HTMLButtonElement,
    private readonly feedbackEl: HTMLElement,
    private readonly onResetView: () => void,
  ) {
    this.bind();
    this.sync();
  }

  get isFullscreen(): boolean {
    return this.fullscreenActive;
  }

  get isLandscapeLocked(): boolean {
    return this.landscapeLocked;
  }

  /** Re-render button labels and visibility (e.g. after a locale switch). */
  sync(): void {
    this.viewer.dataset.fullscreen = String(this.fullscreenActive);
    this.viewer.dataset.landscapeLock = String(this.landscapeLocked);

    const fsLabel = tr(this.fullscreenActive ? '退出全屏' : '全屏');
    this.fsButton.setAttribute('aria-pressed', String(this.fullscreenActive));
    this.fsButton.setAttribute('aria-label', fsLabel);
    this.fsButton.setAttribute('data-tip', fsLabel);

    const landLabel = tr(this.landscapeLocked ? '退出横屏' : '横屏');
    this.landButton.hidden = !this.fullscreenActive;
    this.landButton.setAttribute('aria-pressed', String(this.landscapeLocked));
    this.landButton.setAttribute('aria-label', landLabel);
    this.landButton.setAttribute('data-tip', landLabel);

    const textEl = this.feedbackEl.querySelector('.banner__text');
    if (textEl) textEl.textContent = tr('当前浏览器不支持自动横屏，请直接横握手机');
  }

  async toggleFullscreen(): Promise<void> {
    if (this.fullscreenActive || document.fullscreenElement === this.host) {
      await this.exitFullscreen();
      return;
    }
    await this.enterFullscreen();
  }

  async enterFullscreen(): Promise<boolean> {
    this.hideFeedback();
    if (typeof this.host.requestFullscreen !== 'function') {
      this.fsButton.setAttribute('aria-label', tr('浏览器当前无法进入全屏'));
      return false;
    }
    try {
      await this.host.requestFullscreen();
      this.fullscreenActive = document.fullscreenElement === this.host;
      this.sync();
      return this.fullscreenActive;
    } catch {
      this.fsButton.setAttribute('aria-label', tr('浏览器当前无法进入全屏'));
      return false;
    }
  }

  async exitFullscreen(): Promise<void> {
    this.hideFeedback();
    this.unlockOrientation();
    const hadState = this.fullscreenActive || this.landscapeLocked;
    this.fullscreenActive = false;
    this.landscapeLocked = false;
    if (document.fullscreenElement === this.host && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        /* ignore exit rejection */
      }
    }
    if (hadState) this.onResetView();
    this.sync();
  }

  async toggleLandscape(): Promise<void> {
    this.hideFeedback();
    if (this.landscapeLocked) {
      this.landscapeLocked = false;
      this.unlockOrientation();
      this.sync();
      return;
    }
    if (document.fullscreenElement !== this.host && typeof this.host.requestFullscreen === 'function') {
      try {
        await this.host.requestFullscreen();
      } catch {
        // Standalone PWAs or some browsers allow orientation.lock without fullscreen.
      }
    }
    const orientation = this.orientationApi();
    if (typeof orientation?.lock !== 'function') {
      this.landscapeLocked = false;
      this.sync();
      this.showFeedback();
      return;
    }
    const enteredFullscreen = document.fullscreenElement === this.host;
    if (enteredFullscreen) this.fullscreenActive = true;
    try {
      await orientation.lock('landscape');
      if (this.lifecycle.signal.aborted || (enteredFullscreen && document.fullscreenElement !== this.host)) {
        this.unlockOrientation();
        this.landscapeLocked = false;
        this.sync();
        return;
      }
      this.landscapeLocked = true;
      this.onResetView();
      this.sync();
    } catch {
      this.landscapeLocked = false;
      this.sync();
      this.showFeedback();
    }
  }

  dispose(): void {
    this.lifecycle.abort();
    clearTimeout(this.feedbackTimer);
    this.unlockOrientation();
    this.landscapeLocked = false;
    this.fullscreenActive = false;
    if (document.fullscreenElement === this.host && typeof document.exitFullscreen === 'function') {
      void document.exitFullscreen().catch(() => {});
    }
  }

  private bind(): void {
    const { signal } = this.lifecycle;
    this.fsButton.addEventListener('click', () => void this.toggleFullscreen(), { signal });
    this.landButton.addEventListener('click', () => void this.toggleLandscape(), { signal });
    document.addEventListener(
      'fullscreenchange',
      () => {
        const active = document.fullscreenElement === this.host;
        if (this.fullscreenActive && !active) {
          this.unlockOrientation();
          this.landscapeLocked = false;
          this.hideFeedback();
          this.onResetView();
        }
        this.fullscreenActive = active;
        this.sync();
      },
      { signal },
    );
  }

  private orientationApi(): LockableOrientation | undefined {
    return (typeof screen !== 'undefined' ? screen.orientation : undefined) as
      | LockableOrientation
      | undefined;
  }

  private unlockOrientation(): void {
    try {
      this.orientationApi()?.unlock?.();
    } catch {
      /* ignore unlock errors */
    }
  }

  private showFeedback(): void {
    this.sync();
    this.feedbackEl.hidden = false;
    clearTimeout(this.feedbackTimer);
    this.feedbackTimer = window.setTimeout(() => this.hideFeedback(), FEEDBACK_MS);
  }

  private hideFeedback(): void {
    clearTimeout(this.feedbackTimer);
    this.feedbackEl.hidden = true;
  }
}
