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

let host = null;              // the hosting connection, or null
const conns = new Map();      // id -> ws
let nextId = 1;

const server = http.createServer((req, res) => {
  // A plain GET is handy for checking the dyno is awake.
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(host ? 'catan relay: a game is running\n' : 'catan relay: idle\n');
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
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    // First message declares the role and completes the handshake.
    if (ws.id === null) {
      ws.id = 'c' + nextId++;
      ws.name = msg.name || '';
      const isHost = msg.role === 'host' && host === null;
      if (isHost) host = ws;
      conns.set(ws.id, ws);

      send(ws, { ctl: 'welcome', id: ws.id, isHost });

      if (isHost) {
        // Tell the new host about anyone already waiting.
        for (const [id, other] of conns) {
          if (other !== ws) send(ws, { ctl: 'joined', id, name: other.name });
        }
      } else if (host === null) {
        send(ws, { ctl: 'nohost' });
      } else {
        send(host, { ctl: 'joined', id: ws.id, name: ws.name });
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
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log(`catan relay listening on ${PORT}`));
