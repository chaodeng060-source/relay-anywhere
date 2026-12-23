// Keyboard wiring for a page that draws the remote picture on its own
// canvas. Imports are relative to this folder; adjust them to your copy.
import { InputMapper } from '../../../src/core/input/input-mapper.js';
import { HID_KEYS } from '../../../src/core/protocol/hid-keys.js';
import { encodeInputBatch, textToEvents } from '../../../src/core/protocol/input-records.js';
import type { StreamHandle } from '../../../src/ports/host-transport.js';

/** `controlStream` returns the `claim` stream once its first frame has
 * arrived, and null whenever this page does not hold control. */
export function wireKeyboard(
  canvas: HTMLCanvasElement,
  controlStream: () => StreamHandle | null,
) {
  const mapper = new InputMapper();

  const flush = () => {
    const stream = controlStream();
    if (!stream) return mapper.reset();
    while (mapper.pendingCount) stream.sendInputBatch(encodeInputBatch(mapper.flush()));
  };

  const onKey = (event: KeyboardEvent) => {
    // `code` is the physical key position, which is what the engine expects.
    const key = HID_KEYS[event.code];
    if (!controlStream() || key === undefined || event.isComposing) return;
    event.preventDefault();
    if (event.type === 'keydown') mapper.keyDown(key);
    else mapper.keyUp(key);
    flush();
  };

  /** Let go of everything still held, so no key sticks on the remote. */
  const release = () => {
    if (!mapper.hasPressedState) return;
    mapper.releaseAll();
    flush();
  };

  // Listen on the canvas, never on document: keys typed into your page's
  // own inputs then stay local without any extra check.
  canvas.tabIndex = 0;
  canvas.addEventListener('pointerdown', () => canvas.focus());
  canvas.addEventListener('keydown', onKey);
  canvas.addEventListener('keyup', onKey);
  canvas.addEventListener('blur', release);
  window.addEventListener('blur', release);

  return {
    release,
    /** For IME/CJK input: send the finished text from a local textarea. */
    sendText(text: string) {
      mapper.enqueue(textToEvents(text));
      flush();
    },
  };
}
