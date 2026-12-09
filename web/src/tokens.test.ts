import { describe, expect, it } from 'vitest';
import { parseToken, tokenArts } from './api.ts';
import { clampToMap, tokenInitials } from './Tokens.tsx';
import { sizeFor } from './TokenTools.tsx';

describe('tokens', () => {
  it('shows up to two initials', () => {
    expect(tokenInitials('Goblin')).toBe('G');
    expect(tokenInitials('  goblin   archer captain ')).toBe('GC');
    expect(tokenInitials('Ælfrida Ōta')).toBe('ÆŌ');
    expect(tokenInitials('🐺 Wolf')).toBe('🐺W');
  });

  it('keeps centres on the map', () => {
    expect(clampToMap(-5, 50, 100, 80)).toEqual({ x: 0, y: 50 });
    expect(clampToMap(120, 90, 100, 80)).toEqual({ x: 100, y: 80 });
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
