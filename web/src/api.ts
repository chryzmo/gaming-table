/** Error returned by the API: {"error":{"code","message"}} plus HTTP status. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function readJSON(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * Sends a same-origin JSON request. Non-2xx responses become ApiError; the
 * body of a successful response is returned as `unknown` for the caller to
 * validate.
 */
export async function apiRequest(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<unknown> {
  const init: RequestInit = { method, cache: 'no-store', credentials: 'same-origin' };
  if (body instanceof FormData) {
    // The browser sets the multipart Content-Type with its boundary.
    init.body = body;
  } else if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(path, init);
  if (response.status === 204) return undefined;
  const data = await readJSON(response);
  if (!response.ok) {
    const error = isRecord(data) && isRecord(data.error) ? data.error : {};
    const retryAfter = Number(response.headers.get('Retry-After'));
    throw new ApiError(
      response.status,
      typeof error.code === 'string' ? error.code : 'http_error',
      typeof error.message === 'string'
        ? error.message
        : `request failed (${String(response.status)})`,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    );
  }
  return data;
}

/** A signed-in DM, as returned by /api/auth/login and /api/auth/session. */
export interface DMAccount {
  id: string;
  username: string;
}

export function parseDMAccount(value: unknown): DMAccount {
  if (isRecord(value) && typeof value.id === 'string' && typeof value.username === 'string') {
    return { id: value.id, username: value.username };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

/** Returns the signed-in DM, or null when not signed in. */
export async function fetchCurrentDM(): Promise<DMAccount | null> {
  const body = await apiRequest('GET', '/api/auth/session');
  if (isRecord(body) && 'dm' in body) {
    return body.dm === null ? null : parseDMAccount(body.dm);
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function signIn(username: string, password: string): Promise<DMAccount> {
  return parseDMAccount(await apiRequest('POST', '/api/auth/login', { username, password }));
}

export async function signOut(): Promise<void> {
  await apiRequest('POST', '/api/auth/logout');
}

/** Response body of GET /api/health (see api/openapi.yaml). */
export type ServerStatus = 'checking' | 'ok' | 'unavailable' | 'unreachable';

/** Asks the server whether it and its database are healthy. */
export async function fetchServerStatus(signal?: AbortSignal): Promise<ServerStatus> {
  let response: Response;
  try {
    response = await fetch('/api/health', { signal: signal ?? null, cache: 'no-store' });
  } catch (error) {
    if (signal?.aborted) throw error;
    return 'unreachable';
  }
  const body = await readJSON(response);
  if (isRecord(body) && (body.status === 'ok' || body.status === 'unavailable')) {
    return body.status;
  }
  return 'unreachable';
}

/** A DM's campaign (see api/openapi.yaml). */
export interface Campaign {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export function parseCampaign(value: unknown): Campaign {
  if (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  ) {
    return {
      id: value.id,
      name: value.name,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function listCampaigns(): Promise<Campaign[]> {
  const body = await apiRequest('GET', '/api/campaigns');
  if (isRecord(body) && Array.isArray(body.campaigns)) {
    return body.campaigns.map(parseCampaign);
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

const campaignPath = (id: string) => `/api/campaigns/${encodeURIComponent(id)}`;

export async function getCampaign(id: string): Promise<Campaign> {
  return parseCampaign(await apiRequest('GET', campaignPath(id)));
}

export async function createCampaign(name: string): Promise<Campaign> {
  return parseCampaign(await apiRequest('POST', '/api/campaigns', { name }));
}

export async function renameCampaign(id: string, name: string): Promise<Campaign> {
  return parseCampaign(await apiRequest('PATCH', campaignPath(id), { name }));
}

export async function deleteCampaign(id: string): Promise<void> {
  await apiRequest('DELETE', campaignPath(id));
}

/** Maximum campaign name length, matching the server. */
export const maxCampaignNameChars = 80;

/** State of a campaign's shared invitation; the secret is never returned again. */
export interface InvitationState {
  id: string | null;
  active: boolean;
  createdAt: string | null;
}

function parseInvitationState(value: unknown): InvitationState {
  if (
    isRecord(value) &&
    typeof value.active === 'boolean' &&
    (value.id === null || typeof value.id === 'string') &&
    value.active === (value.id !== null) &&
    (value.createdAt === null || typeof value.createdAt === 'string')
  ) {
    return { id: value.id, active: value.active, createdAt: value.createdAt };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function getInvitation(campaignId: string): Promise<InvitationState> {
  return parseInvitationState(await apiRequest('GET', `${campaignPath(campaignId)}/invitation`));
}

/** Creates (or replaces) the invitation; returns the one-time secret. */
export async function createInvitation(
  campaignId: string,
): Promise<{ secret: string; invitation: InvitationState }> {
  const body = await apiRequest('POST', `${campaignPath(campaignId)}/invitation`);
  if (isRecord(body) && typeof body.secret === 'string') {
    return { secret: body.secret, invitation: parseInvitationState(body.invitation) };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function revokeInvitation(campaignId: string): Promise<void> {
  await apiRequest('DELETE', `${campaignPath(campaignId)}/invitation`);
}

/** The shareable link for an invitation secret. The secret stays in the fragment. */
export function invitationLink(secret: string, origin = window.location.origin): string {
  return `${origin}/join#${secret}`;
}

/** A campaign-scoped guest identity. */
export interface Guest {
  id: string;
  displayName: string;
  createdAt: string;
  lastSeenAt: string;
}

export function parseGuest(value: unknown): Guest {
  if (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.displayName === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.lastSeenAt === 'string'
  ) {
    return {
      id: value.id,
      displayName: value.displayName,
      createdAt: value.createdAt,
      lastSeenAt: value.lastSeenAt,
    };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function listGuests(campaignId: string): Promise<Guest[]> {
  const body = await apiRequest('GET', `${campaignPath(campaignId)}/guests`);
  if (isRecord(body) && Array.isArray(body.guests)) return body.guests.map(parseGuest);
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function removeGuest(campaignId: string, guestId: string): Promise<void> {
  await apiRequest('DELETE', `${campaignPath(campaignId)}/guests/${encodeURIComponent(guestId)}`);
}

export interface CampaignRef {
  id: string;
  name: string;
}

function parseCampaignRef(value: unknown): CampaignRef {
  if (isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string') {
    return { id: value.id, name: value.name };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export interface InvitationLookup {
  campaign: CampaignRef;
  invitationActive: boolean;
  guest: Guest | null;
}

export async function lookupInvitation(secret: string): Promise<InvitationLookup> {
  const body = await apiRequest('POST', '/api/join/lookup', { secret });
  if (isRecord(body) && typeof body.invitationActive === 'boolean') {
    return {
      campaign: parseCampaignRef(body.campaign),
      invitationActive: body.invitationActive,
      guest: body.guest === null ? null : parseGuest(body.guest),
    };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export interface GuestSession {
  campaign: CampaignRef;
  guest: Guest;
}

function parseGuestSession(value: unknown): GuestSession | null {
  if (isRecord(value) && value.guest === null && value.campaign === null) return null;
  if (isRecord(value))
    return { campaign: parseCampaignRef(value.campaign), guest: parseGuest(value.guest) };
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function joinCampaign(secret: string, displayName: string): Promise<GuestSession> {
  const session = parseGuestSession(await apiRequest('POST', '/api/join', { secret, displayName }));
  if (!session) throw new ApiError(0, 'invalid_response', 'unexpected response from server');
  return session;
}

/** The browser's guest identity in a campaign, or null if it has none. */
export async function fetchGuestSession(campaignId: string): Promise<GuestSession | null> {
  return parseGuestSession(
    await apiRequest('GET', `/api/play/${encodeURIComponent(campaignId)}/session`),
  );
}

export const maxDisplayNameChars = 32;

/** Credentials for joining the session's voice/video room (LiveKit). */
export interface MediaToken {
  url: string;
  room: string;
  token: string;
  identity: string;
}

export function parseMediaToken(value: unknown): MediaToken {
  if (
    !isRecord(value) ||
    typeof value.url !== 'string' ||
    !/^wss?:\/\//.test(value.url) ||
    typeof value.room !== 'string' ||
    typeof value.token !== 'string' ||
    typeof value.identity !== 'string'
  ) {
    throw new ApiError(0, 'invalid_response', 'unexpected media token response');
  }
  return { url: value.url, room: value.room, token: value.token, identity: value.identity };
}

/**
 * Requests a short-lived media token. Errors: 503 media_unavailable (voice and
 * video not configured), 409 not_admitted, 404 (no access), 429 (throttled).
 */
export async function fetchMediaToken(campaignId: string): Promise<MediaToken> {
  return parseMediaToken(
    await apiRequest('POST', `/api/campaigns/${encodeURIComponent(campaignId)}/media-token`),
  );
}

/** What an image in the library is for; it only groups the library. */
export type AssetKind = 'map' | 'token' | 'image';
export const assetKinds: readonly AssetKind[] = ['map', 'token', 'image'];

/** An image in the DM's library (see api/openapi.yaml). */
export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  /** The folder holding the image, if any. */
  folderId: string | null;
  createdAt: string;
  updatedAt: string;
  /** The scenes showing the image, as their map or on tokens. */
  uses: AssetUse[];
}

/** One scene that shows an image. */
export interface AssetUse {
  campaignId: string;
  campaignName: string;
  sceneId: string;
  sceneName: string;
  /** The scene's map is this image. */
  map: boolean;
  /** How many of the scene's tokens show it. */
  tokens: number;
}

/** A folder in the DM's library; one level, any kind of image. */
export interface Folder {
  id: string;
  name: string;
  /** How many images it holds. */
  count: number;
}

export interface AssetLibrary {
  assets: Asset[];
  folders: Folder[];
  usage: { bytes: number; quotaBytes: number; count: number; maxCount: number };
  maxUploadBytes: number;
  maxDimension: number;
}

function isAssetKind(v: unknown): v is AssetKind {
  return v === 'map' || v === 'token' || v === 'image';
}

function parseAssetUse(value: unknown): AssetUse {
  if (
    isRecord(value) &&
    typeof value.campaignId === 'string' &&
    typeof value.campaignName === 'string' &&
    typeof value.sceneId === 'string' &&
    typeof value.sceneName === 'string' &&
    typeof value.map === 'boolean' &&
    typeof value.tokens === 'number'
  ) {
    return {
      campaignId: value.campaignId,
      campaignName: value.campaignName,
      sceneId: value.sceneId,
      sceneName: value.sceneName,
      map: value.map,
      tokens: value.tokens,
    };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

function parseFolder(value: unknown): Folder {
  if (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.count === 'number'
  ) {
    return { id: value.id, name: value.name, count: value.count };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export function parseAsset(value: unknown): Asset {
  if (
    isRecord(value) &&
    typeof value.id === 'string' &&
    isAssetKind(value.kind) &&
    typeof value.name === 'string' &&
    typeof value.mime === 'string' &&
    typeof value.width === 'number' &&
    typeof value.height === 'number' &&
    typeof value.bytes === 'number' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  ) {
    return {
      id: value.id,
      kind: value.kind,
      name: value.name,
      mime: value.mime,
      width: value.width,
      height: value.height,
      bytes: value.bytes,
      folderId: typeof value.folderId === 'string' ? value.folderId : null,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      uses: Array.isArray(value.uses) ? value.uses.map(parseAssetUse) : [],
    };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function listAssets(): Promise<AssetLibrary> {
  const body = await apiRequest('GET', '/api/assets');
  if (
    isRecord(body) &&
    Array.isArray(body.assets) &&
    isRecord(body.usage) &&
    typeof body.usage.bytes === 'number' &&
    typeof body.usage.quotaBytes === 'number' &&
    typeof body.usage.count === 'number' &&
    typeof body.usage.maxCount === 'number' &&
    typeof body.maxUploadBytes === 'number' &&
    typeof body.maxDimension === 'number'
  ) {
    return {
      assets: body.assets.map(parseAsset),
      folders: Array.isArray(body.folders) ? body.folders.map(parseFolder) : [],
      usage: {
        bytes: body.usage.bytes,
        quotaBytes: body.usage.quotaBytes,
        count: body.usage.count,
        maxCount: body.usage.maxCount,
      },
      maxUploadBytes: body.maxUploadBytes,
      maxDimension: body.maxDimension,
    };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function uploadAsset(
  file: File,
  kind: AssetKind,
  name?: string,
  folderId?: string | null,
): Promise<Asset> {
  const form = new FormData();
  form.append('kind', kind);
  if (name !== undefined) form.append('name', name);
  if (folderId) form.append('folderId', folderId);
  form.append('file', file);
  return parseAsset(await apiRequest('POST', '/api/assets', form));
}

/** Changes an image; `folderId` moves it (null: out of its folder), undefined leaves it. */
export async function updateAsset(
  id: string,
  kind: AssetKind,
  name: string,
  folderId?: string | null,
): Promise<Asset> {
  const body = folderId === undefined ? { kind, name } : { kind, name, folderId };
  return parseAsset(await apiRequest('PATCH', `/api/assets/${encodeURIComponent(id)}`, body));
}

export const maxFolderNameChars = 40;

export async function createFolder(name: string): Promise<Folder> {
  return parseFolder(await apiRequest('POST', '/api/folders', { name }));
}

export async function renameFolder(id: string, name: string): Promise<Folder> {
  return parseFolder(await apiRequest('PATCH', `/api/folders/${encodeURIComponent(id)}`, { name }));
}

/** Deletes a folder; its images are kept and leave it. */
export async function deleteFolder(id: string): Promise<void> {
  await apiRequest('DELETE', `/api/folders/${encodeURIComponent(id)}`);
}

export async function deleteAsset(id: string): Promise<void> {
  await apiRequest('DELETE', `/api/assets/${encodeURIComponent(id)}`);
}

/** URL of an image's bytes, for <img src>. */
export function assetFileURL(id: string): string {
  return `/api/assets/${encodeURIComponent(id)}/file`;
}

export const maxAssetNameChars = 80;

// ---------- Scenes ----------

/** A scene's map: map coordinates are pixels of this image. */
export interface SceneMap {
  assetId: string;
  width: number;
  height: number;
}

/** A rectangle in map pixels; (x, y) is its top-left corner. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Scene {
  id: string;
  name: string;
  map: SceneMap;
  /** The part of the map players see, or null when the whole map is revealed. */
  visibility: Rect | null;
}

/**
 * Reads a visibility window: null (whole map) or a rectangle. Returns
 * undefined for anything else, which callers must treat as invalid rather
 * than as "whole map".
 */
export function parseVisibility(value: unknown): Rect | null | undefined {
  if (value === null) return null;
  if (
    isRecord(value) &&
    typeof value.x === 'number' &&
    typeof value.y === 'number' &&
    typeof value.width === 'number' &&
    typeof value.height === 'number' &&
    value.width > 0 &&
    value.height > 0
  ) {
    return { x: value.x, y: value.y, width: value.width, height: value.height };
  }
  return undefined;
}

export function parseSceneMap(value: unknown): SceneMap | null {
  return isRecord(value) &&
    typeof value.assetId === 'string' &&
    typeof value.width === 'number' &&
    typeof value.height === 'number' &&
    value.width > 0 &&
    value.height > 0
    ? { assetId: value.assetId, width: value.width, height: value.height }
    : null;
}

export function parseScene(value: unknown): Scene {
  if (isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string') {
    const map = parseSceneMap(value.map);
    // A server older than the visibility window sends none: the whole map.
    const visibility = 'visibility' in value ? parseVisibility(value.visibility) : null;
    if (map && visibility !== undefined) return { id: value.id, name: value.name, map, visibility };
  }
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

const scenesPath = (campaignId: string) =>
  `/api/campaigns/${encodeURIComponent(campaignId)}/scenes`;

export async function listScenes(campaignId: string): Promise<Scene[]> {
  const body = await apiRequest('GET', scenesPath(campaignId));
  if (isRecord(body) && Array.isArray(body.scenes)) return body.scenes.map(parseScene);
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export async function createScene(
  campaignId: string,
  assetId: string,
  name: string,
): Promise<Scene> {
  return parseScene(await apiRequest('POST', scenesPath(campaignId), { assetId, name }));
}

export async function renameScene(
  campaignId: string,
  sceneId: string,
  name: string,
): Promise<Scene> {
  return parseScene(
    await apiRequest('PATCH', `${scenesPath(campaignId)}/${encodeURIComponent(sceneId)}`, { name }),
  );
}

export async function deleteScene(campaignId: string, sceneId: string): Promise<void> {
  await apiRequest('DELETE', `${scenesPath(campaignId)}/${encodeURIComponent(sceneId)}`);
}

/**
 * Limits what players see of the scene to a rectangle, or reveals the whole
 * map (null). If the scene is shown, everyone's state updates at once.
 */
export async function setSceneVisibility(
  campaignId: string,
  sceneId: string,
  visibility: Rect | null,
): Promise<Scene> {
  const path = `${scenesPath(campaignId)}/${encodeURIComponent(sceneId)}/visibility`;
  return parseScene(
    visibility ? await apiRequest('PUT', path, visibility) : await apiRequest('DELETE', path),
  );
}

/** An image as anyone in the campaign may fetch it (guests: the shared map only). */
export function campaignAssetFileURL(campaignId: string, assetId: string): string {
  return `/api/campaigns/${encodeURIComponent(campaignId)}/assets/${encodeURIComponent(assetId)}/file`;
}

export const maxSceneNameChars = 80;

// ---------- Tokens ----------

export const tokenColors = [
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'gray',
] as const;
export type TokenColor = (typeof tokenColors)[number];
export const maxTokenLabelChars = 32;
/** Smallest token diameter in map pixels (server limit). */
export const minTokenSize = 4;

/**
 * Starter silhouettes bundled with the application (public/tokens/<name>.svg,
 * CC0). Keep in sync with Arts in internal/tabletop/tokens.go; tests check
 * both against the files.
 */
export const tokenArts = [
  { name: 'fighter', title: 'Fighter' },
  { name: 'spellcaster', title: 'Spellcaster' },
  { name: 'archer', title: 'Archer' },
  { name: 'rogue', title: 'Rogue' },
  { name: 'cleric', title: 'Cleric' },
  { name: 'beast', title: 'Beast' },
  { name: 'dragon', title: 'Dragon' },
  { name: 'undead', title: 'Undead' },
  { name: 'goblin', title: 'Goblin' },
  { name: 'giant', title: 'Giant' },
  { name: 'ghost', title: 'Ghost' },
  { name: 'spider', title: 'Spider' },
] as const;
export type TokenArt = (typeof tokenArts)[number]['name'];

export function isTokenArt(v: unknown): v is TokenArt {
  return typeof v === 'string' && tokenArts.some((a) => a.name === v);
}

export function tokenArtURL(art: TokenArt): string {
  return `/tokens/${art}.svg`;
}

/** A piece on a scene: (x, y) is its centre and size its diameter, in map pixels. */
export interface Token {
  id: string;
  label: string;
  color: TokenColor;
  assetId: string | null;
  /** Starter art drawn on the coloured disc; never set together with assetId. */
  art: TokenArt | null;
  x: number;
  y: number;
  size: number;
  hidden: boolean;
}

function isTokenColor(v: unknown): v is TokenColor {
  return typeof v === 'string' && (tokenColors as readonly string[]).includes(v);
}

export function parseToken(v: unknown): Token | null {
  if (
    isRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.label === 'string' &&
    (v.assetId === null || typeof v.assetId === 'string') &&
    typeof v.x === 'number' &&
    typeof v.y === 'number' &&
    typeof v.size === 'number' &&
    typeof v.hidden === 'boolean'
  ) {
    return {
      id: v.id,
      label: v.label,
      // An unknown colour from a newer server shows as gray.
      color: isTokenColor(v.color) ? v.color : 'gray',
      assetId: v.assetId,
      // Missing (an older server) or unknown (a newer one): no starter art.
      art: isTokenArt(v.art) ? v.art : null,
      x: v.x,
      y: v.y,
      size: v.size,
      hidden: v.hidden,
    };
  }
  return null;
}

function mustToken(v: unknown): Token {
  const t = parseToken(v);
  if (!t) throw new ApiError(0, 'invalid_response', 'unexpected response from server');
  return t;
}

const tokensPath = (campaignId: string, sceneId: string) =>
  `${scenesPath(campaignId)}/${encodeURIComponent(sceneId)}/tokens`;

export async function listTokens(campaignId: string, sceneId: string): Promise<Token[]> {
  const body = await apiRequest('GET', tokensPath(campaignId, sceneId));
  if (isRecord(body) && Array.isArray(body.tokens)) return body.tokens.map(mustToken);
  throw new ApiError(0, 'invalid_response', 'unexpected response from server');
}

export interface NewToken {
  label: string;
  color: TokenColor;
  assetId?: string;
  art?: TokenArt;
  x: number;
  y: number;
  size: number;
  hidden?: boolean;
}

export async function createToken(
  campaignId: string,
  sceneId: string,
  token: NewToken,
): Promise<Token> {
  return mustToken(await apiRequest('POST', tokensPath(campaignId, sceneId), token));
}

export type TokenChange = Partial<Pick<Token, 'label' | 'color' | 'x' | 'y' | 'size' | 'hidden'>>;

export async function updateToken(
  campaignId: string,
  sceneId: string,
  tokenId: string,
  change: TokenChange,
): Promise<Token> {
  return mustToken(
    await apiRequest(
      'PATCH',
      `${tokensPath(campaignId, sceneId)}/${encodeURIComponent(tokenId)}`,
      change,
    ),
  );
}

export async function deleteToken(
  campaignId: string,
  sceneId: string,
  tokenId: string,
): Promise<void> {
  await apiRequest('DELETE', `${tokensPath(campaignId, sceneId)}/${encodeURIComponent(tokenId)}`);
}
