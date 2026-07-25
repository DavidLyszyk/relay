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

## Protocol

Two layers. The relay only reads the outer one.

Client → relay, first message: `{"role":"host"|"guest","name":"Ola"}`
Relay → client: `{"ctl":"welcome","id":"c1","isHost":true}`

| Control | Direction | Meaning |
| --- | --- | --- |
| `joined` / `left` | relay → host | a guest arrived or went away (`id`, `name`) |
| `nohost` | relay → guest | nobody is hosting |
| `hostgone` | relay → guest | the host disappeared |
| `ping` / `pong` | both | heartbeat |

Data: `{"to":"host"|"all"|"<id>","data":"<opaque>"}` is forwarded as
`{"from":"<id>","data":"<opaque>"}`. A guest may only address the host; only the host may
address `all` or a specific id.

Inside `data` (the game layer, opaque here): `start` carries the seed, scenario, seats and the
moves so far; `cmd` is a move the host accepted; `intent` is a move a guest would like to
make; `reject` explains a refusal.
