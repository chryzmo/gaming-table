import type { InvitationState } from './api.ts';

const prefix = 'gaming-table:invitation:';

// The server never returns the secret after creation. Keep it only in this
// tab, and use it only if an authorized GET confirms the same invitation ID.
export function recallInvitation(campaignId: string, invitation: InvitationState): string | null {
  try {
    const key = prefix + campaignId;
    const entry = sessionStorage.getItem(key);
    const marker = `${invitation.id ?? ''}:`;
    if (invitation.id && entry?.startsWith(marker)) return entry.slice(marker.length);
    sessionStorage.removeItem(key);
  } catch {
    // Storage may be unavailable. The newly created link still works in memory.
  }
  return null;
}

export function rememberInvitation(campaignId: string, id: string | null, secret?: string): void {
  try {
    if (id && secret) sessionStorage.setItem(prefix + campaignId, `${id}:${secret}`);
    else sessionStorage.removeItem(prefix + campaignId);
  } catch {
    // Storage is optional.
  }
}

export function clearInvitations(): void {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage is optional.
  }
}
