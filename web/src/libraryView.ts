import type { Asset, AssetKind } from './api.ts';

export type LibrarySort = 'newest' | 'oldest' | 'name' | 'most-used';

/**
 * Where an image is used: anywhere, nowhere ('unused'), or in one campaign
 * (its id).
 */
export type LibraryUsage = 'any' | 'unused' | (string & {});

/** Which folder to show: all of them, images in none ('none'), or one (its id). */
export type LibraryFolder = 'all' | 'none' | (string & {});

export interface LibraryView {
  kind: AssetKind | 'all';
  folder: LibraryFolder;
  query: string;
  usage: LibraryUsage;
  sort: LibrarySort;
}

export const defaultView: LibraryView = {
  kind: 'all',
  folder: 'all',
  query: '',
  usage: 'any',
  sort: 'newest',
};

/** True when anything narrows the list beyond the chosen kind. */
export function isNarrowed(v: LibraryView): boolean {
  return v.query.trim() !== '' || v.usage !== 'any' || v.folder !== 'all';
}

const sceneCount = (a: Asset) => a.uses.length;

const byName = (a: Asset, b: Asset) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

const byCreated = (a: Asset, b: Asset) => Date.parse(a.createdAt) - Date.parse(b.createdAt);

/** The assets to show, filtered and sorted; the input is left alone. */
export function viewAssets(assets: Asset[], v: LibraryView): Asset[] {
  const query = v.query.trim().toLocaleLowerCase();
  const shown = assets.filter((a) => {
    if (v.kind !== 'all' && a.kind !== v.kind) return false;
    if (v.folder === 'none' ? a.folderId !== null : v.folder !== 'all' && a.folderId !== v.folder) {
      return false;
    }
    if (query !== '' && !a.name.toLocaleLowerCase().includes(query)) return false;
    if (v.usage === 'unused') return a.uses.length === 0;
    if (v.usage !== 'any') return a.uses.some((u) => u.campaignId === v.usage);
    return true;
  });
  const order: Record<LibrarySort, (a: Asset, b: Asset) => number> = {
    newest: (a, b) => byCreated(b, a) || byName(a, b),
    oldest: (a, b) => byCreated(a, b) || byName(a, b),
    name: byName,
    'most-used': (a, b) => sceneCount(b) - sceneCount(a) || byName(a, b),
  };
  return shown.sort(order[v.sort]);
}

/** The campaigns whose scenes use any of the assets, by name. */
export function campaignsUsing(assets: Asset[]): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const a of assets) for (const u of a.uses) seen.set(u.campaignId, u.campaignName);
  return [...seen]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}
