# Application WebSocket protocol (version 3)

Live session state travels over one WebSocket per browser tab:

```
GET /api/campaigns/{campaignId}/live   (WebSocket upgrade)
```

The Go types live in `internal/session/protocol.go`, and the TypeScript
client and validators in `web/src/live.ts`. Keep the code and this document in
sync, and bump `protocol` on incompatible changes.

## Handshake and authorization

- **DM:** the DM session cookie of the DM who owns the campaign.
- **Guest:** otherwise, the browser's guest cookie for this campaign
  (`__Host-gt_g_<campaignId>`).
- **Refused handshakes:** anything else gets `404 not_found`, the same response
  as for a campaign that doesn't exist.
- **Origin:** the `Origin` header must match `Host`, otherwise `403`. This
  prevents cross-site WebSocket hijacking.
- **Compression:** disabled.
- **Re-checks:** authorization is checked again on every reconnect and before
  every state-changing command.

## Messages

Every message is a single UTF-8 JSON text frame.

### Client to server

```json
{ "type": "startSession", "requestId": "r1" }
```

| `type` | Who | Effect |
|---|---|---|
| `getSnapshot` | anyone | Sends a fresh snapshot. Use it after suspecting a gap. |
| `startSession` | DM | Makes the session live and admits everyone waiting (D19). Idempotent. |
| `endSession` | DM | Ends the session; guests return to the waiting room, and sharing and presenting stop. Idempotent. |
| `shareScene` | DM | Shows one of the campaign's scenes to everyone (`sceneId` required). Replaces any shared scene. Guests see it once admitted. Shared before the session, it stays shared while nobody is connected (D47), until stopped or the server restarts. |
| `stopSharing` | DM | Stops showing the shared scene. Idempotent. |
| `moveToken` | anyone admitted | Moves a token of the shared scene to (`x`, `y`), its new centre in map pixels. Guests may move only tokens they can see, and only to a centre inside the visibility window. Send the final position once a drag ends, not intermediate ones. |
| `setVisibility` | DM | Sets the visibility window of the shared scene (`sceneId` must name it): a rectangle in map pixels, or `null` to reveal the whole map. Stored with the scene. |
| `present` | DM | Shows everyone an image from the DM's library (`assetId` required), over the shared scene. Replaces any presented image. Not stored: it ends with `stopPresenting`, the session, or the image's deletion from the library. |
| `stopPresenting` | DM | Ends the presentation; the shared scene, if any, shows again. Idempotent. |
| `roll` | anyone admitted | Rolls dice during a live session (`expression` and `audience` required). The server rolls; the result reaches only its audience: `public` (everyone admitted), `dm` (the roller and the DM) or `private` (the roller only, not even the DM). |

```json
{ "type": "shareScene", "requestId": "r2", "sceneId": "…" }
{ "type": "moveToken", "requestId": "r3", "tokenId": "…", "x": 812.5, "y": 440 }
{ "type": "setVisibility", "requestId": "r4", "sceneId": "…",
  "visibility": { "x": 600, "y": 200, "width": 900, "height": 700 } }
{ "type": "present", "requestId": "r5", "assetId": "…" }
{ "type": "roll", "requestId": "r6", "expression": "2d20kh1+5", "audience": "dm" }
```

A dice expression is terms joined by `+` or `-`: dice `NdS` (`N` defaults to
1, `d%` is `d100`), optionally keeping the highest or lowest `K` (`4d6kh3`,
`2d20kl1`), or an integer modifier. Case and spaces don't matter, except that
spaces never join two numbers. Limits: 100 characters, 10 terms, 100 dice in
all, 2–1000 sides, modifiers up to 10000.

`requestId` is required: 1–64 characters of `A-Z a-z 0-9 _ -`. `sceneId` is
required by `shareScene` and `setVisibility`, `visibility` by `setVisibility`,
`assetId` by `present`, `tokenId`, `x` and `y` by `moveToken`, and
`expression` and `audience` by `roll`; each is refused on every other command. Unknown fields are rejected.

