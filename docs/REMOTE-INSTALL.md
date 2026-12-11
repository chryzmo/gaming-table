# Remote install

How to run Gaming Table on a server of your own, reachable by players anywhere,
with HTTPS and voice/video.

**Status:** for early adopters, ahead of the first release. Images are built
on your server from the source, from base images pinned by digest. The clean-host
install and restore drill are pending in the [release checklist](ROADMAP.md#release-validation-order).
TURN over TLS on port 443, for networks that allow only HTTPS, is not available.
Examples use `table.example.com` and
`203.0.113.10`; replace them with your own.

## What you need

- **A Linux server** (amd64 or arm64) with a public IPv4 address. Two vCPUs and
  2 GB of RAM is a reasonable starting point for one table of five. That
  figure is not measured yet; the M2 network test will record actual usage.
- **A domain name** with a DNS `A` record pointing at the server, for example
  `table.example.com` → `203.0.113.10`.
- **Docker Engine with the Compose plugin** (version 2.24 or later), plus `git`
  and `make`. See <https://docs.docker.com/engine/install/>.
- **These ports open** in the server's firewall and in your cloud provider's
  firewall or security group, and nothing else:

  | Port | Protocol | Used for |
  |---|---|---|
  | 80 | TCP | HTTPS certificate challenges; redirects to HTTPS |
  | 443 | TCP | The app, and voice/video signalling |
  | 7881 | TCP | Voice/video over TCP, when UDP is blocked |
  | 3478 | UDP | TURN relay, for players behind restrictive networks |
  | 50000-50100 | UDP | Voice/video |

  With `ufw`, for example:

  ```sh
  sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 7881/tcp
  sudo ufw allow 3478/udp && sudo ufw allow 50000:50100/udp
  ```

- **No other services** on the server using ports 80, 443, 7880, 7881, 8080,
  3478 or 50000-50100. The services use the host's network directly, as
  LiveKit recommends for media.

## Install

```sh
git clone https://github.com/chryzmo/gaming-table.git
cd gaming-table
make env      # creates .env and generates the voice/video credentials
```

Add these lines to `.env`, with your own domain and the server's public IPv4
address:

```sh
COMPOSE_FILE=compose.yaml:compose.remote.yaml
GT_DOMAIN=table.example.com
GT_LIVEKIT_NODE_IP=203.0.113.10
```

Start it:

```sh
make up
```

The first start builds the image and obtains a Let's Encrypt certificate, which
usually takes under a minute. That needs the DNS record in place and ports 80
and 443 reachable. Then create your game master account. It prompts for a
password, which must be at least 12 characters:

```sh
docker compose exec app /app/gaming-table dm create alice
```

Open `https://table.example.com` and sign in.

## Check that it works

- `curl -I https://table.example.com/api/health` answers `200`.
- On the campaign page, **Test camera and microphone** shows your camera.
- Start a session and invite someone **on another network**, for example a
  phone on mobile data. You should see and hear each other.

## Day-to-day operation

| Task | Command |
|---|---|
| Logs | `docker compose logs -f` (or `logs caddy`, `logs livekit`, `logs app`) |
| Stop (data is kept) | `make down` |
| Upgrade | Back up, then `git pull && make up` (see [Upgrade](#upgrade)) |
| Accounts | `docker compose exec app /app/gaming-table dm list` (also `create`, `disable`, `enable`, `reset-password`) |

## Back up and restore

Everything that matters is in the `gaming-table_app-data` volume: accounts,
campaigns, scenes, invitations and uploaded images. Back it up before every
upgrade, and regularly (for example weekly, or after preparing a session).
`.env` holds the voice/video credentials; keep a copy of it somewhere safe as
well. Certificates (`gaming-table_caddy-data`) need no backup: Caddy obtains
new ones.

**Back up.** Stop the stack so the database is not being written, copy the
volume to a dated archive, and start again. Players in a session are
disconnected for the minute this takes.

```sh
mkdir -p ~/gaming-table-backups
make down
docker run --rm -v gaming-table_app-data:/data:ro -v ~/gaming-table-backups:/backup \
  busybox:1.37 tar czf "/backup/gaming-table-$(date +%Y%m%d-%H%M).tgz" -C /data .
make up
```

Copy the archive off the server (for example with `scp`). A backup that only
exists on the server is lost with it. Archives contain password hashes and
every uploaded image: store them as privately as the server itself.

**Restore.** This replaces everything in the volume with the archive's
contents. Anything created since the backup is lost. Replace the file name
with your archive's.

```sh
make down
docker run --rm -v gaming-table_app-data:/data -v ~/gaming-table-backups:/backup busybox:1.37 \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/gaming-table-20261209-1830.tgz -C /data'
make up
```

Restore with the version of Gaming Table that made the backup, or a newer
one: a newer version upgrades the data when it starts. An older version
refuses to start on newer data rather than damage it.

*The restore drill (restoring onto a fresh server and checking everything
came back) is pending; it is part of the M7 release validation.*

## Upgrade

Upgrades keep your data. The application upgrades its database when it
starts; there is no downgrade, so back up first.

```sh
# 1. Back up (see above).
# 2. Fetch the new version:
git pull
# 3. Rebuild and restart:
make up
```

Then check `docker compose logs app` for errors and open the site. There are
no tagged releases yet: `git pull` follows the main branch. Note the current
commit before pulling (`git rev-parse HEAD`). If an upgrade goes wrong, go
back to it (`git checkout <that commit>`), restore the backup taken in step 1
and run `make up`.

Upgrades end live sessions: players reconnect by themselves and the DM
starts the session again. Prefer a time when nobody is playing.

## Troubleshooting

- **No certificate (browser warning, or `logs caddy` shows ACME errors).** Check
  that the DNS record points at this server and that ports 80 and 443 are open.
  Avoid restarting repeatedly: Let's Encrypt rate-limits failed attempts.
- **`make up` says to set `GT_LIVEKIT_NODE_IP`.** Add the server's *public* IPv4
  address to `.env`. Cloud servers often have only a private address on their
  network interface, so it can't be detected.
- **People join but can't see or hear each other.** Check the firewall for
  7881/TCP and 50000-50100/UDP, and that `GT_LIVEKIT_NODE_IP` is the public
  address. `docker compose logs livekit` shows connection failures.
- **One player can't connect but others can.** Their network may block UDP.
  WebRTC over TCP 7881 and TURN on UDP 3478 cover most networks; networks that
  allow only HTTPS need TURN over TLS, which is not configured. Whether it is
  needed for the first release is pending real-network testing (D29). In Chrome,
  `chrome://webrtc-internals` shows each connection's selected candidate pair:
  `relay` means TURN is in use.

## What is exposed, and why it is safe

- **Caddy** terminates HTTPS on 80/443. It adds HSTS and has its admin API
  turned off.
- **The app** (8080) and **LiveKit's signalling and API** (7880) listen on
  loopback only; Caddy proxies them. The app trusts `X-Forwarded-For` only from
  Caddy (`GT_TRUSTED_PROXIES=127.0.0.1`), so throttling sees real clients.
- **Voice/video** (7881/TCP, 50000-50100/UDP) and **TURN** (3478/UDP) are public,
  as they must be. Every media connection is authenticated per session: ICE
  credentials, DTLS encryption and short-lived TURN credentials. Only admitted
  participants get the one-minute tokens these come from. LiveKit's TURN
  server refuses to relay to private addresses.
- Browsers are never sent to third-party STUN servers; only this server
  answers (D35).
- Webhooks from LiveKit to the app stay on loopback.
