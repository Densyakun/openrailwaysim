import fs from 'node:fs';
import path from 'node:path';
import { generateTracksFromFeatureCollections } from '../lib/featureCollectionTracks';
import { deserialize, trackTypeId } from '../lib/game';
import { getCoordinateFromRelativePosition } from '../lib/gis';
import { fetchHeightmap, merc, terrainZoom } from '../lib/terrain';
import type { HeightmapType } from '../lib/terrain';
import { getPosition } from '../lib/tracks';
import type { SerializableTrack } from '../lib/tracks';
import { fetchSaveSourceJson, isHttpUrl, resolveSaveSource } from '../lib/saveSource';
import {
  loadAlignmentAnnotationsFromJson,
  normalizeAlignmentAnnotations,
  type AlignmentAnnotation,
} from '../lib/alignmentAnnotations';

type TerrainMap = {
  [tileY: string]: {
    [tileX: string]: HeightmapType;
  };
};

type SaveData = {
  originCoordinate: [number, number];
  featureCollections: Parameters<typeof generateTracksFromFeatureCollections>[0];
  terrains?: TerrainMap;
  tracks: unknown;
  switches?: unknown;
  platforms?: unknown;
  diagrams?: unknown;
  trains?: unknown;
  trainGroups?: unknown;
  constructionZones?: unknown;
  tunnels?: unknown;
  terrainCsgCache?: unknown;
  alignmentAnnotations?: unknown;
  includes?: string[];
};

const rawArguments = process.argv.slice(2);
let saveArgument: string | undefined;
let annotationsArgument: string | undefined;
for (let index = 0; index < rawArguments.length; index++) {
  const argument = rawArguments[index];
  if (argument.startsWith('--annotations=')) {
    annotationsArgument = argument.slice('--annotations='.length);
  } else if (argument === '--annotations') {
    annotationsArgument = rawArguments[++index];
  } else if (!saveArgument) {
    saveArgument = argument;
  }
}
const savePath = path.resolve(saveArgument ?? '../openrailwaysim-saves/yamanote.json');
let externalAnnotations: AlignmentAnnotation[] | undefined;
if (annotationsArgument) {
  externalAnnotations = loadAlignmentAnnotationsFromJson(
    fs.readFileSync(path.resolve(annotationsArgument), 'utf8'),
  );
}
const terrainCacheDirectory = path.resolve('scripts/.terrain-cache');
let save: SaveData;
let originCoordinate: [number, number];

function hasHeightData(heightmap: unknown): heightmap is HeightmapType {
  return Array.isArray(heightmap)
    && heightmap.some(row => Array.isArray(row)
      && row.some(value => typeof value === 'number' && Number.isFinite(value)));
}

function collectTerrainTiles(
  trackIds: string[],
  tracks: { [id: string]: SerializableTrack },
) {
  const tiles = new Map<string, { x: number; y: number }>();
  trackIds.forEach(trackId => {
    const rawTrack = tracks[trackId];
    if (!rawTrack) return;
    const track = deserialize(trackTypeId, rawTrack);
    const sampleCount = Math.max(1, Math.ceil(rawTrack.length / 10));
    for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex++) {
      const position = getPosition(track, rawTrack.length * sampleIndex / sampleCount);
      const coordinate = getCoordinateFromRelativePosition(position, originCoordinate);
      const [px, py] = merc.px(coordinate as [number, number], terrainZoom) as [number, number];
      const x = Math.floor(px / 256);
      const y = Math.floor(py / 256);
      tiles.set(`${x}_${y}`, { x, y });
    }
  });
  return tiles;
}

async function importMissingTerrainTiles(
  tiles: Map<string, { x: number; y: number }>,
  terrains: TerrainMap,
) {
  const missing = [...tiles.values()]
    .filter(tile => !hasHeightData(terrains[tile.y]?.[tile.x]));
  let cursor = 0;
  let loaded = 0;
  const failed: string[] = [];

  const worker = async () => {
    while (cursor < missing.length) {
      const tile = missing[cursor++];
      const cacheFile = path.join(terrainCacheDirectory, `${tile.x}_${tile.y}.json`);
      let heightmap: unknown;
      if (fs.existsSync(cacheFile)) {
        try {
          heightmap = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        } catch {
          heightmap = undefined;
        }
      }
      if (!hasHeightData(heightmap)) {
        heightmap = await fetchHeightmap(tile.x, tile.y);
        if (hasHeightData(heightmap)) {
          fs.mkdirSync(terrainCacheDirectory, { recursive: true });
          fs.writeFileSync(cacheFile, JSON.stringify(heightmap), 'utf8');
        }
      }
      if (hasHeightData(heightmap)) {
        if (!terrains[tile.y]) terrains[tile.y] = {};
        terrains[tile.y][tile.x] = heightmap;
        loaded++;
      } else {
        failed.push(`${tile.x}_${tile.y}`);
      }
    }
  };

  await Promise.all(Array.from({ length: 6 }, () => worker()));
  return { total: tiles.size, missing: missing.length, loaded, failed };
}

function sanitizeFileName(value: string) {
  const sanitized = value.replace(/[\\/:*?"<>|]/g, '_');
  return sanitized.slice(0, 120) || 'data';
}

function toIncludePath(targetPath: string, baseDirectory: string) {
  const relative = path.relative(baseDirectory, targetPath).split(path.sep).join('/');
  if (!relative) return targetPath;
  return relative.startsWith('.') ? relative : `./${relative}`;
}

function resolveLocalReference(reference: string, base: string) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) return reference;
  if (isHttpUrl(base))
    return new URL(reference, base).toString();
  return path.resolve(path.dirname(base), reference);
}

