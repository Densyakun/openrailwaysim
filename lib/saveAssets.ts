import crypto from 'crypto';
import path from 'path';
import type { ORSAppSaveDataType } from './save';
import type { FeatureCollection } from 'geojson';
import type { HeightmapType } from './terrain';

export type SaveDataWithExternalAssets = {
  terrains?: ORSAppSaveDataType["terrains"];
  featureCollections?: ORSAppSaveDataType["featureCollections"];
  includes?: string[];
};

export type SaveIncludeContainer = {
  includes?: string[];
};

export type SaveAssetWrite = {
  filePath: string;
  data: unknown;
};

function createContentHash(json: string) {
  return crypto.createHash('sha1').update(json, 'utf8').digest('hex').slice(0, 12);
}

function sanitizeFileName(value: string) {
  const sanitized = value.replace(/[\\/:*?"<>|]/g, '_');
  return sanitized.slice(0, 80) || 'data';
}

export function makeIncludesRelativeToSaveFile(
  saveData: SaveIncludeContainer,
  saveFilePath: string,
) {
  if (!saveData.includes) return;

  const directory = path.dirname(saveFilePath);
  saveData.includes = saveData.includes.map(include => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(include) || !path.isAbsolute(include))
      return include;

    const relative = path.relative(directory, include).split(path.sep).join('/');
    if (!relative) return include;

    return relative.startsWith('.') ? relative : `./${relative}`;
  });
}

export function externalizeSaveAssets(
  saveData: SaveDataWithExternalAssets,
  saveFilePath: string,
): SaveAssetWrite[] {
  const saveDirectory = path.dirname(saveFilePath);
  const saveStem = path.basename(saveFilePath, '.json');
  const dataDirectory = path.join(saveDirectory, `${saveStem}.data`);
  const writes: SaveAssetWrite[] = [];
  const includes = Array.isArray(saveData.includes)
    ? [...saveData.includes]
    : [];

  const terrainEntries = saveData.terrains as
    | { [tileY: string]: { [tileX: string]: HeightmapType } }
    | undefined;
  if (terrainEntries && Object.keys(terrainEntries).length) {
    const payload = { terrains: terrainEntries };
    const json = JSON.stringify(payload);
    const filePath = path.join(dataDirectory, `terrain.${createContentHash(json)}.json`);
    writes.push({ filePath, data: payload });
    includes.push(filePath);
  }
  delete (saveData as unknown as Record<string, unknown>).terrains;

  const featureCollections = saveData.featureCollections as
    | { [key: string]: { value: FeatureCollection } }
    | undefined;
  if (featureCollections && Object.keys(featureCollections).length) {
    Object.entries(featureCollections).forEach(([collectionId, collection]) => {
      const payload = {
        featureCollections: {
          [collectionId]: collection,
        },
      };
      const json = JSON.stringify(payload);
      const filePath = path.join(
        dataDirectory,
        'featureCollections',
        `${sanitizeFileName(collectionId)}.${createContentHash(json)}.json`,
      );
      writes.push({ filePath, data: payload });
      includes.push(filePath);
    });
  }
  delete (saveData as unknown as Record<string, unknown>).featureCollections;

  if (includes.length) saveData.includes = includes;
  else delete saveData.includes;
  return writes;
}
