import type * as THREE from 'three';
import type { Position } from 'geojson';
import { store } from './game';
import type { ConstructionTerrainBrush } from './constructionTerrain';
import { createConstructionTerrainBrushes, createTunnelTerrainBrushes } from './constructionTerrain';
import { evaluateTerrainCsg, SerializedCsgBrush, SerializedTerrainCsgResult } from './terrainCsg';
import {
  getCachedTerrainCsg,
  pruneCachedTerrainCsg,
  setCachedTerrainCsg,
} from './terrainCsgCache';
import { createTerrainCsgKey } from './terrainCsgKey';
import { createTerrainNeighborEdges } from './terrainMesh';
import { getTerrainTileSize, getTileBounds, getTileMatrix } from './terrainTiles';
import type { HeightmapType } from './terrain';

export type ServerTerrainCsgResult = {
  key: string;
  result: SerializedTerrainCsgResult;
  durationMs?: number;
};

const publishedBrushSignatures = new Map<string, string>();
const inflight = new Map<string, Promise<ServerTerrainCsgResult | null>>();

function serializeGeometry(geometry: THREE.BufferGeometry): SerializedCsgBrush['cut'] {
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  return {
    position: new Float32Array(position.array as ArrayLike<number>),
    uv: uv
      ? new Float32Array(uv.array as ArrayLike<number>)
      : new Float32Array(position.count * 2),
  };
}

function serializeBrush(brush: ConstructionTerrainBrush): SerializedCsgBrush {
  return {
    cut: brush.cut ? serializeGeometry(brush.cut) : undefined,
    fill: brush.fill ? serializeGeometry(brush.fill) : undefined,
  };
}

function collectBrushes() {
  const data = store.data;
  return [
    ...createConstructionTerrainBrushes(
      data.constructionZones,
      data.tracks as never,
      data.originCoordinate as Position,
      data.terrains as never,
    ),
    ...createTunnelTerrainBrushes(data.tunnels, data.tracks as never),
  ];
}

function cloneHeightmap(heightmap: HeightmapType): HeightmapType {
  return heightmap.map(row => (Array.isArray(row) ? [...row] : row));
}

function pruneZoneCache(zoneId: string, signature?: string) {
  const needle = signature === undefined ? `${zoneId}@` : `${zoneId}@${signature};`;
  pruneCachedTerrainCsg(key => key.includes(needle));
}

/**
 * 造成・トンネルの変更に合わせてサーバーのキャッシュから古い署名のエントリを削除する。
 */
export function syncServerTerrainCsgBrushes() {
  let brushes: ConstructionTerrainBrush[];
  try {
    brushes = collectBrushes();
  } catch (error) {
    console.error('Failed to build terrain CSG brushes:', error);
    return;
  }

  const nextSignatures = new Map(brushes.map(brush => [brush.zoneId, brush.signature]));

  for (const [zoneId, signature] of nextSignatures) {
    const previous = publishedBrushSignatures.get(zoneId);
    if (previous !== undefined && previous !== signature)
      pruneZoneCache(zoneId, previous);
  }

  for (const zoneId of publishedBrushSignatures.keys()) {
    if (!nextSignatures.has(zoneId))
      pruneZoneCache(zoneId);
  }

  publishedBrushSignatures.clear();
  for (const [zoneId, signature] of nextSignatures)
    publishedBrushSignatures.set(zoneId, signature);
}

export function resetTerrainCsgServerState() {
  publishedBrushSignatures.clear();
  // 読み込んだキャッシュに対して、次回変更時に古い署名を破棄できるよう現在の署名を記録する
  syncServerTerrainCsgBrushes();
}

export function requestTerrainCsgOnServer(
  tileX: number,
  tileY: number,
  step: number,
): Promise<ServerTerrainCsgResult | null> {
  if (
    !Number.isInteger(tileX)
    || !Number.isInteger(tileY)
    || !Number.isInteger(step)
    || step < 1
  ) {
    return Promise.resolve(null);
  }

  const data = store.data;
  const heightmap = data.terrains[tileY]?.[tileX];
  if (!heightmap) return Promise.resolve(null);

  const eastHeightmap = data.terrains[tileY]?.[tileX + 1];
  const southHeightmap = data.terrains[tileY + 1]?.[tileX];
  const southeastHeightmap = data.terrains[tileY + 1]?.[tileX + 1];

  const bounds = getTileBounds(tileX, tileY, data.originCoordinate);
  const tileBrushes = collectBrushes().filter(brush => brush.bounds.intersectsBox(bounds));
  if (tileBrushes.length === 0) return Promise.resolve(null);

  const brushRefs = tileBrushes.map(brush => ({
    id: brush.zoneId,
    signature: brush.signature,
  }));

  const key = createTerrainCsgKey({
    tileX,
    tileY,
    heightmap,
    eastHeightmap,
    southHeightmap,
    southeastHeightmap,
    step,
    brushes: brushRefs,
  });

  const cached = getCachedTerrainCsg(key);
  if (cached) return Promise.resolve({ key, result: cached });

  const existing = inflight.get(key);
  if (existing) return existing;

  const terrainSize = getTerrainTileSize(tileY);
  const inverseMatrix = getTileMatrix(tileX, tileY, data.originCoordinate).invert().elements.slice();
  const heightmapSnapshot = cloneHeightmap(heightmap);
  const edges = createTerrainNeighborEdges(eastHeightmap, southHeightmap, southeastHeightmap);
  const brushPayloads = tileBrushes.map(serializeBrush);

  const promise = new Promise<ServerTerrainCsgResult | null>(resolve => {
    setTimeout(() => {
      try {
        const startedAt = performance.now();
        const result = evaluateTerrainCsg(
          heightmapSnapshot,
          terrainSize,
          inverseMatrix,
          brushPayloads,
          step,
          edges,
        );
        const durationMs = performance.now() - startedAt;
        if (!result) {
          resolve(null);
          return;
        }

        setCachedTerrainCsg(key, result);
        resolve({ key, result, durationMs });
      } catch (error) {
        console.error('Failed to evaluate terrain CSG:', error);
        resolve(null);
      }
    }, 0);
  });

  inflight.set(key, promise);
  void promise.finally(() => inflight.delete(key));
  return promise;
}