**Visibility window.** A rectangle `{x, y, width, height}` in map pixels,
with (`x`, `y`) its top-left corner: at least 1 pixel each way and within the
map. Guests receive only tokens that are not hidden and whose centre is inside
it, edges included, and may fetch only those tokens' images. A token the DM
moves out of the window, or that the window stops covering, disappears from
guests' state. The window conceals rather than protects: guests receive the
whole map image (ARCHITECTURE).

**Moves.** The server checks the token is on the shared scene (and that a
guest can see it), that the centre is on the map (`0 ≤ x ≤ width`,
`0 ≤ y ≤ height`, edges included), and for guests that it stays inside the
visibility window. It stores the position, then sends
everyone a snapshot, then the result. Moves are applied in the order they
arrive, so the last accepted move wins. A client shows its own drag at once
and keeps that local position until the result or error arrives; the
snapshot then holds the authoritative position.

Scenes and tokens are created, edited and deleted over REST
(`/api/campaigns/{id}/scenes`, `…/scenes/{sceneId}/tokens`,
`…/scenes/{sceneId}/visibility`), by the DM only.
Editing the shared scene or its tokens updates everyone's snapshot; deleting
the scene stops sharing it.

### Server to client

**`snapshot`:** the complete state as this recipient may see it. It is sent on
connect and after every change this recipient may see. `rev` numbers the
snapshots sent on one connection, increasing with each; ignore snapshots with
a lower `rev` than the last one received on the same connection. It is per
connection so that it reveals nothing about changes others see, such as
someone else's private roll.

```json
{
  "type": "snapshot",
  "protocol": 3,
  "rev": 7,
  "state": {
    "you": { "role": "guest", "guestId": "…", "displayName": "Grog", "admitted": true },
    "session": { "live": true, "startedAt": "2026-12-07T20:00:00Z" },
    "dmConnected": true,
    "participants": [{ "guestId": "…", "displayName": "Grog" }],
    "scene": {
      "id": "…",
      "name": "The Old Mill",
      "map": { "assetId": "…", "width": 4096, "height": 3072 },
      "visibility": { "x": 600, "y": 200, "width": 900, "height": 700 },
      "tokens": [
        {
          "id": "…", "label": "Goblin", "color": "green", "assetId": null,
          "art": "goblin", "x": 812.5, "y": 440, "size": 120, "hidden": false
        }
      ]
    },
    "presentation": { "assetId": "…", "width": 1200, "height": 1600 },
    "rolls": [
      {
        "id": "…", "at": "2026-12-09T20:15:00Z",
        "roller": { "role": "guest", "guestId": "…", "displayName": "Grog" },
        "audience": "public", "expression": "2d20kh1 + 5", "total": 22,
        "terms": [
          { "sign": 1, "count": 2, "sides": 20, "keep": 1,
            "dice": [{ "value": 7, "dropped": true }, { "value": 17 }], "total": 17 },
          { "sign": 1, "value": 5, "total": 5 }
        ]
      }
    ]
  }
}
```

The `state` fields:
- `you.admitted` is true for the DM, and for guests while the session is live.
- `participants` lists connected guests, once per identity.
- `scene` is the scene the DM shares, or `null`. `map.width` and `map.height`
  are the image's pixels, which are also the map's coordinates. Everyone
  fetches the image from `/api/campaigns/{id}/assets/{assetId}/file`; a guest
  may fetch it only while it is shared in the live session.
- `scene.visibility` is the visibility window, or `null` when the whole map is
  revealed. Clients show guests only that part of the map; a client that cannot
  read it must not fall back to showing the whole map.
