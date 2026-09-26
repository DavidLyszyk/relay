// Catan relay.
//
// It forwards bytes between players and understands nothing about the game: payloads are
// opaque strings. That is deliberate — it means changing the rules never means redeploying
// this, and it cannot leak anything the host did not choose to send.
//
// Why it exists at all: a host sitting behind a home router is not reachable from the
// internet. Here, *everyone* — host included — makes an outbound WebSocket connection, so
// there is no port forwarding and nothing for players to configure.
//
// One implicit room, because only one game runs at a time. First connection to ask to host
// gets it; anyone asking later is quietly made a guest instead.
//
//   npm install && npm start          (PORT defaults to 3000)

const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;

// The version comes from package.json so there is one place to bump it, and it is reported in two:
// the plain GET, and the welcome every client is greeted with. Without that there was no way to
// tell which build was actually answering - this is deployed separately from the game and by hand,
// so "did that fix reach the server?" was a question nobody could answer. A player's network log
// now records it alongside everything else about their connection.
const VERSION = require('./package.json').version;
const STARTED = Date.now();

let host = null;              // the hosting connection, or null
const conns = new Map();      // id -> ws
let nextId = 1;

const server = http.createServer((req, res) => {
  // A plain GET is what wakes a sleeping instance, and what a human checks in a browser. The
  // uptime is the useful part: a free instance that stopped and restarted mid-game takes every
  // connection down with it, and a small number here is the evidence for that - it is the one
  // question a player's own log cannot answer for itself.
  const up = Math.round((Date.now() - STARTED) / 1000);
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(
    `catan relay v${VERSION}\n` +
    `${host ? 'a game is running' : 'idle'}, ${conns.size} connection(s)\n` +
    `up ${up}s (since ${new Date(STARTED).toISOString()})\n`);
});

const wss = new WebSocketServer({ server });

function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

wss.on('connection', (ws) => {
  ws.id = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    // Anything arriving is proof of life, not just a pong. Liveness used to be judged purely on
    // protocol-level pongs, so a client that was plainly alive - a guest sends its position to the
    // host every few seconds while its player thinks - was still terminated here if its pongs did
    // not come back: a proxy that drops them, or a client stack that answers them late, and the
    // sweep hangs up on somebody in the middle of their turn. Real traffic is the better evidence,
    // and it costs one assignment.
    ws.isAlive = true;

    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    // First message declares only the role (host or guest); the relay knows nothing else.
    if (ws.id === null) {
      ws.id = 'c' + nextId++;
      const isHost = msg.role === 'host' && host === null;
      if (isHost) host = ws;
      conns.set(ws.id, ws);

      // ver travels with the welcome so every client records which relay it played against,
      // without anybody having to ask. An older relay simply omits it and an older client ignores
      // it - neither end has to know about the other's age.
      send(ws, { ctl: 'welcome', id: ws.id, isHost, ver: VERSION });

      // The host learns a connection appeared/left (id only); who that player is arrives later
      // as an opaque data message the relay never looks inside.
      if (isHost) {
        for (const [id, other] of conns) {
          if (other !== ws) send(ws, { ctl: 'joined', id });
        }
      } else if (host === null) {
        send(ws, { ctl: 'nohost' });
      } else {
        send(host, { ctl: 'joined', id: ws.id });
      }
      return;
    }

    if (msg.ctl === 'ping') { send(ws, { ctl: 'pong' }); return; }
    if (msg.ctl === 'pong') return;
    if (typeof msg.data !== 'string') return;

    const forward = { from: ws.id, data: msg.data };
    if (msg.to === 'all') {
      // Only the host addresses everyone; a guest only ever talks to the host.
      if (ws === host) {
        for (const [, other] of conns) if (other !== ws) send(other, forward);
      }
    } else if (msg.to === 'host') {
      send(host, forward);
    } else if (ws === host) {
      send(conns.get(msg.to), forward);
    }
  });

  ws.on('close', () => {
    if (ws.id === null) return;
    conns.delete(ws.id);
    if (ws === host) {
      host = null;
      for (const [, other] of conns) send(other, { ctl: 'hostgone' });
    } else if (host) {
      send(host, { ctl: 'left', id: ws.id });
    }
  });
});

// Hosting front-ends drop idle sockets (Heroku cuts them at 55s), and a player thinking about
// their turn is idle traffic. Ping well inside that, and drop anything that stops answering.
//
// Two missed pongs, not one. A single sweep is a 25-second deadline, and a client that merely
// stalls that long - a laptop briefly asleep, a phone hotspot changing cell - was hung up on here
// while it still believed it was connected: its own watchdog waits 70 seconds before giving up, so
// for the better part of a minute it went on playing into a socket this had already terminated.
// Two sweeps put the server's patience (~50s) just inside the client's, which is the right way
// round - whoever notices first should be the end that can do something about it.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.missed = (ws.missed || 0) + 1;
      if (ws.missed >= 2) { ws.terminate(); continue; }
    } else {
      ws.missed = 0;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`catan relay v${VERSION} listening on ${PORT}`));
