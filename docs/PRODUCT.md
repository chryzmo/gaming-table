# Product specification

## Vision
A modern, understated virtual gaming table for casual groups that preserves face-to-face interaction without implementing the game itself. Optimize DM preparation and guest onboarding. System-agnostic terminology and mechanics; no proprietary rules content. Typical group: one DM and four guests; design for eight total participants. Desktop DM experience, desktop/tablet player experience; phones best effort. Camera optional; audio-only supported.

## Roles and lifecycle
Installation operators manage DM accounts through a CLI. Each DM owns multiple private campaigns; no co-DM support. Guests open a shared revocable campaign invite, enter a display name, test camera/microphone and join a waiting room. No account or installation required. The DM can copy an invitation again after reloading the tab that created it. A browser credential recognizes returning guests; clearing it may create a new identity. The DM starts the session; no media or campaign content before admission. Temporary DM disconnection does not end the session. Explicit end disconnects participants; restart ends live sessions but preserves campaign state. No asynchronous player features.

## Display modes
- Conversation: large participant video feeds.
- Tabletop: map, tokens and optional visibility window with smaller video feeds.
- Presentation: static image selected by DM, e.g. portrait or world map. No dedicated handout management.
DM selects shared content; participants can independently return to conversation or adjust local layout and zoom/pan. Scene activation normally brings new content into view. Audio is uninterrupted by mode changes. DM can privately prepare scenes without changing active content.

## Preparation and assets
DM can upload maps, token images and presentation images, reuse assets across their campaigns, and prepare multiple saved scenes outside sessions. The Library button at the table opens the DM’s private library without leaving the call. The library can be searched by name, filtered by kind and by use (in a campaign, or unused), and sorted by date, name or use; images can be organized into folders (one level, no nesting; deleting a folder keeps its images), uploads go into the folder being viewed, several images can be moved to a folder together, and the New scene map picker can be narrowed to a folder. When several PDF pages are imported they go, by default, into a folder named after the file. Pages of an unlocked PDF can be imported as map images: the DM chooses which pages, and each becomes its own map. Separate source assets from scene instances; reusing a map does not share token or visibility state. Bundle freely licensed generic NPC/creature tokens and simple labeled/color tokens. No map editor. DM creates, removes, resizes, hides and moves tokens. Guests move any visible token; no ownership system. Free positioning, no grid. Synchronize on drag completion. Persist positions and visibility automatically. Rotation is optional/deferred, not a release requirement.

## Visibility window
A single adjustable rectangle in map coordinates defines what players see; full-map reveal is available. DM sees full map and boundary, guests see only the permitted region in the normal UI. Moving the rectangle hides previously exposed areas; no exploration history. Guests may pan/zoom within permitted area and may not move tokens outside it. Hidden tokens and tokens outside the visible region are filtered by server. Client-side clipping intentionally does not protect the active map image from inspection. No dynamic lighting, individual vision, brushes or polygons.

## Dice
Graphical tray and expression input, generic dice sizes, quantity, integer modifiers and keep-highest/lowest expressions (e.g. 2d20kh1). Server generates rolls and broadcasts only to authorized recipients. Public, private to roller, or roller plus DM. History is session-only and highlights each participant’s own rolls in their tray. Results and roll notices use a dice icon. No rule-specific automation.

## Explicit exclusions
Grid overlay/snapping, initiative, HP/conditions, text chat, screen sharing, campaign notes, distance measurement, drawing/annotations, ambient audio, co-DMs, character sheets, spells, rules engines, dedicated handouts, recording, map construction, marketplaces, billing and commercial feature gating.

## Commercial and licensing
The same fully functional AGPL-3.0-only application is available to self-hosters and future managed-hosting customers. Charge for operating the service, not for access to restricted core features. Keep any future hosting operations (such as billing and provisioning) separate from the tabletop; hosting is not part of the MVP. There is no planned proprietary edition of the application.

External code and documentation patches are accepted under the [AGPL-3.0-only contribution terms](../CONTRIBUTING.md); contributors retain their copyright. Prefer CC0 or CC BY 4.0 bundled assets; maintain attribution and provenance. Do not use noncommercial or unverified artwork. Branding rights are separate.
