import { describe, expect, it } from 'vitest';
import {
  clearTerrainCsgCache,
  exportTerrainCsgCache,
  getCachedTerrainCsg,
  importTerrainCsgCache,
  setCachedTerrainCsg,
} from '@/lib/terrainCsgCache';

describe('terrain CSG cache', () => {
  it('exports all cached entries by default even when the cache is large', () => {
    clearTerrainCsgCache();
    const key = 'tile:1:2:step:1:zone@signature;';
    const bits = new Uint32Array(900_000);
    let seed = 1;
    for (let index = 0; index < bits.length; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      bits[index] = seed;
    }

    setCachedTerrainCsg(key, {
      position: new Float32Array(bits.buffer),
      uv: new Float32Array(0),
      normal: new Float32Array(0),
    });

    const saveData = exportTerrainCsgCache();
    expect(saveData.entries).toHaveLength(1);
    expect(saveData.entries[0].key).toBe(key);
  });

  it('round-trips cached geometry', () => {
    clearTerrainCsgCache();
    const key = 'tile:1:2:step:4:zone@signature;';

    setCachedTerrainCsg(key, {
      position: new Float32Array([1, 2, 3]),
      uv: new Float32Array([0, 1]),
      normal: new Float32Array([0, 1, 0]),
    });

    const saveData = exportTerrainCsgCache();
    expect(saveData.entries).toHaveLength(1);

    clearTerrainCsgCache();
    expect(getCachedTerrainCsg(key)).toBeUndefined();

    importTerrainCsgCache(saveData);
    expect(Array.from(getCachedTerrainCsg(key)?.position ?? [])).toEqual([1, 2, 3]);
    expect(Array.from(getCachedTerrainCsg(key)?.uv ?? [])).toEqual([0, 1]);
  });
});
