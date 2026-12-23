# Embedding the remote picture in your own page

There are two ways to put the desktop inside another page or a small
floating window. Prefer the first: it keeps working as the viewer grows.

## Option 1: embed the viewer

Issue a guest pass from the session details and use its link as the
frame address:

```html
<iframe src="/viewer.html#token=<token>&scope=control" title="Remote desktop"></iframe>
```

Keyboard, touch and text input all come with it. Use `scope=watch` with
a view-only pass. Issue passes for this rather than putting the session
token in a page. The page needs HTTPS (or a loopback address), like the
viewer itself.

## Option 2: draw the picture yourself

If you handle the stream on your own canvas, the keyboard is yours to
wire too. It is easy to miss: pointer input alone looks finished until
someone needs to type a password.
[`wire-keyboard.ts`](wire-keyboard.ts) does it with the viewer's own
modules:

```ts
const keyboard = wireKeyboard(canvas, () => (holdingControl ? stream : null));
```

Whether you use that file or write your own:

- **Forward `keydown` and `keyup` by key position** (`event.code` mapped
  through `HID_KEYS`), and only while you hold control.
- **Focus the canvas** when control is granted, when it is clicked, and
  when a local text panel closes. Otherwise keys go nowhere.
- **Keep local typing local.** Listen on the canvas, not on `document`,
  so keys typed into your page's own `input` or `textarea` never reach
  the remote.
- **Release held keys** when the canvas or window loses focus and before
  you give up control. With the example file, call `keyboard.release()`;
  call it when the stream closes as well.
- **Send IME/CJK text as text.** Let the user compose in a local
  `textarea`, then send the result with `keyboard.sendText(text)`.
- **Share one `InputMapper`** between keyboard and pointer if you
  forward both, so clicks carry the held modifiers.

Known caveat: while ⌘ is held, macOS browsers may not fire `keyup` for
the other keys, so a letter pressed in a ⌘ shortcut can stay held on the
remote until the next release. The example file does not handle this.