async function loadResolvedSave() {
  const resolved = await resolveSaveSource(
    savePath,
    async source => {
      if (isHttpUrl(source)) return fetchSaveSourceJson(source);
      return JSON.parse(await fs.promises.readFile(source, 'utf8'));
    },
    { resolveReference: resolveLocalReference },
  );
  return resolved.data as SaveData;
}

function writeExternalSaveAssets(saveData: SaveData) {
  const saveDirectory = path.dirname(savePath);
  const saveStem = path.basename(savePath, '.json');
  const terrainPath = path.join(saveDirectory, 'terrains', `${saveStem}.json`);
  const featureCollectionDirectory = path.join(
    saveDirectory,
    'featureCollections',
    saveStem,
  );
  fs.mkdirSync(path.dirname(terrainPath), { recursive: true });
  fs.mkdirSync(featureCollectionDirectory, { recursive: true });

  const terrainData = saveData.terrains ?? {};
  fs.writeFileSync(terrainPath, JSON.stringify({ terrains: terrainData }), 'utf8');
  const generatedPaths = new Set([path.resolve(terrainPath)]);
  const newIncludes = [toIncludePath(terrainPath, saveDirectory)];

  Object.keys(saveData.featureCollections)
    .sort()
    .forEach(collectionId => {
      const filePath = path.join(
        featureCollectionDirectory,
        `${sanitizeFileName(collectionId)}.json`,
      );
      fs.writeFileSync(
        filePath,
        JSON.stringify({
          featureCollections: {
            [collectionId]: saveData.featureCollections[collectionId],
          },
        }),
        'utf8',
      );
      generatedPaths.add(path.resolve(filePath));
      newIncludes.push(toIncludePath(filePath, saveDirectory));
    });

  const preservedIncludes: string[] = [];
  (saveData.includes ?? []).forEach(include => {
    if (isHttpUrl(include)) {
      preservedIncludes.push(include);
      return;
    }
    if (!path.isAbsolute(include)) {
      const normalized = toIncludePath(path.resolve(saveDirectory, include), saveDirectory);
      if (!generatedPaths.has(path.resolve(saveDirectory, include)))
        preservedIncludes.push(normalized);
      return;
    }
    if (!generatedPaths.has(path.resolve(include)))
      preservedIncludes.push(toIncludePath(include, saveDirectory));
  });

  saveData.includes = [...new Set([...preservedIncludes, ...newIncludes])];
  delete (saveData as unknown as Record<string, unknown>).terrains;
  delete (saveData as unknown as Record<string, unknown>).featureCollections;
  return terrainPath;
}

async function main() {
  save = await loadResolvedSave();
  originCoordinate = save.originCoordinate;
  const alignmentAnnotations = externalAnnotations
    ?? normalizeAlignmentAnnotations(save.alignmentAnnotations);
  if (alignmentAnnotations.length || externalAnnotations)
    save.alignmentAnnotations = alignmentAnnotations;
  const planarResult = generateTracksFromFeatureCollections(save.featureCollections, {
    originCoordinate,
    alignmentAnnotations,
  });
  if (!save.terrains) save.terrains = {};
  const tiles = collectTerrainTiles(planarResult.trackIds, planarResult.tracks);
  const terrainImport = await importMissingTerrainTiles(tiles, save.terrains);
  console.log(
    `terrain: total ${terrainImport.total}, missing ${terrainImport.missing}, `
    + `imported ${terrainImport.loaded}, failed ${terrainImport.failed.length}`,
  );
  if (terrainImport.failed.length)
    console.log(`terrain failed tiles: ${terrainImport.failed.join(', ')}`);

  const result = generateTracksFromFeatureCollections(save.featureCollections, {
    originCoordinate,
    terrains: save.terrains,
    alignmentAnnotations,
  });

  save.tracks = result.tracks;
  save.switches = result.switches;
  save.platforms = {};
  save.diagrams = {};
  save.trains = {};
  save.trainGroups = {};
  save.constructionZones = {};
  save.tunnels = {};
  delete save.terrainCsgCache;

  const featureCollectionCount = Object.keys(save.featureCollections).length;
  writeExternalSaveAssets(save);
  fs.writeFileSync(savePath, JSON.stringify(save));
  console.log(`save: ${savePath}`);
  console.log(`external terrain: terrains/${path.basename(savePath, '.json')}.json`);
  console.log(
    `external featureCollections: featureCollections/${path.basename(savePath, '.json')}/`
    + ` (${featureCollectionCount} files)`,
  );
  console.log(`includes: ${save.includes?.length ?? 0}`);
  console.log(`features: ${result.featureCount}, chains: ${result.chainCount}, closed: ${result.closedChainCount}`);
  console.log(`alignment annotations: ${alignmentAnnotations.length}`);
  console.log(`tracks: ${result.trackIds.length}, switches: ${result.switchCount}`);
  result.gaugeBoundaries.forEach(boundary => {
    console.log(
      `gauge boundary: ${boundary.coordinate[0].toFixed(6)}, ${boundary.coordinate[1].toFixed(6)} `
      + `${boundary.gauges[0]}mm <-> ${boundary.gauges[1]}mm `
      + `(${boundary.featureIds[0]} / ${boundary.featureIds[1]})`
    );
  });
  console.log(`wrote ${fs.statSync(savePath).size} bytes`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
