import type * as THREE from 'three';
import type { Position } from 'geojson';
import { Worker } from 'node:worker_threads';
import { store } from './game';
import type { ConstructionTerrainBrush } from './constructionTerrain';
import { createConstructionTerrainBrushes, createTunnelTerrainBrushes } from './constructionTerrain';
import { SerializedCsgBrush, SerializedTerrainCsgResult } from './terrainCsg';
import {
  getCachedTerrainCsg,
  pruneCachedTerrainCsg,
  setCachedTerrainCsg,
} from './terrainCsgCache';
import { createTerrainCsgKey } from './terrainCsgKey';
import { createTerrainNeighborEdges } from './terrainMesh';
import { getTerrainTileSize, getTileBounds, getTileMatrix } from './terrainTiles';
import { heightmapSize, type HeightmapType } from './terrain';
import type {
  TerrainCsgServerWorkerJob,
  TerrainCsgServerWorkerMessage,
} from './terrainCsgServerWorker';

export type ServerTerrainCsgResult = {
  key: string;
  result: SerializedTerrainCsgResult;
  durationMs?: number;
};

const publishedBrushSignatures = new Map<string, string>();
const inflight = new Map<string, Promise<ServerTerrainCsgResult | null>>();

type PendingTerrainCsgJob = {
  key: string;
  resolve: (result: ServerTerrainCsgResult | null) => void;
};

let csgWorker: Worker | undefined;
let nextWorkerJobId = 1;
let activeWorkerJobId: number | null = null;
const queuedWorkerJobs: TerrainCsgServerWorkerJob[] = [];
const pendingWorkerJobs = new Map<number, PendingTerrainCsgJob>();

function failWorker(error: unknown) {
  console.error('Terrain CSG worker error:', error);
  for (const pending of pendingWorkerJobs.values()) pending.resolve(null);
  pendingWorkerJobs.clear();
  queuedWorkerJobs.length = 0;
  activeWorkerJobId = null;
  const worker = csgWorker;
  csgWorker = undefined;
  if (worker) void worker.terminate();
}

function dispatchWorkerJobs() {
  if (activeWorkerJobId !== null) return;
  const job = queuedWorkerJobs.shift();
  if (!job) return;

  if (!csgWorker) {
    const worker = new Worker(new URL('./terrainCsgServerWorkerBootstrap.mjs', import.meta.url));
    worker.on('message', (message: TerrainCsgServerWorkerMessage) => {
      if (typeof message?.id !== 'number') return;
      const pending = pendingWorkerJobs.get(message.id);
      if (!pending) return;
      pendingWorkerJobs.delete(message.id);
      activeWorkerJobId = null;

      if (message.error || message.skipped || !message.result) {
        if (message.error) console.error('Failed to evaluate terrain CSG:', message.error);
        pending.resolve(null);
      } else {
        setCachedTerrainCsg(pending.key, message.result);
        pending.resolve({
          key: pending.key,
          result: message.result,
          durationMs: message.durationMs,
        });
      }
      dispatchWorkerJobs();
    });
    worker.on('error', failWorker);
    worker.on('exit', code => {
      if (csgWorker !== worker) return;
      csgWorker = undefined;
      if (code !== 0) failWorker(new Error(`worker exited with code ${code}`));
    });
    csgWorker = worker;
  }

  activeWorkerJobId = job.id;
  csgWorker.postMessage(job);
}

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

function serializeHeightmap(heightmap: HeightmapType) {
  const values = new Float32Array(heightmapSize * heightmapSize);
  for (let y = 0; y < heightmapSize; y++) {
    for (let x = 0; x < heightmapSize; x++) {
      const value = heightmap[y]?.[x];
      values[y * heightmapSize + x] = value === null || value === undefined ? NaN : value;
    }
  }
  return values;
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
  const edges = createTerrainNeighborEdges(eastHeightmap, southHeightmap, southeastHeightmap);
  const brushPayloads = tileBrushes.map(serializeBrush);

  const promise = new Promise<ServerTerrainCsgResult | null>(resolve => {
    const id = nextWorkerJobId++;
    pendingWorkerJobs.set(id, { key, resolve });
    queuedWorkerJobs.push({
      id,
      key,
      heightmap: serializeHeightmap(heightmap),
      heightmapSize,
      terrainSize,
      inverseMatrix,
      brushes: brushPayloads,
      step,
      edges,
    });
    dispatchWorkerJobs();
  });

  inflight.set(key, promise);
  void promise.finally(() => inflight.delete(key));
  return promise;
}
