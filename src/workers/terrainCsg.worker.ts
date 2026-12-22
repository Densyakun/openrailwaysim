/// <reference lib="webworker" />
import { HeightmapType } from '../../lib/terrain';
import { evaluateTerrainCsg, SerializedCsgBrush } from '../../lib/terrainCsg';

type BrushMessage = {
  type: 'updateBrushes';
  revision: number;
  brushes: { zoneId: string; cut?: SerializedCsgBrush['cut']; fill?: SerializedCsgBrush['fill'] }[];
  removeIds: string[];
};

type JobMessage = {
  type: 'job';
  id: number;
  revision: number;
  heightmap: Float32Array;
  eastEdge: Float32Array;
  southEdge: Float32Array;
  southeastCorner: number;
  heightmapSize: number;
  terrainSize: number;
  step: number;
  inverseMatrix: number[];
  brushIds: string[];
};

type WorkerMessage = BrushMessage | JobMessage;

let revision = -1;
const brushes = new Map<string, SerializedCsgBrush>();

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

self.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const message = event.data;

  if (message.type === 'updateBrushes') {
    revision = message.revision;
    for (const zoneId of message.removeIds) brushes.delete(zoneId);
    for (const brush of message.brushes) {
      brushes.set(brush.zoneId, { cut: brush.cut, fill: brush.fill });
    }
    return;
  }

  if (message.type === 'job') {
    if (message.revision !== revision) {
      self.postMessage({ type: 'result', id: message.id, revision: message.revision, skipped: true });
      return;
    }

    try {
      const startedAt = performance.now();
      const heightmap = deserializeHeightmap(message.heightmap, message.heightmapSize);
      const selected = message.brushIds
        .map(id => brushes.get(id))
        .filter((brush): brush is SerializedCsgBrush => !!brush);

      const result = evaluateTerrainCsg(
        heightmap,
        message.terrainSize,
        message.inverseMatrix,
        selected,
        message.step,
        {
          east: message.eastEdge,
          south: message.southEdge,
          southeast: Number.isNaN(message.southeastCorner) ? undefined : message.southeastCorner,
        },
      );
      const durationMs = performance.now() - startedAt;

      if (!result) {
        self.postMessage({
          type: 'result',
          id: message.id,
          revision: message.revision,
          skipped: true,
          durationMs,
        });
        return;
      }

      self.postMessage(
        { type: 'result', id: message.id, revision: message.revision, durationMs, ...result },
        [result.position.buffer, result.uv.buffer, result.normal.buffer],
      );
    } catch (error) {
      self.postMessage({
        type: 'result',
        id: message.id,
        revision: message.revision,
        skipped: true,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
};
