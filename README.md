# Self-hosted remote desktop (daily-code WebRTC)

## What this is
- A signaling server you host, at your own fixed domain (e.g. `remote.yourdomain.com`).
- A **host page** (`/host.html`) your friend opens on his PC — shares his screen, shows today's 6-digit code.
- A **viewer page** (`/viewer.html`) you open — enter the code, get live video + send input.
- The code rotates daily, derived from a secret key + date (no database needed).

## Run it
```
npm install
RD_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))") npm start
```
Then:
- Your friend opens `http://your-server:8080/host.html` on his PC, clicks "Start sharing", shares the code shown.
- You open `http://your-server:8080/viewer.html`, enter the code, connect.

For real use, put this behind HTTPS (Caddy/nginx + Let's Encrypt is easiest) — WebRTC's `getDisplayMedia`
requires a secure context anyway, so plain HTTP will only work on `localhost`.

## Native helper — real control, not just viewing (now included)
Browsers sandbox pages from injecting OS-level mouse/keyboard input — a web page cannot move your friend's
real cursor or type on his real keyboard, by design, for security. `host.html` handles screen *viewing* and
carries input *events* over a WebRTC data channel; the `native-helper/` folder is the trusted local process
that actually performs the mouse/keyboard injection, listening only on `127.0.0.1` (never exposed to the
network).

**Your friend runs this on his PC, alongside the host.html tab:**
```
cd native-helper
npm install
npm start
```
`host.html` auto-connects to it on `ws://127.0.0.1:9009` and will show "Native control helper connected" in
its status line once it's up. If it's not running, host.html still works for *viewing* — it just drops
input events and says so in the status line, so your friend always knows whether you actually have control
or only visibility.

This is the same two-layer shape every real tool (RustDesk, AnyDesk, Chrome Remote Desktop) uses under the
hood — browser/sandbox for screen capture, native layer for input injection.

**Notes on the helper:**
- Built on `@nut-tree-fork/nut-js` (actively maintained fork; the original `robotjs` is effectively
  unmaintained and fails to build on current Node versions).
- Mouse coordinates arrive as 0–1 fractions of the video frame and are scaled to the actual screen
  resolution it detects at startup.
- Keyboard mapping covers common keys (arrows, enter, space, modifiers, letters/digits); extend `KEY_MAP`
  in `native-helper/index.js` for anything else you need (function keys, numpad, etc.).
- Runs as a plain Node process for now — wrap it in Electron or a background service/startup task if you
  want it to launch automatically with the PC rather than being started by hand each time.

## Security notes — please don't skip these
1. **Set `RD_SECRET` to your own long random value** and keep it off any public repo. Anyone with it can
   compute every day's code.
2. **Add a TURN server** (self-hosted `coturn` is free) for reliability — STUN alone fails on strict NATs.
3. **Put this behind HTTPS** in production — don't run this over plain HTTP on the public internet.
4. **The code gates the *session*, not identity** — once your friend gives you the code, anyone who also
   has it can connect until it expires. Treat it like a password: don't paste it somewhere public.
5. **The `register-host` step has zero auth in this scaffold** — right now, whoever connects to the
   WebSocket first and sends `register-host` becomes "the host." Before exposing this publicly, add a
   separate long-lived host token (e.g. an env var your friend's helper app must send) so a stranger can't
   register as the host and intercept viewer connections.
6. Consider a visible on-screen indicator on the host side whenever a viewer is connected (a persistent
   banner, not just a browser tab) so your friend always has a visual cue someone's watching.

## Multi-PC later
Right now the server supports one host at a time. If you want to extend this to several PCs, swap the
single `hostSocket` variable for a `Map<roomId, hostSocket>` and have each host register with a room ID
(e.g. a fixed string you pick) — the viewer would then also need to pick which PC it's connecting to.
