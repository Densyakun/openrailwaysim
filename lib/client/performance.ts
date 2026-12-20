import { proxy } from 'valtio';

export type PerformanceSection = {
  name: string;
  perFrameMs: number;
  avgCallMs: number;
  maxCallMs: number;
  callsPerSecond: number;
};

export const performanceState = proxy<{
  fps: number;
  frameIntervalMs: number;
  triangles: number;
  drawCalls: number;
  geometries: number;
  textures: number;
  longTaskMsPerSecond: number;
  detailOpen: boolean;
  sections: PerformanceSection[];
}>({
  fps: 0,
  frameIntervalMs: 0,
  triangles: 0,
  drawCalls: 0,
  geometries: 0,
  textures: 0,
  longTaskMsPerSecond: 0,
  detailOpen: false,
  sections: [],
});

type SectionAccumulator = {
  totalMs: number;
  maxMs: number;
  calls: number;
};

type RendererInfoSource = {
  info: {
    render: { triangles: number; calls: number };
    memory: { geometries: number; textures: number };
  };
};

const accumulators = new Map<string, SectionAccumulator>();
let frameCount = 0;
let frameIntervalTotalMs = 0;
let lastPublishTime = 0;
let longTaskTotalMs = 0;
let longTaskObserver: PerformanceObserver | undefined;
let rendererSource: RendererInfoSource | undefined;

function nowMs() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function measurePerformance<T>(name: string, callback: () => T): T {
  if (!performanceState.detailOpen) return callback();

  const startedAt = nowMs();
  try {
    return callback();
  } finally {
    recordPerformance(name, nowMs() - startedAt);
  }
}

export function recordPerformance(name: string, durationMs: number) {
  if (!performanceState.detailOpen || !Number.isFinite(durationMs) || durationMs < 0) return;

  let accumulator = accumulators.get(name);
  if (!accumulator) {
    accumulator = { totalMs: 0, maxMs: 0, calls: 0 };
    accumulators.set(name, accumulator);
  }
  accumulator.totalMs += durationMs;
  accumulator.maxMs = Math.max(accumulator.maxMs, durationMs);
  accumulator.calls += 1;
}

export function recordFrame(deltaSeconds: number, renderer?: RendererInfoSource) {
  if (renderer) rendererSource = renderer;
  frameCount += 1;
  if (Number.isFinite(deltaSeconds) && deltaSeconds > 0)
    frameIntervalTotalMs += deltaSeconds * 1000;
}

export function startPerformanceObserver() {
  if (longTaskObserver || typeof PerformanceObserver === 'undefined') return;

  try {
    longTaskObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries())
        longTaskTotalMs += entry.duration;
    });
    longTaskObserver.observe({ entryTypes: ['longtask'] });
  } catch {
    longTaskObserver = undefined;
  }
}

export function publishPerformance() {
  const now = nowMs();
  if (lastPublishTime === 0) {
    lastPublishTime = now;
    return;
  }

  const elapsedMs = Math.max(1, now - lastPublishTime);
  const elapsedSeconds = elapsedMs / 1000;
  const frames = frameCount;

  performanceState.fps = frames / elapsedSeconds;
  performanceState.frameIntervalMs = frames > 0 ? frameIntervalTotalMs / frames : 0;

  const renderInfo = rendererSource?.info;
  if (renderInfo) {
    performanceState.triangles = renderInfo.render.triangles;
    performanceState.drawCalls = renderInfo.render.calls;
    performanceState.geometries = renderInfo.memory.geometries;
    performanceState.textures = renderInfo.memory.textures;
  }

  performanceState.longTaskMsPerSecond = longTaskTotalMs / elapsedSeconds;

  if (performanceState.detailOpen && frames > 0) {
    performanceState.sections = Array.from(accumulators.entries())
      .map(([name, accumulator]) => ({
        name,
        perFrameMs: accumulator.totalMs / frames,
        avgCallMs: accumulator.calls > 0 ? accumulator.totalMs / accumulator.calls : 0,
        maxCallMs: accumulator.maxMs,
        callsPerSecond: accumulator.calls / elapsedSeconds,
      }))
      .sort((a, b) => b.perFrameMs - a.perFrameMs);
  } else if (!performanceState.detailOpen) {
    performanceState.sections = [];
  }

  frameCount = 0;
  frameIntervalTotalMs = 0;
  longTaskTotalMs = 0;
  accumulators.clear();
  lastPublishTime = now;
}

export function resetPerformanceStats() {
  frameCount = 0;
  frameIntervalTotalMs = 0;
  longTaskTotalMs = 0;
  accumulators.clear();
}
