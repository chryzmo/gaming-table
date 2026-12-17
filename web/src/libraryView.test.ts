import { describe, expect, it } from 'vitest';
import type { Asset } from './api.ts';
import { campaignsUsing, defaultView, isNarrowed, viewAssets } from './libraryView.ts';

function asset(
  id: string,
  name: string,
  kind: Asset['kind'],
  created: string,
  campaigns: string[] = [],
  folderId: string | null = null,
): Asset {
  return {
    id,
    kind,
    name,
    mime: 'image/png',
    width: 100,
    height: 100,
    bytes: 1000,
    folderId,
    createdAt: created,
    updatedAt: created,
    uses: campaigns.map((c, i) => ({
      campaignId: c,
      campaignName: `Campaign ${c}`,
      sceneId: `${id}-${String(i)}`,
      sceneName: 'Scene',
      map: kind === 'map',
      tokens: kind === 'token' ? 1 : 0,
    })),
  };
}

const crypt = asset('1', 'Crypt level 2', 'map', '2026-12-01T00:00:00Z', ['a'], 'f1');
const crypt10 = asset('2', 'Crypt level 10', 'map', '2026-12-03T00:00:00Z', [], 'f1');
const wolf = asset('3', 'Wolf', 'token', '2026-12-02T00:00:00Z', ['a', 'b']);
const harbour = asset('4', 'Harbour', 'map', '2026-12-04T00:00:00Z', ['b'], 'f2');
const all = [crypt, crypt10, wolf, harbour];
const ids = (xs: Asset[]) => xs.map((a) => a.id);

describe('library view', () => {
  it('shows newest first by default, without changing its input', () => {
    const input = [...all];
    expect(ids(viewAssets(input, defaultView))).toEqual(['4', '2', '3', '1']);
    expect(input).toEqual(all);
  });

  it('sorts oldest first, by name in natural order, and by use', () => {
    expect(ids(viewAssets(all, { ...defaultView, sort: 'oldest' }))).toEqual(['1', '3', '2', '4']);
    expect(ids(viewAssets(all, { ...defaultView, sort: 'name' }))).toEqual(['1', '2', '4', '3']);
    expect(ids(viewAssets(all, { ...defaultView, sort: 'most-used' }))).toEqual([
      '3',
      '1',
      '4',
      '2',
    ]);
  });

  it('searches names without regard to case, ignoring surrounding spaces', () => {
    expect(ids(viewAssets(all, { ...defaultView, query: '  CRYPT ' }))).toEqual(['2', '1']);
    expect(viewAssets(all, { ...defaultView, query: 'dragon' })).toEqual([]);
  });

  it('treats search text literally, not as a pattern', () => {
    expect(viewAssets(all, { ...defaultView, query: '.*' })).toEqual([]);
  });

  it('filters by kind, by unused, and by campaign, and combines them', () => {
    expect(ids(viewAssets(all, { ...defaultView, kind: 'map' }))).toEqual(['4', '2', '1']);
    expect(ids(viewAssets(all, { ...defaultView, usage: 'unused' }))).toEqual(['2']);
    expect(ids(viewAssets(all, { ...defaultView, usage: 'b' }))).toEqual(['4', '3']);
    expect(ids(viewAssets(all, { ...defaultView, kind: 'map', usage: 'b', query: 'har' }))).toEqual(
      ['4'],
    );
  });

  it('lists the campaigns that use images, by name', () => {
    expect(campaignsUsing(all)).toEqual([
      { id: 'a', name: 'Campaign a' },
      { id: 'b', name: 'Campaign b' },
    ]);
  });

  it('knows when the list is narrowed beyond its kind', () => {
    expect(isNarrowed(defaultView)).toBe(false);
    expect(isNarrowed({ ...defaultView, kind: 'map' })).toBe(false);
    expect(isNarrowed({ ...defaultView, query: ' ' })).toBe(false);
    expect(isNarrowed({ ...defaultView, query: 'x' })).toBe(true);
    expect(isNarrowed({ ...defaultView, usage: 'unused' })).toBe(true);
  });

  it('filters by folder, or by no folder', () => {
    expect(ids(viewAssets(all, { ...defaultView, folder: 'f1' }))).toEqual(['2', '1']);
    expect(ids(viewAssets(all, { ...defaultView, folder: 'none' }))).toEqual(['3']);
    expect(ids(viewAssets(all, { ...defaultView, folder: 'gone' }))).toEqual([]);
    expect(isNarrowed({ ...defaultView, folder: 'f1' })).toBe(true);
  });
});
