// Package session runs live campaign sessions: the application WebSocket,
// presence, the waiting room and admission.
//
// Live state is in memory and owned by this process: a restart ends every
// live session (campaign data is unaffected). Every message a client
// receives is built for that recipient; waiting guests receive nothing about
// the campaign beyond their own status.
package session

import (
	"encoding/json"
	"time"

	"github.com/coder/websocket"

	"github.com/chryzmo/gaming-table/internal/tabletop"
)

// ProtocolVersion is sent in every snapshot; bump it on incompatible changes.
//
// Version 3 adds the visibility window: a version 2 client would ignore it
// and show players the whole map, so it must reload instead.
const ProtocolVersion = 3

// Command types sent by clients.
const (
	CmdGetSnapshot  = "getSnapshot"
	CmdStartSession = "startSession"
	CmdEndSession   = "endSession"
	CmdShareScene   = "shareScene"
	CmdStopSharing  = "stopSharing"
	CmdMoveToken    = "moveToken"
	// CmdSetVisibility changes the shared scene's visibility window (DM).
	CmdSetVisibility = "setVisibility"
	// CmdPresent shows everyone an image from the DM's library (DM).
	CmdPresent = "present"
	// CmdStopPresenting ends the presentation (DM).
	CmdStopPresenting = "stopPresenting"
	// CmdRoll rolls dice (anyone admitted, while the session is live).
	CmdRoll = "roll"
)

// Command is a client message. RequestID (1-64 characters of [A-Za-z0-9_-])
// is echoed in the result or error.
type Command struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	// SceneID is required by shareScene and setVisibility and not allowed
	// otherwise.
	SceneID string `json:"sceneId,omitempty"`
	// Visibility is required by setVisibility and not allowed otherwise: a
	// rectangle in map pixels, or null to reveal the whole map.
	Visibility json.RawMessage `json:"visibility,omitempty"`
	// AssetID is required by present and not allowed otherwise.
	AssetID string `json:"assetId,omitempty"`
	// TokenID, X and Y are required by moveToken and not allowed otherwise.
	// X and Y are the token's new centre in map pixels.
	TokenID string   `json:"tokenId,omitempty"`
	X       *float64 `json:"x,omitempty"`
	Y       *float64 `json:"y,omitempty"`
	// Expression and Audience are required by roll and not allowed
	// otherwise: a dice expression such as "2d20kh1+5", and who sees the
	// result (public, dm or private).
	Expression string `json:"expression,omitempty"`
	Audience   string `json:"audience,omitempty"`
}

// Server message types.
const (
	MsgSnapshot = "snapshot"
	MsgResult   = "result"
	MsgError    = "error"
)

// SnapshotMessage carries the complete recipient-filtered state. Rev
// increases with every change of the campaign's live state; a client that
// suspects a gap sends getSnapshot.
type SnapshotMessage struct {
	Type     string `json:"type"`
	Protocol int    `json:"protocol"`
	Rev      uint64 `json:"rev"`
	State    State  `json:"state"`
}

// State is one recipient's view of the live campaign.
type State struct {
	You     You          `json:"you"`
	Session SessionState `json:"session"`
	// DMConnected is null for recipients who are not admitted.
	DMConnected *bool `json:"dmConnected"`
	// Participants are the connected guests, one entry per identity; empty
	// for recipients who are not admitted.
	Participants []Participant `json:"participants"`
	// Scene is the battle map the DM shares, or null; null for recipients
	// who are not admitted.
	Scene *SharedScene `json:"scene"`
	// Presentation is the image the DM presents, shown over the scene, or
	// null; null for recipients who are not admitted.
	Presentation *Presentation `json:"presentation"`
	// Rolls is the live session's dice history that this recipient may
	// see, oldest first; empty for recipients who are not admitted.
	Rolls []Roll `json:"rolls"`
}

// Presentation is an image the DM shows everyone. Its library name is not
// sent: the DM's labels may give things away.
type Presentation struct {
	AssetID string `json:"assetId"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
}

// SharedScene is the scene everyone in the session is shown.
type SharedScene struct {
	ID   string       `json:"id"`
	Name string       `json:"name"`
	Map  tabletop.Map `json:"map"`
	// Visibility is the part of the map players see, or null for all of it.
	// It conceals; it does not protect: everyone receives the whole image.
	Visibility *tabletop.Rect `json:"visibility"`
	// Tokens in drawing order; guests receive only those they can see.
	Tokens []tabletop.Token `json:"tokens"`
}

// Role is a participant's role in a campaign.
type Role string

// Roles.
const (
	RoleDM    Role = "dm"
	RoleGuest Role = "guest"
)

// You describes the recipient.
type You struct {
	Role        Role   `json:"role"`
	GuestID     string `json:"guestId,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
	// Admitted is true for the DM, and for guests while the session is live.
	Admitted bool `json:"admitted"`
}

// SessionState describes whether the DM has started the session.
//
//nolint:revive // session.SessionState reads better than session.State here, which is taken.
type SessionState struct {
	Live      bool       `json:"live"`
	StartedAt *time.Time `json:"startedAt"`
}

// Participant is a connected guest.
type Participant struct {
	GuestID     string `json:"guestId"`
	DisplayName string `json:"displayName"`
}

// ResultMessage acknowledges a successful command.
type ResultMessage struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
}

// ErrorMessage reports a rejected command. RequestID is empty when the
// message could not be parsed.
type ErrorMessage struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}

// Application close codes. Clients must not reconnect after these.
const (
	CloseRemoved         websocket.StatusCode = 4001
	CloseCampaignDeleted websocket.StatusCode = 4002
	CloseUnauthorized    websocket.StatusCode = 4003
)
