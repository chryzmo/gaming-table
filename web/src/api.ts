/** Response body of GET /api/health (see api/openapi.yaml). */
export interface HealthResponse {
  status: 'ok' | 'unavailable';
}

export type ServerStatus = 'checking' | 'ok' | 'unavailable' | 'unreachable';

function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== 'object' || value === null || !('status' in value)) {
    return false;
  }
  return value.status === 'ok' || value.status === 'unavailable';
}

/** Asks the server whether it and its database are healthy. */
export async function fetchServerStatus(signal?: AbortSignal): Promise<ServerStatus> {
  let response: Response;
  try {
    response = await fetch('/api/health', { signal: signal ?? null, cache: 'no-store' });
  } catch (error) {
    if (signal?.aborted) throw error;
    return 'unreachable';
  }
  try {
    const body: unknown = await response.json();
    return isHealthResponse(body) ? body.status : 'unreachable';
  } catch {
    return 'unreachable';
  }
}
