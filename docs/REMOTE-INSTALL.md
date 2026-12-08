# Remote install

How to run Gaming Table on a server of your own, reachable by players anywhere,
with HTTPS and voice/video.

**Status:** this is the test deployment for M2's real-network test and early
adopters. It is not production-hardened yet. M7 adds TURN over TLS on port 443
(for networks that block all UDP), backups, upgrades and monitoring. Examples
use `table.example.com` and `203.0.113.10`; replace them with your own.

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
| Update | `git pull && make up` |
| Accounts | `docker compose exec app /app/gaming-table dm list` (also `create`, `disable`, `enable`, `reset-password`) |

**Data** lives in Docker volumes: `gaming-table_app-data` holds accounts,
campaigns and uploaded images, and `gaming-table_caddy-data` holds certificates. Proper backups
arrive in M7. Until then, stop the stack and copy the app data:

```sh
make down
docker run --rm -v gaming-table_app-data:/data -v "$PWD":/backup busybox \
  tar czf /backup/app-data.tgz -C /data .
make up
```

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
  allow only HTTPS need TURN over TLS, which arrives in M7. In Chrome,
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
