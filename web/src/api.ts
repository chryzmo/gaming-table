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

function isRecord(value: unknown): value is Record<string, unknown> {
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
  if (body !== undefined) {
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