- `scene.tokens` are in drawing order (later on top). `x` and `y` are a
  token's centre and `size` its diameter, in map pixels; `assetId` is an image
  shown instead of the coloured disc, or `null`; `art` is a starter silhouette
  drawn on the disc (`/tokens/{art}.svg`), or `null`, and never set together
  with `assetId`. Clients treat an unknown `art` as none. **Guests never receive
  hidden tokens or tokens outside the visibility window**, not even their IDs,
  and may fetch only the images of tokens they receive.
  The DM receives every token, with `hidden`.
- `presentation` is the image the DM presents, or `null`: its `assetId` and
  size in pixels, not its library name. Clients show it over the shared scene;
  each person may close it on their own screen. A guest may fetch it from
  `/api/campaigns/{id}/assets/{assetId}/file` only while it is presented in the
  live session. Older clients may treat a missing `presentation` as `null`; the
  protocol version did not change.
- `rolls` is the live session's dice history this recipient may see, oldest
  first, at most the last 100 rolls of the session; it is cleared when the
  session ends. `expression` is the canonical form of what was rolled. In
  `terms`, a term with `sides` is dice (`count`, `keep` and `keepLowest` when
  some are dropped, each die with `dropped` when it doesn't count); otherwise
  it is the modifier `value` (absent when 0). `sign` is 1 or -1, and each term's `total`
  includes it. The DM's rolls have no `guestId` or `displayName`.
- A guest who is not admitted gets `participants: []`, `dmConnected: null`,
  `scene: null`, `presentation: null` and `rolls: []`. Waiting guests learn nothing about the campaign beyond their
  own status.

**`result`:** `{ "type": "result", "requestId": "r1" }`. The command succeeded.
Any resulting snapshot is sent before the result.

**`error`:** `{ "type": "error", "requestId": "r1", "code": "forbidden", "message": "…" }`.
`requestId` is empty when the message could not be parsed. The codes are:

| Code | Meaning |
|---|---|
| `invalid_message` | Not a single JSON object, unknown fields, or an invalid `requestId` |
| `unknown_type` | Unknown command type |
| `forbidden` | The role may not perform this command |
| `not_found` | The scene is not one of this campaign's (for `setVisibility`: not the shared scene), the token is not on the shared scene or not visible to the sender, or (for `present`) the image is not in the DM's library |
| `invalid_position` | The token's centre would be off the map, or (for guests) outside the visibility window |
| `invalid_visibility` | The window is not at least 1 pixel each way within the map |
| `invalid_expression` | The dice expression is not valid or exceeds a limit; the message says why |
| `not_live` | Dice are rolled only during a live session |
| `rate_limited` | Over 20 rolls in a minute by one participant (all their connections) |
| `unauthorized` | Authorization no longer holds; the connection then closes with 4003 |
| `internal` | Server error |

## Close codes

| Code | Meaning | Client action |
|---|---|---|
| 4001 | Removed by the DM | Stop; show "removed" |
| 4002 | Campaign deleted | Stop |
| 4003 | No longer authorized (signed out, disabled, credential revoked) | Stop |
| 1001 | Server restarting; live sessions end | Reconnect |
| 1008 | Message rate exceeded | Reconnect |
| 1009 | Message over 4 KiB | Reconnect (and fix the client) |
| 1013 | Client too slow, or campaign connection limit reached | Reconnect with backoff |

A browser can't distinguish a refused handshake from a network failure. Before
each reconnection the client therefore re-checks access over REST: the guest
session endpoint for guests, and the campaign for the DM.

## Limits

- 4 KiB per client message.
- 30 client messages per 10 seconds.
- 20 dice rolls per participant per minute.
- 64 queued outgoing messages per connection; a client that falls further
  behind is disconnected with 1013 rather than slowing the server.
- 100 connections per campaign.
- The server pings every 25 seconds and drops connections that don't answer
  within 15 seconds, without a closing handshake (the peer is gone). The
  participant then leaves the session's list; the client reconnects when its
  network returns and receives a full snapshot.
