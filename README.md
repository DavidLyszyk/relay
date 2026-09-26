# Catan relay

A dumb WebSocket forwarder. It knows about connections, not about Catan — game payloads pass
through as opaque strings.

**Why it exists:** a host on a home router is not reachable from the internet. Here everyone,
host included, connects *outwards* to the relay, so there is no port forwarding, no dynamic
DNS, and nothing for players to configure.

**What it is not:** an authority. The rules only ever run in `Catan.Core` on the host's
machine. This process could be replaced by any other transport without touching the game.

## Deploying to Render (free)

You need a **Web Service** — Render's service type that gets a public URL and accepts
inbound connections. Runtime **Node**, instance type **Free**. (Not a Background Worker,
Static Site, or Private Service.)

Render deploys from a Git repo, so the relay has to live in one first:

1. **Put these files in a GitHub repo.** Easiest is a repo whose contents *are* this folder
   (`server.js`, `package.json`, `render.yaml`). On GitHub: New repository → then upload
   these files, or push them:
   ```bash
   cd relay
   git init && git add . && git commit -m "catan relay"
   git branch -M main
   git remote add origin https://github.com/<you>/catan-relay.git
   git push -u origin main
   ```
2. **On Render** (dashboard.render.com, sign in with GitHub):
   - Easiest: **New + → Blueprint**, pick the repo. `render.yaml` fills in every setting;
     click Apply.
   - Or manually: **New + → Web Service**, pick the repo, then set
     Runtime **Node**, Build Command `npm install`, Start Command `node server.js`,
     Instance Type **Free**. Create.
3. Render builds and gives a URL like `https://catan-relay-xxxx.onrender.com`. In the game,
   use it with **wss** and a trailing slash: `wss://catan-relay-xxxx.onrender.com/`.

Things worth knowing about Render's free tier:

- **It sleeps after 15 minutes idle** and cold-starts in ~30–60 s. It will *not* sleep during
  a game (this server and the app heartbeat every 25 s, which counts as activity). So it only
  naps between sessions. Before a session, open the URL in a browser once — when it shows
  `catan relay: idle`, it's awake — then click Host and let others join.
- **Idle sockets:** the 25 s heartbeat also keeps a long turn from dropping anyone.
- **One instance only.** Rooms live in this process's memory, so a second instance would be a
  second independent room. Relaying four players' JSON is nothing; one free instance is plenty.

## Deploying to Heroku (no longer free)

Heroku removed its free tier in 2022 (Eco dynos are ~$5/mo), but the steps still work:

```bash
cd relay
git init && git add . && git commit -m "catan relay"
heroku create my-catan-relay
git push heroku main
```

Then point the app at `wss://my-catan-relay.herokuapp.com/`. Same sleep/heartbeat behaviour
as Render.

## Running it locally

```bash
npm install
npm start          # ws://localhost:3000/
```

The C# side also ships an identical relay (`Catan.Net/RelayServer.cs`), so for a household on
one network you can skip this entirely and let one machine relay for the others.

## Versioning

`package.json` holds the version, and it is the only place to change it. **Bump it whenever you
change `server.js`** — that is what makes a deploy verifiable.

It comes back in two places:

```
$ curl https://your-relay.onrender.com/
catan relay v1.1.0
a game is running, 3 connection(s)
up 4812s (since 2026-09-25T21:05:06.670Z)
```

and in the `welcome` every client is greeted with, so each player's `Settings
etwork.log` records
which relay they actually played against:

```
21:05:15.783 [host] welcome id=c1 isHost=True relay=v1.1.0
```

This matters because the relay is deployed by hand and separately from the game. Before it existed,
"did that fix actually go out?" could only be answered by trusting that it had. The game's own
setup screen shows it too — press **Connect** and the status line quotes whatever the relay said.

**The uptime is the other half.** A free instance that stopped and restarted mid-game takes every
connection down with it at once, which from a player's seat is indistinguishable from the host
dropping. A small uptime here, checked after a game falls apart, is the evidence — and it is the
one question the players' own logs cannot answer.

A relay too old to report anything is not a problem and needs no upgrade to keep working: the
client records it as `pre-1.1.0` and carries on. Nothing about the protocol changed.

### History

| Version | Change |
| --- | --- |
| 1.1.0 | reports its version and uptime; two missed pongs before hanging up, not one; any message counts as proof of life, not only pongs |
| 1.0.0 | first version |

## Protocol

Two layers. The relay only reads the outer one.

The relay is **fully game-agnostic** — the only thing it understands is `role` (so it knows
who to route "to host" traffic to). Everything about the players — names, colours, moves —
travels inside the opaque `data` blob, which the relay never opens. That is deliberate: it
means **this server never has to be redeployed when the game changes.** A new game feature is
new `data` content; the relay keeps forwarding bytes exactly as before.

Client → relay, first message: `{"role":"host"|"guest"}`
Relay → client: `{"ctl":"welcome","id":"c1","isHost":true,"ver":"1.1.0"}`

| Control | Direction | Meaning |
| --- | --- | --- |
| `joined` / `left` | relay → host | a connection appeared or went away (`id` only) |
| `nohost` | relay → guest | nobody is hosting |
| `hostgone` | relay → guest | the host disappeared |
| `ping` / `pong` | both | heartbeat |
| `welcome` | relay → client | your id, whether you got the host slot, and this relay's `ver` (absent before 1.1.0) |

Data: `{"to":"host"|"all"|"<id>","data":"<opaque>"}` is forwarded as
`{"from":"<id>","data":"<opaque>"}`. A guest may only address the host; only the host may
address `all` or a specific id.

Inside `data` (the game layer, opaque here): a guest opens with `hello` (its name and preferred
colour); `start` carries the seed, scenario, seats and moves so far; `cmd` is a move the host
accepted; `intent` is a move a guest wants to make; `names` updates the seat names; `reject`
explains a refusal.
