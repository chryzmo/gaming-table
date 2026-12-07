# Application WebSocket protocol (version 1)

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
| `endSession` | DM | Ends the session; guests return to the waiting room. Idempotent. |

`requestId` is required: 1–64 characters of `A-Z a-z 0-9 _ -`. Unknown fields
are rejected.

### Server to client

**`snapshot`:** the complete state as this recipient may see it. It is sent on
connect and after every change. `rev` increases with each change to the
campaign's live state; ignore snapshots with a lower `rev` than the last one
received on the same connection.

```json
{
  "type": "snapshot",
  "protocol": 1,
  "rev": 7,
  "state": {
    "you": { "role": "guest", "guestId": "…", "displayName": "Grog", "admitted": true },
    "session": { "live": true, "startedAt": "2026-12-07T20:00:00Z" },
    "dmConnected": true,
    "participants": [{ "guestId": "…", "displayName": "Grog" }]
  }
}
```

The `state` fields:
- `you.admitted` is true for the DM, and for guests while the session is live.
- `participants` lists connected guests, once per identity.
- A guest who is not admitted gets `participants: []` and `dmConnected: null`.
  Waiting guests learn nothing about the campaign beyond their own status.

**`result`:** `{ "type": "result", "requestId": "r1" }`. The command succeeded.
Any resulting snapshot is sent before the result.

**`error`:** `{ "type": "error", "requestId": "r1", "code": "forbidden", "message": "…" }`.
`requestId` is empty when the message could not be parsed. The codes are:

| Code | Meaning |
|---|---|
| `invalid_message` | Not a single JSON object, unknown fields, or an invalid `requestId` |
| `unknown_type` | Unknown command type |
| `forbidden` | The role may not perform this command |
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
- 64 queued outgoing messages per connection; a client that falls further
  behind is disconnected with 1013 rather than slowing the server.
- 100 connections per campaign.
- The server pings every 25 seconds and closes connections that don't answer
  within 15 seconds.
