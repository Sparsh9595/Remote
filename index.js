// Signaling server for self-hosted WebRTC remote desktop.
// This server NEVER sees screen/input data — it only brokers
// WebRTC offer/answer/ICE messages between host and viewer,
// and gates connections behind a daily rotating 6-digit code.

const express = require("express");
const http = require("http");
const { WebSocketServer } = require("ws");
const crypto = require("crypto");
const path = require("path");

const PORT = process.env.PORT || 8080;

// Set this to a long random string and keep it secret.
// Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
const SECRET = process.env.RD_SECRET || "CHANGE-ME-TO-A-LONG-RANDOM-SECRET";

const MAX_ATTEMPTS_PER_WINDOW = 5;
const LOCKOUT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

function todayCode(dateStr = new Date().toISOString().slice(0, 10)) {
  const h = crypto.createHmac("sha256", SECRET).update(dateStr).digest();
  // Take first 4 bytes -> number -> 6 digits
  const num = h.readUInt32BE(0) % 1000000;
  return num.toString().padStart(6, "0");
}

function validCodes() {
  // Accept today's and yesterday's code, to tolerate timezone edges
  // around midnight without needing clock sync between host and viewer.
  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
  return [todayCode(now.toISOString().slice(0, 10)), todayCode(yesterday.toISOString().slice(0, 10))];
}

const app = express();
app.use(express.static(path.join(__dirname, "..", "public")));

// For the host page to display today's code (host already trusts itself locally;
// in production you'd want this behind a local-only check or the host generating
// it client-side from a secret it holds, see note in host.html).
app.get("/api/today-code", (req, res) => {
  res.json({ code: todayCode() });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Very simple in-memory state: one host "room" at a time.
// Extend to a Map<roomId, ...> if you want to host multiple PCs.
let hostSocket = null;
const attemptLog = new Map(); // ip -> [{ts}]

function tooManyAttempts(ip) {
  const now = Date.now();
  const arr = (attemptLog.get(ip) || []).filter((t) => now - t < LOCKOUT_WINDOW_MS);
  attemptLog.set(ip, arr);
  return arr.length >= MAX_ATTEMPTS_PER_WINDOW;
}

function recordAttempt(ip) {
  const arr = attemptLog.get(ip) || [];
  arr.push(Date.now());
  attemptLog.set(ip, arr);
}

wss.on("connection", (ws, req) => {
  const ip = req.socket.remoteAddress;
  ws.role = null;

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === "register-host") {
      // In production: authenticate this socket as YOUR PC, e.g. with a
      // separate long-lived host token, not just "first one to connect".
      hostSocket = ws;
      ws.role = "host";
      console.log("Host registered.");
      return;
    }

    if (msg.type === "viewer-auth") {
      if (tooManyAttempts(ip)) {
        ws.send(JSON.stringify({ type: "auth-fail", reason: "locked-out" }));
        return;
      }
      if (validCodes().includes(String(msg.code))) {
        ws.role = "viewer";
        ws.send(JSON.stringify({ type: "auth-ok" }));
        if (hostSocket && hostSocket.readyState === ws.OPEN) {
          hostSocket.send(JSON.stringify({ type: "viewer-connected" }));
        }
      } else {
        recordAttempt(ip);
        ws.send(JSON.stringify({ type: "auth-fail", reason: "bad-code" }));
      }
      return;
    }

    // Relay WebRTC signaling (offer/answer/ice) between the two parties.
    if (["offer", "answer", "ice-candidate"].includes(msg.type)) {
      const target = ws.role === "host" ? findViewer() : hostSocket;
      if (target && target.readyState === ws.OPEN) {
        target.send(JSON.stringify(msg));
      }
    }
  });

  ws.on("close", () => {
    if (ws === hostSocket) hostSocket = null;
  });

  function findViewer() {
    let found = null;
    wss.clients.forEach((c) => {
      if (c.role === "viewer" && c.readyState === c.OPEN) found = c;
    });
    return found;
  }
});

server.listen(PORT, () => {
  console.log(`Signaling server on :${PORT}`);
  console.log(`Today's code: ${todayCode()}`);
});
