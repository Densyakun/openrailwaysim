import fs from 'node:fs';
import path from 'node:path';
import { generateTracksFromFeatureCollections } from '../lib/featureCollectionTracks';
import { deserialize, trackTypeId } from '../lib/game';
import { getCoordinateFromRelativePosition } from '../lib/gis';
import { fetchHeightmap, merc, terrainZoom } from '../lib/terrain';
import type { HeightmapType } from '../lib/terrain';
import { getPosition } from '../lib/tracks';
import type { SerializableTrack } from '../lib/tracks';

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
};

const savePath = path.resolve(process.argv[2] ?? '../openrailwaysim-saves/yamanote.json');
const terrainCacheDirectory = path.resolve('scripts/.terrain-cache');
const save = JSON.parse(fs.readFileSync(savePath, 'utf8')) as SaveData;
const originCoordinate = save.originCoordinate;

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

async function main() {
  const planarResult = generateTracksFromFeatureCollections(save.featureCollections, {
    originCoordinate,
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

  fs.writeFileSync(savePath, JSON.stringify(save));
  console.log(`save: ${savePath}`);
  console.log(`features: ${result.featureCount}, chains: ${result.chainCount}, closed: ${result.closedChainCount}`);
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
