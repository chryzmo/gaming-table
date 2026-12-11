# M2 real-network test

Evidence for M2: a real five-person call across different networks, with
camera and microphone controls and recovery from interruptions
(`docs/ROADMAP.md`). Run it on a server set up with
[REMOTE-INSTALL.md](REMOTE-INSTALL.md). Plan about an hour for this short
check. Use the results to fix blockers before the separate four-hour M7
playtest in the [release checklist](ROADMAP.md#release-validation-order).

## Participants

Five people: the game master and four players. Cover as many of these as you
can, and record what you actually had:

- **Networks:** at least three different ones, for example two home
  connections, one phone on mobile data (hotspot or the phone itself) and,
  ideally, one restrictive network (office, university or public Wi-Fi).
- **Browsers:** Chrome or Edge, Firefox and Safari (a Mac or an iPad), at
  least one of each if possible. One tablet if possible.
- **Devices:** at least one person without a camera, or who joins with the
  camera off.

## Before the call

1. The game master creates a campaign and an invitation link, and shares the
   link.
2. Each player opens the link, enters a name and uses **Test camera and
   microphone**. Note any problems.
3. Optional, for load figures: on the server, run `docker stats` in a terminal
   during the call.

## Checklist

Tick each step. Note the time and what happened if something goes wrong.

1. **Admission.** All four players wait; the game master clicks **Start
   session**. Within about 10 seconds every screen shows five tiles, the game
   master first.
2. **Audio.** Everyone says their name in turn. Everyone hears everyone, and the
   speaker's tile gets a green outline.
3. **Video.** Every camera is visible to everyone. The player without a camera
   shows initials.
4. **Controls.** Each person mutes and unmutes, then turns the camera off and on.
   Others see the microphone-off badge and the camera change. The DM shows a
   map and then presents an image. One player switches back to conversation
   without changing anyone else's view. Check that audio continues.
5. **Brief interruption.** One player turns Wi-Fi off for about 10 seconds, then
   on. Their call recovers by itself within about 30 seconds, without
   reloading.
6. **Network switch.** One player switches network (for example, Wi-Fi to
   mobile data). They rejoin by themselves.
7. **Reloads.** A player reloads the page: back in the call. The game master
   reloads: the session continues and they rejoin.
8. **Removal.** The game master removes a player (Players panel). Their tile
   disappears for everyone, and their screen says they were removed.
9. **Duration.** Keep talking for at least 30 minutes. Note any drops, frozen
   video or audio problems, and when. The four-hour session is the release
   criterion, tested later.
10. **End.** The game master ends the session. Everyone returns to the waiting
    room and the call stops.

## Which connection each person used

In Chrome or Edge, open `chrome://webrtc-internals` in another tab during the
call. For each connection, the selected candidate pair shows the local
candidate type:
- `host` or `srflx`: direct UDP;
- `tcp` in the candidate: WebRTC over TCP 7881;
- `relay`: TURN.

Record it for each Chrome/Edge participant.

## TURN-only automated check

From a development machine with the repository set up (`make setup`; see
[DEVELOPMENT.md](DEVELOPMENT.md)),
this runs the browser call test against the server with media forced through
TURN. It proves TURN works, which can't be tested locally because the TURN
server refuses to relay to private addresses.

On the server, create the test accounts with a random password:

```sh
pw="$(openssl rand -hex 16)"; echo "$pw"   # keep it for the next step
for u in e2e-dm e2e-other-dm; do
  printf '%s\n' "$pw" | docker compose exec -T app /app/gaming-table dm create "$u" --password-stdin
done
```

On the development machine, using the domain and public IP address of the
server:

```sh
cd web
GT_E2E_BASE_URL=https://table.example.com GT_E2E_DM_PASSWORD='<the password>' \
GT_E2E_LIVEKIT_API_KEY=remote GT_E2E_LIVEKIT_URL=wss://table.example.com \
GT_E2E_MEDIA_ADDRESSES=203.0.113.10 \
  npx playwright test e2e/call.spec.ts                         # normal
GT_E2E_BASE_URL=https://table.example.com GT_E2E_DM_PASSWORD='<the password>' \
GT_E2E_LIVEKIT_API_KEY=remote GT_E2E_LIVEKIT_URL=wss://table.example.com \
GT_E2E_MEDIA_ADDRESSES=203.0.113.10 GT_E2E_FORCE_RELAY=1 \
  npx playwright test e2e/call.spec.ts                         # TURN only
```

Afterwards, disable the test accounts on the server:

```sh
for u in e2e-dm e2e-other-dm; do docker compose exec app /app/gaming-table dm disable "$u"; done
```

## Results

Copy this table into the pull request or an issue.

| Who | Network | Browser and device | Admitted | Heard all | Seen by all | Controls | Interruption | Connection type | Notes |
|---|---|---|---|---|---|---|---|---|---|
| Game master | | | | | | | | | |
| Player 1 | | | | | | | | | |
| Player 2 | | | | | | | | | |
| Player 3 | | | | | | | | | |
| Player 4 | | | | | | | | | |

Also record:
- server size and the CPU and memory `docker stats` showed;
- how long the call lasted and every interruption, with times;
- the TURN-only check result.
