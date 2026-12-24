import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { externalizeSaveAssets } from '@/lib/saveAssets';
import type { ORSAppSaveDataType } from '@/lib/save';
import type { HeightmapType } from '@/lib/terrain';

function createSaveData(overrides: Partial<ORSAppSaveDataType> = {}): ORSAppSaveDataType {
  return {
    originCoordinate: [139.7, 35.691],
    terrains: {},
    featureCollections: {},
    tracks: {},
    switches: {},
    trainFormats: {},
    trains: {},
    trainGroups: {},
    oneHandleMasterControllerUIConfigs: {},
    nowDate: 0,
    diagrams: {},
    constructionZones: {},
    tunnels: {},
    platforms: {},
    worldModels: {},
    ...overrides,
  };
}

describe('externalizeSaveAssets', () => {
  it('writes terrain and each feature collection separately and references them', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ors-save-assets-'));
    const savePath = path.join(directory, 'sample.json');
    const heightmap = [[1, 2], [3, 4]] as unknown as HeightmapType;
    const saveData = createSaveData({
      terrains: { 100: { 200: heightmap } },
      featureCollections: {
        areaA: { value: { type: 'FeatureCollection', features: [] } },
        areaB: { value: { type: 'FeatureCollection', features: [] } },
      },
    }) as ORSAppSaveDataType & { includes?: string[] };
    saveData.includes = [path.join(directory, 'shared.json')];

    const writes = externalizeSaveAssets(saveData, savePath);

    expect(saveData.terrains).toBeUndefined();
    expect(saveData.featureCollections).toBeUndefined();
    expect(writes.length).toBe(3);
    expect(writes.some(write =>
      write.filePath.includes(`${path.sep}sample.data${path.sep}terrain.`)
    )).toBe(true);
    expect(writes.some(write =>
      write.filePath.includes(`${path.sep}sample.data${path.sep}featureCollections${path.sep}areaA.`)
    )).toBe(true);
    expect(writes.some(write =>
      write.filePath.includes(`${path.sep}sample.data${path.sep}featureCollections${path.sep}areaB.`)
    )).toBe(true);
    expect(saveData.includes).toHaveLength(4);
    expect(saveData.includes?.[0]).toBe(path.join(directory, 'shared.json'));
    expect(writes.find(write => write.filePath.includes('terrain.'))?.data)
      .toEqual({ terrains: { 100: { 200: heightmap } } });
    expect(writes.find(write => write.filePath.includes('areaA.'))?.data)
      .toEqual({
        featureCollections: {
          areaA: { value: { type: 'FeatureCollection', features: [] } },
        },
      });
  });
});
