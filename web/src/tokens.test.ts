import { describe, expect, it } from 'vitest';
import { parseToken, tokenArts } from './api.ts';
import { clampTo, tokenInitials } from './Tokens.tsx';
import { sizeFor } from './TokenTools.tsx';

describe('tokens', () => {
  it('shows up to two initials', () => {
    expect(tokenInitials('Goblin')).toBe('G');
    expect(tokenInitials('  goblin   archer captain ')).toBe('GC');
    expect(tokenInitials('Ælfrida Ōta')).toBe('ÆŌ');
    expect(tokenInitials('🐺 Wolf')).toBe('🐺W');
  });

  it('keeps centres on the map, or in the visible area', () => {
    const map = { x: 0, y: 0, width: 100, height: 80 };
    expect(clampTo(-5, 50, map)).toEqual({ x: 0, y: 50 });
    expect(clampTo(120, 90, map)).toEqual({ x: 100, y: 80 });
    const area = { x: 20, y: 10, width: 30, height: 40 };
    expect(clampTo(5, 60, area)).toEqual({ x: 20, y: 50 });
    expect(clampTo(35, 30, area)).toEqual({ x: 35, y: 30 });
  });

  it('sizes tokens from the map, within the server limits', () => {
    expect(sizeFor(0.05, 2000, 1000)).toBe(50);
    expect(sizeFor(0.05, 20, 10)).toBe(4);
    expect(sizeFor(10, 20, 10)).toBe(20);
  });
  it('offers exactly the bundled starter art', () => {
    // Keys only: nothing is loaded.
    const files = Object.keys(import.meta.glob('../public/tokens/*.svg'))
      .map((f) => f.replace(/^.*\/(.+)\.svg$/, '$1'))
      .sort();
    expect(tokenArts.map((a) => a.name).sort()).toEqual(files);
  });

  it('reads starter art, treating missing or unknown art as none', () => {
    const base = {
      id: 't1',
      label: 'Wolf',
      color: 'gray',
      assetId: null,
      x: 1,
      y: 2,
      size: 3,
      hidden: false,
    };
    expect(parseToken({ ...base, art: 'beast' })?.art).toBe('beast');
    expect(parseToken({ ...base, art: null })?.art).toBeNull();
    expect(parseToken(base)?.art).toBeNull();
    expect(parseToken({ ...base, art: 'kraken' })?.art).toBeNull();
    expect(parseToken({ ...base, art: '../x' })?.art).toBeNull();
  });
});
