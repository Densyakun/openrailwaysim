import { parentPort } from 'node:worker_threads';
import { evaluateTerrainCsg, SerializedCsgBrush, SerializedTerrainCsgResult } from './terrainCsg';
import { HeightmapType } from './terrain';
import { TerrainNeighborEdges } from './terrainMesh';

export type TerrainCsgServerWorkerJob = {
  id: number;
  key: string;
  heightmap: Float32Array;
  heightmapSize: number;
  terrainSize: number;
  inverseMatrix: number[];
  brushes: SerializedCsgBrush[];
  step: number;
  edges: TerrainNeighborEdges;
};

export type TerrainCsgServerWorkerMessage = {
  id: number;
  key: string;
  skipped?: boolean;
  error?: string;
  durationMs?: number;
  result?: SerializedTerrainCsgResult;
};

function deserializeHeightmap(values: Float32Array, size: number): HeightmapType {
  const heightmap: HeightmapType = [];
  for (let y = 0; y < size; y++) {
    const row: (number | null)[] = [];
    for (let x = 0; x < size; x++) {
      const value = values[y * size + x];
      row.push(Number.isNaN(value) ? null : value);
    }
    heightmap.push(row);
  }
  return heightmap;
}

parentPort?.on('message', (job: TerrainCsgServerWorkerJob) => {
  const startedAt = performance.now();
  try {
    const heightmap = deserializeHeightmap(job.heightmap, job.heightmapSize);
    const result = evaluateTerrainCsg(
      heightmap,
      job.terrainSize,
      job.inverseMatrix,
      job.brushes,
      job.step,
      job.edges,
    );
    const durationMs = performance.now() - startedAt;

    if (!result) {
      const message: TerrainCsgServerWorkerMessage = {
        id: job.id,
        key: job.key,
        skipped: true,
        durationMs,
      };
      parentPort?.postMessage(message);
      return;
    }

    const message: TerrainCsgServerWorkerMessage = {
      id: job.id,
      key: job.key,
      durationMs,
      result,
    };
    parentPort?.postMessage(message, [
      result.position.buffer,
      result.uv.buffer,
      result.normal.buffer,
    ]);
  } catch (error) {
    const message: TerrainCsgServerWorkerMessage = {
      id: job.id,
      key: job.key,
      error: error instanceof Error ? error.message : String(error),
      durationMs: performance.now() - startedAt,
    };
    parentPort?.postMessage(message);
  }
});
