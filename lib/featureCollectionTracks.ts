import type { Feature, FeatureCollection, LineString, Position } from 'geojson';
import { createAlignmentFromLineString } from './osmAlignment';
import type { SerializableTrack, Switch, TrackModel } from './tracks';

export type FeatureCollectionsMap = {
  [key: string]: { value: FeatureCollection };
};

export type GenerateTracksFromFeatureCollectionsOptions = {
  originCoordinate: Position;
  featureCollectionIds?: readonly string[];
  defaultGaugeMm?: number;
  defaultDesignSpeedKmh?: number;
};

export type GaugeBoundary = {
  coordinate: Position;
  gauges: [number, number];
  featureIds: [string, string];
};

export type GenerateTracksFromFeatureCollectionsResult = {
  tracks: { [id: string]: SerializableTrack };
  switches: { [id: string]: Switch };
  trackIds: string[];
  featureCount: number;
  chainCount: number;
  closedChainCount: number;
  switchCount: number;
  gaugeBoundaries: GaugeBoundary[];
};

type SourceFeature = {
  collectionId: string;
  featureIndex: number;
  partIndex: number;
  coordinates: Position[];
  properties: Record<string, unknown>;
};

type TJunctionSplit = {
  segmentIndex: number;
  t: number;
  coordinate: Position;
};

type SourceEdge = {
  feature: SourceFeature;
  startNode: number;
  endNode: number;
  gauge: number;
};

type OrientedEdge = {
  edgeIndex: number;
  reversed: boolean;
};

type SourceChain = {
  edges: OrientedEdge[];
  closed: boolean;
  startNode: number;
  endNode: number;
};

type ChainEndpoint = {
  chainIndex: number;
  side: 'start' | 'end';
};

type NodeRef = {
  edgeIndex: number;
  side: 'start' | 'end';
};

const nodeCellSize = 0.00001;
const nodeToleranceMeters = 1;

function coordinateDistanceMeters(a: Position, b: Position) {
  const latitude = (a[1] + b[1]) * Math.PI / 360;
  const dx = (a[0] - b[0]) * 111320 * Math.cos(latitude);
  const dz = (a[1] - b[1]) * 110540;
  return Math.hypot(dx, dz);
}

function deduplicateCoordinates(coordinates: Position[]) {
  const result: Position[] = [];
  coordinates.forEach(coordinate => {
    const previous = result[result.length - 1];
    if (!previous || 0.001 < coordinateDistanceMeters(previous, coordinate))
      result.push(coordinate);
  });
  return result;
}

function createNodeStore() {
  const nodes: Position[] = [];
  const cells = new Map<string, number[]>();

  const getCellKey = (longitude: number, latitude: number) =>
    `${Math.floor(longitude / nodeCellSize)}:${Math.floor(latitude / nodeCellSize)}`;

  const getNodeIndex = (coordinate: Position) => {
    const cellX = Math.floor(coordinate[0] / nodeCellSize);
    const cellY = Math.floor(coordinate[1] / nodeCellSize);
    for (let x = cellX - 1; x <= cellX + 1; x++) {
      for (let y = cellY - 1; y <= cellY + 1; y++) {
        const bucket = cells.get(`${x}:${y}`);
        if (!bucket) continue;
        for (const nodeIndex of bucket) {
          if (coordinateDistanceMeters(nodes[nodeIndex], coordinate) <= nodeToleranceMeters)
            return nodeIndex;
        }
      }
    }

    const nodeIndex = nodes.length;
    nodes.push(coordinate);
    const key = getCellKey(coordinate[0], coordinate[1]);
    const bucket = cells.get(key);
    if (bucket) bucket.push(nodeIndex);
    else cells.set(key, [nodeIndex]);
    return nodeIndex;
  };

  return { getNodeIndex, nodes };
}

function isRailLineFeature(collectionId: string, feature: Feature) {
  if (feature.geometry.type !== 'LineString') return false;

  const properties = feature.properties ?? {};
  const railway = typeof properties.railway === 'string' ? properties.railway : '';
  if (railway === 'platform') return false;
  if (collectionId.startsWith('line-')) return true;
  return railway !== '';
}

function extractSourceFeatures(
  featureCollections: FeatureCollectionsMap,
  featureCollectionIds: readonly string[],
) {
  const features: SourceFeature[] = [];

  featureCollectionIds.forEach(collectionId => {
    const featureCollection = featureCollections[collectionId]?.value;
    if (!featureCollection) return;

    featureCollection.features.forEach((feature, featureIndex) => {
      if (!isRailLineFeature(collectionId, feature)) return;

      const coordinates = deduplicateCoordinates((feature.geometry as LineString).coordinates);
      if (coordinates.length < 2) return;

      features.push({
        collectionId,
        featureIndex,
        partIndex: 0,
        coordinates,
        properties: (feature.properties ?? {}) as Record<string, unknown>,
      });
    });
  });

  return features;
}

const tJunctionToleranceMeters = 1;
const tJunctionCellSize = 0.0002;

function findTJunctionSplits(features: SourceFeature[]) {
  const segmentsByCell = new Map<string, { featureIndex: number; segmentIndex: number }[]>();

  features.forEach((feature, featureIndex) => {
    for (let segmentIndex = 0; segmentIndex < feature.coordinates.length - 1; segmentIndex++) {
      const a = feature.coordinates[segmentIndex];
      const b = feature.coordinates[segmentIndex + 1];
      if (coordinateDistanceMeters(a, b) < 0.001) continue;
      const minX = Math.floor(Math.min(a[0], b[0]) / tJunctionCellSize);
      const maxX = Math.floor(Math.max(a[0], b[0]) / tJunctionCellSize);
      const minY = Math.floor(Math.min(a[1], b[1]) / tJunctionCellSize);
      const maxY = Math.floor(Math.max(a[1], b[1]) / tJunctionCellSize);
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          const key = `${x}:${y}`;
          const bucket = segmentsByCell.get(key);
          if (bucket) bucket.push({ featureIndex, segmentIndex });
          else segmentsByCell.set(key, [{ featureIndex, segmentIndex }]);
        }
      }
    }
  });

  const splits = new Map<number, TJunctionSplit[]>();

  const addSplit = (featureIndex: number, split: TJunctionSplit) => {
    const list = splits.get(featureIndex);
    if (list) list.push(split);
    else splits.set(featureIndex, [split]);
  };

  features.forEach((feature, featureIndex) => {
    [0, feature.coordinates.length - 1].forEach(endpointIndex => {
      const point = feature.coordinates[endpointIndex];
      const cellX = Math.floor(point[0] / tJunctionCellSize);
      const cellY = Math.floor(point[1] / tJunctionCellSize);
      const checked = new Set<string>();

      for (let x = cellX - 1; x <= cellX + 1; x++) {
        for (let y = cellY - 1; y <= cellY + 1; y++) {
          const bucket = segmentsByCell.get(`${x}:${y}`);
          if (!bucket) continue;
          for (const candidate of bucket) {
            if (candidate.featureIndex === featureIndex) continue;
            const key = `${candidate.featureIndex}:${candidate.segmentIndex}`;
            if (checked.has(key)) continue;
            checked.add(key);

            const target = features[candidate.featureIndex];
            const a = target.coordinates[candidate.segmentIndex];
            const b = target.coordinates[candidate.segmentIndex + 1];
            const kx = 111320 * Math.cos(point[1] * Math.PI / 180);
            const kz = 110540;
            const ax = (a[0] - point[0]) * kx;
            const az = (a[1] - point[1]) * kz;
            const bx = (b[0] - point[0]) * kx;
            const bz = (b[1] - point[1]) * kz;
            const dx = bx - ax;
            const dz = bz - az;
            const lengthSquared = dx * dx + dz * dz;
            if (lengthSquared < 1e-6) continue;
            const t = -(ax * dx + az * dz) / lengthSquared;
            if (t < 0 || 1 < t) continue;
            const projectedX = ax + dx * t;
            const projectedZ = az + dz * t;
            if (Math.hypot(projectedX, projectedZ) > tJunctionToleranceMeters) continue;

            const coordinate: Position = [
              a[0] + (b[0] - a[0]) * t,
              a[1] + (b[1] - a[1]) * t,
            ];
            addSplit(candidate.featureIndex, {
              segmentIndex: candidate.segmentIndex,
              t,
              coordinate,
            });
          }
        }
      }
    });
  });

  return splits;
}

function splitFeaturesAtSplits(features: SourceFeature[]) {
  const splitsByFeature = findTJunctionSplits(features);
  if (!splitsByFeature.size) return features;

  const result: SourceFeature[] = [];
  features.forEach((feature, featureIndex) => {
    const rawSplits = splitsByFeature.get(featureIndex);
    if (!rawSplits?.length) {
      result.push(feature);
      return;
    }

    const cumulativeDistances = [0];
    for (let index = 1; index < feature.coordinates.length; index++) {
      cumulativeDistances.push(
        cumulativeDistances[index - 1]
        + coordinateDistanceMeters(feature.coordinates[index - 1], feature.coordinates[index]),
      );
    }
    const totalLength = cumulativeDistances[cumulativeDistances.length - 1];
    const splits = rawSplits
      .map(split => ({
        distance: cumulativeDistances[split.segmentIndex]
          + coordinateDistanceMeters(
            feature.coordinates[split.segmentIndex],
            feature.coordinates[split.segmentIndex + 1],
          ) * split.t,
        coordinate: split.coordinate,
      }))
      .filter(split => 0.05 < split.distance && split.distance < totalLength - 0.05)
      .sort((a, b) => a.distance - b.distance)
      .filter((split, index, list) =>
        index === 0 || 0.05 < split.distance - list[index - 1].distance
      );

    if (!splits.length) {
      result.push(feature);
      return;
    }

    const expanded: Position[] = [feature.coordinates[0]];
    const splitIndexes = new Set<number>();
    let splitCursor = 0;

    for (let segmentIndex = 0; segmentIndex < feature.coordinates.length - 1; segmentIndex++) {
      const segmentStart = cumulativeDistances[segmentIndex];
      const segmentEnd = cumulativeDistances[segmentIndex + 1];
      while (splitCursor < splits.length && splits[splitCursor].distance <= segmentStart + 1e-4) {
        splitIndexes.add(expanded.length - 1);
        splitCursor++;
      }
      while (splitCursor < splits.length && splits[splitCursor].distance < segmentEnd - 1e-4) {
        const previous = expanded[expanded.length - 1];
        if (!previous || 0.01 < coordinateDistanceMeters(previous, splits[splitCursor].coordinate)) {
          expanded.push(splits[splitCursor].coordinate);
          splitIndexes.add(expanded.length - 1);
        } else {
          splitIndexes.add(expanded.length - 1);
        }
        splitCursor++;
      }
      const next = feature.coordinates[segmentIndex + 1];
      const previous = expanded[expanded.length - 1];
      if (!previous || 0.001 < coordinateDistanceMeters(previous, next))
        expanded.push(next);
      while (splitCursor < splits.length && splits[splitCursor].distance <= segmentEnd + 1e-4) {
        splitIndexes.add(expanded.length - 1);
        splitCursor++;
      }
    }

    const indexes = [...splitIndexes]
      .filter(index => 0 < index && index < expanded.length - 1)
      .sort((a, b) => a - b);
    const parts: Position[][] = [];
    let start = 0;
    indexes.forEach(index => {
      if (index > start) {
        parts.push(expanded.slice(start, index + 1));
        start = index;
      }
    });
    if (start < expanded.length - 1) parts.push(expanded.slice(start));

    if (!parts.length) {
      result.push(feature);
      return;
    }

    parts.forEach((coordinates, partIndex) => {
      if (coordinates.length < 2) return;
      result.push({
        ...feature,
        partIndex,
        coordinates,
      });
    });
  });

  return result;
}

function chooseGaugeCandidate(candidates: number[]) {
  const supported = [1067, 1372, 1435];
  return candidates.find(candidate => supported.includes(candidate)) ?? candidates[0];
}

function resolveFeatureGauges(
  edges: SourceEdge[],
  nodeFeatures: Map<number, number[]>,
  defaultGaugeMm: number,
) {
  const candidates = edges.map(edge => parseGaugeCandidates(edge.feature.properties));
  const resolved: (number | undefined)[] = candidates.map(list =>
    list.length === 1 ? list[0] : undefined
  );

  let changed = true;
  while (changed) {
    changed = false;
    edges.forEach((edge, edgeIndex) => {
      if (resolved[edgeIndex] !== undefined) return;

      const neighborFeatures = new Set<number>();
      for (const node of [edge.startNode, edge.endNode]) {
        for (const otherIndex of nodeFeatures.get(node) ?? []) {
          if (otherIndex !== edgeIndex) neighborFeatures.add(otherIndex);
        }
      }

      const neighborCounts = new Map<number, number>();
      neighborFeatures.forEach(otherIndex => {
        const gauge = resolved[otherIndex];
        if (gauge !== undefined)
          neighborCounts.set(gauge, (neighborCounts.get(gauge) ?? 0) + 1);
      });
      if (!neighborCounts.size) return;

      const ownCandidates = candidates[edgeIndex];
      let chosen: number | undefined;
      let bestCount = -1;
      neighborCounts.forEach((count, gauge) => {
        if (ownCandidates.length && !ownCandidates.includes(gauge)) return;
        if (bestCount < count || (count === bestCount && chosen !== undefined && gauge < chosen)) {
          bestCount = count;
          chosen = gauge;
        }
      });
      if (chosen === undefined && ownCandidates.length)
        chosen = chooseGaugeCandidate(ownCandidates);

      if (chosen !== undefined) {
        resolved[edgeIndex] = chosen;
        changed = true;
      }
    });
  }

  edges.forEach((edge, edgeIndex) => {
    const candidatesForEdge = candidates[edgeIndex];
    edge.gauge = resolved[edgeIndex]
      ?? (candidatesForEdge.length ? chooseGaugeCandidate(candidatesForEdge) : defaultGaugeMm);
  });
}

function buildSourceChains(features: SourceFeature[], defaultGaugeMm: number) {
  const { getNodeIndex, nodes } = createNodeStore();
  const edges: SourceEdge[] = [];
  const chains: SourceChain[] = [];
  const adjacency = new Map<number, NodeRef[]>();
  const nodeFeatures = new Map<number, number[]>();

  features.forEach(feature => {
    const startNode = getNodeIndex(feature.coordinates[0]);
    const endNode = getNodeIndex(feature.coordinates[feature.coordinates.length - 1]);
    const edgeIndex = edges.length;
    edges.push({ feature, startNode, endNode, gauge: 0 });

    const startFeatures = nodeFeatures.get(startNode);
    if (startFeatures) startFeatures.push(edgeIndex);
    else nodeFeatures.set(startNode, [edgeIndex]);
    if (endNode !== startNode) {
      const endFeatures = nodeFeatures.get(endNode);
      if (endFeatures) endFeatures.push(edgeIndex);
      else nodeFeatures.set(endNode, [edgeIndex]);
    }

    if (startNode === endNode) return;

    const startRefs = adjacency.get(startNode);
    if (startRefs) startRefs.push({ edgeIndex, side: 'start' });
    else adjacency.set(startNode, [{ edgeIndex, side: 'start' }]);

    const endRefs = adjacency.get(endNode);
    if (endRefs) endRefs.push({ edgeIndex, side: 'end' });
    else adjacency.set(endNode, [{ edgeIndex, side: 'end' }]);
  });

  resolveFeatureGauges(edges, nodeFeatures, defaultGaugeMm);

  const used = new Set<number>();
  edges.forEach((edge, edgeIndex) => {
    if (edge.startNode !== edge.endNode) return;
    used.add(edgeIndex);
    chains.push({
      edges: [{ edgeIndex, reversed: false }],
      closed: true,
      startNode: edge.startNode,
      endNode: edge.endNode,
    });
  });

  const findContinuation = (
    nodeIndex: number,
    currentEdgeIndex: number,
    currentSide: 'start' | 'end',
  ) => {
    const refs = adjacency.get(nodeIndex);
    if (!refs || refs.length !== 2) return undefined;
    if (!refs.some(ref => ref.edgeIndex === currentEdgeIndex && ref.side === currentSide))
      return undefined;
    const continuation = refs.find(ref =>
      !(ref.edgeIndex === currentEdgeIndex && ref.side === currentSide)
    );
    if (!continuation || edges[continuation.edgeIndex].gauge !== edges[currentEdgeIndex].gauge)
      return undefined;
    return continuation;
  };

  edges.forEach((edge, edgeIndex) => {
    if (used.has(edgeIndex)) return;
    used.add(edgeIndex);

    const forward: OrientedEdge[] = [{ edgeIndex, reversed: false }];
    let currentEndNode = edge.endNode;
    while (true) {
      const last = forward[forward.length - 1];
      const continuation = findContinuation(
        currentEndNode,
        last.edgeIndex,
        last.reversed ? 'start' : 'end',
      );
      if (!continuation || used.has(continuation.edgeIndex)) break;

      const nextEdge = edges[continuation.edgeIndex];
      const reversed = continuation.side === 'end';
      used.add(continuation.edgeIndex);
      forward.push({ edgeIndex: continuation.edgeIndex, reversed });
      currentEndNode = reversed ? nextEdge.startNode : nextEdge.endNode;
    }

    const backward: OrientedEdge[] = [];
    let currentStartNode = edge.startNode;
    let firstEdge: OrientedEdge = { edgeIndex, reversed: false };
    while (true) {
      const continuation = findContinuation(
        currentStartNode,
        firstEdge.edgeIndex,
        firstEdge.reversed ? 'end' : 'start',
      );
      if (!continuation || used.has(continuation.edgeIndex)) break;

      const previousEdge = edges[continuation.edgeIndex];
      const reversed = continuation.side === 'start';
      used.add(continuation.edgeIndex);
      backward.push({ edgeIndex: continuation.edgeIndex, reversed });
      currentStartNode = reversed ? previousEdge.endNode : previousEdge.startNode;
      firstEdge = { edgeIndex: continuation.edgeIndex, reversed };
    }

    const orientedEdges = [...backward.reverse(), ...forward];
    const first = orientedEdges[0];
    const last = orientedEdges[orientedEdges.length - 1];
    const firstEdgeData = edges[first.edgeIndex];
    const lastEdgeData = edges[last.edgeIndex];
    const chainStartNode = first.reversed ? firstEdgeData.endNode : firstEdgeData.startNode;
    const chainEndNode = last.reversed ? lastEdgeData.startNode : lastEdgeData.endNode;

    chains.push({
      edges: orientedEdges,
      closed: chainStartNode === chainEndNode,
      startNode: chainStartNode,
      endNode: chainEndNode,
    });
  });

  const branchNodeEndpoints = new Map<number, ChainEndpoint[]>();
  chains.forEach((chain, chainIndex) => {
    if (chain.closed) return;

    const startEndpoints = branchNodeEndpoints.get(chain.startNode);
    if (startEndpoints) startEndpoints.push({ chainIndex, side: 'start' });
    else branchNodeEndpoints.set(chain.startNode, [{ chainIndex, side: 'start' }]);

    const endEndpoints = branchNodeEndpoints.get(chain.endNode);
    if (endEndpoints) endEndpoints.push({ chainIndex, side: 'end' });
    else branchNodeEndpoints.set(chain.endNode, [{ chainIndex, side: 'end' }]);
  });

  const branchNodes = new Map<number, ChainEndpoint[]>();
  branchNodeEndpoints.forEach((endpoints, nodeIndex) => {
    const degree = adjacency.get(nodeIndex)?.length ?? 0;
    if (3 <= degree && 2 <= endpoints.length)
      branchNodes.set(nodeIndex, endpoints);
  });

  const gaugeBoundaries: GaugeBoundary[] = [];
  adjacency.forEach((refs, nodeIndex) => {
    if (refs.length !== 2) return;
    const [first, second] = refs;
    if (first.edgeIndex === second.edgeIndex) return;
    const firstEdge = edges[first.edgeIndex];
    const secondEdge = edges[second.edgeIndex];
    if (firstEdge.gauge === secondEdge.gauge) return;
    gaugeBoundaries.push({
      coordinate: nodes[nodeIndex],
      gauges: [firstEdge.gauge, secondEdge.gauge],
      featureIds: [
        `${firstEdge.feature.collectionId}/${firstEdge.feature.featureIndex}/${firstEdge.feature.partIndex}`,
        `${secondEdge.feature.collectionId}/${secondEdge.feature.featureIndex}/${secondEdge.feature.partIndex}`,
      ],
    });
  });

  return { edges, chains, branchNodes, nodes, gaugeBoundaries };
}

function buildChainCoordinates(chain: SourceChain, edges: SourceEdge[], nodes: Position[]) {
  const coordinates: Position[] = [];
  chain.edges.forEach((orientedEdge, index) => {
    const edge = edges[orientedEdge.edgeIndex];
    const source = edge.feature.coordinates;
    const oriented = orientedEdge.reversed ? [...source].reverse() : [...source];
    const startNode = orientedEdge.reversed ? edge.endNode : edge.startNode;
    const endNode = orientedEdge.reversed ? edge.startNode : edge.endNode;
    oriented[0] = nodes[startNode];
    oriented[oriented.length - 1] = nodes[endNode];
    if (index === 0) {
      coordinates.push(...oriented);
    } else if (oriented.length) {
      const previous = coordinates[coordinates.length - 1];
      const startIndex = previous && coordinateDistanceMeters(previous, oriented[0]) < 0.01 ? 1 : 0;
      coordinates.push(...oriented.slice(startIndex));
    }
  });
  return coordinates;
}

type LocalVector = { x: number; z: number };

const standardSwitchNumbers = [2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 30];

function createLocalProjection(originCoordinate: Position) {
  const kx = 111320 * Math.cos(originCoordinate[1] * Math.PI / 180);
  const kz = 110540;
  return {
    toLocal: (coordinate: Position): LocalVector => ({
      x: (coordinate[0] - originCoordinate[0]) * kx,
      z: -(coordinate[1] - originCoordinate[1]) * kz,
    }),
    toCoordinate: (local: LocalVector): Position => [
      originCoordinate[0] + local.x / kx,
      originCoordinate[1] - local.z / kz,
    ],
  };
}

function normalizeLocal(vector: LocalVector): LocalVector {
  const length = Math.hypot(vector.x, vector.z);
  return length < 1e-9 ? { x: 0, z: 0 } : { x: vector.x / length, z: vector.z / length };
}

function getPointAlongPath(
  coordinates: Position[],
  distance: number,
  toLocal: (coordinate: Position) => LocalVector,
) {
  let accumulated = 0;
  for (let index = 0; index < coordinates.length - 1; index++) {
    const a = toLocal(coordinates[index]);
    const b = toLocal(coordinates[index + 1]);
    const segmentLength = Math.hypot(b.x - a.x, b.z - a.z);
    if (segmentLength < 1e-9) continue;
    if (accumulated + segmentLength >= distance) {
      const t = (distance - accumulated) / segmentLength;
      return {
        local: { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t },
        direction: normalizeLocal({ x: b.x - a.x, z: b.z - a.z }),
        segmentIndex: index,
      };
    }
    accumulated += segmentLength;
  }
  const lastIndex = coordinates.length - 1;
  const a = toLocal(coordinates[Math.max(0, lastIndex - 1)]);
  const b = toLocal(coordinates[lastIndex]);
  return {
    local: b,
    direction: normalizeLocal({ x: b.x - a.x, z: b.z - a.z }),
    segmentIndex: Math.max(0, lastIndex - 1),
  };
}

function blendChainEndpoint(
  coordinates: Position[],
  side: 'start' | 'end',
  desiredOutward: LocalVector,
  length: number,
  originCoordinate: Position,
  startCurvature = 0,
) {
  if (coordinates.length < 2) return coordinates;

  const reversed = side === 'end';
  const path = reversed ? [...coordinates].reverse() : coordinates;
  const { toLocal, toCoordinate } = createLocalProjection(originCoordinate);
  const localPath = path.map(toLocal);
  let totalLength = 0;
  for (let index = 1; index < localPath.length; index++) {
    totalLength += Math.hypot(
      localPath[index].x - localPath[index - 1].x,
      localPath[index].z - localPath[index - 1].z,
    );
  }

  const blendLength = Math.min(length, totalLength * 0.8);
  if (blendLength < 2) return coordinates;

  const target = getPointAlongPath(path, blendLength, toLocal);
  const p0 = localPath[0];
  const p3 = target.local;
  const endHandleLength = blendLength / 3;
  let startHandleLength = blendLength / 3;
  if (0 < startCurvature) {
    const baseX = p3.x - target.direction.x * endHandleLength;
    const baseZ = p3.z - target.direction.z * endHandleLength;
    const crossValue = desiredOutward.x * (baseZ - p0.z)
      - desiredOutward.z * (baseX - p0.x);
    if (1e-6 < Math.abs(crossValue)) {
      const solved = Math.sqrt(2 * Math.abs(crossValue) / (3 * startCurvature));
      startHandleLength = Math.max(blendLength * 0.05, Math.min(blendLength * 0.9, solved));
    }
  }
  const p1 = {
    x: p0.x + desiredOutward.x * startHandleLength,
    z: p0.z + desiredOutward.z * startHandleLength,
  };
  const p2 = {
    x: p3.x - target.direction.x * endHandleLength,
    z: p3.z - target.direction.z * endHandleLength,
  };

  const sampleCount = 5;
  const blended: Position[] = [path[0]];
  for (let sample = 1; sample <= sampleCount; sample++) {
    const t = sample / sampleCount;
    const inverse = 1 - t;
    const local: LocalVector = {
      x: inverse ** 3 * p0.x + 3 * inverse ** 2 * t * p1.x + 3 * inverse * t ** 2 * p2.x + t ** 3 * p3.x,
      z: inverse ** 3 * p0.z + 3 * inverse ** 2 * t * p1.z + 3 * inverse * t ** 2 * p2.z + t ** 3 * p3.z,
    };
    const coordinate = toCoordinate(local);
    const previous = blended[blended.length - 1];
    if (!previous || 0.01 < coordinateDistanceMeters(previous, coordinate))
      blended.push(coordinate);
  }

  for (let index = target.segmentIndex + 1; index < path.length; index++) {
    const coordinate = path[index];
    const previous = blended[blended.length - 1];
    if (!previous || 0.01 < coordinateDistanceMeters(previous, coordinate))
      blended.push(coordinate);
  }

  return reversed ? blended.reverse() : blended;
}

function smoothBranchJunctions(
  chains: SourceChain[],
  edges: SourceEdge[],
  chainCoordinates: Position[][],
  branchNodes: Map<number, ChainEndpoint[]>,
  originCoordinate: Position,
  defaultGaugeMm: number,
) {
  const { toLocal } = createLocalProjection(originCoordinate);

  branchNodes.forEach(endpoints => {
    const references = endpoints
      .map(endpoint => {
        const coordinates = chainCoordinates[endpoint.chainIndex];
        if (!coordinates || coordinates.length < 2) return undefined;
        const reversed = endpoint.side === 'end';
        const path = reversed ? [...coordinates].reverse() : coordinates;
        const node = toLocal(path[0]);
        const sample = getPointAlongPath(path, 5, toLocal);
        const direction = normalizeLocal({ x: sample.local.x - node.x, z: sample.local.z - node.z });
        return {
          chainIndex: endpoint.chainIndex,
          side: endpoint.side,
          outward: direction,
        };
      })
      .filter((reference): reference is NonNullable<typeof reference> => reference !== undefined);

    if (references.length < 2) return;

    let pivotIndex = 0;
    let throughIndex = 1;
    let minimumDot = Infinity;
    for (let first = 0; first < references.length; first++) {
      for (let second = first + 1; second < references.length; second++) {
        const dot = references[first].outward.x * references[second].outward.x
          + references[first].outward.z * references[second].outward.z;
        if (dot < minimumDot) {
          minimumDot = dot;
          pivotIndex = first;
          throughIndex = second;
        }
      }
    }

    const axis = normalizeLocal({
      x: references[throughIndex].outward.x - references[pivotIndex].outward.x,
      z: references[throughIndex].outward.z - references[pivotIndex].outward.z,
    });
    if (Math.hypot(axis.x, axis.z) < 1e-6) return;

    references.forEach((reference, index) => {
      const isThrough = index === pivotIndex || index === throughIndex;
      if (isThrough) {
        const dot = reference.outward.x * axis.x + reference.outward.z * axis.z;
        const desiredOutward = dot >= 0 ? axis : { x: -axis.x, z: -axis.z };
        chainCoordinates[reference.chainIndex] = blendChainEndpoint(
          chainCoordinates[reference.chainIndex],
          reference.side,
          desiredOutward,
          25,
          originCoordinate,
        );
        return;
      }

      const axisDot = reference.outward.x * axis.x + reference.outward.z * axis.z;
      const referenceDirection = axisDot >= 0 ? axis : { x: -axis.x, z: -axis.z };
      const dot = Math.max(-1, Math.min(1,
        referenceDirection.x * reference.outward.x + referenceDirection.z * reference.outward.z,
      ));
      const angle = Math.acos(dot);
      let switchNumber = standardSwitchNumbers[0];
      let minimumAngleDifference = Infinity;
      standardSwitchNumbers.forEach(candidate => {
        const candidateAngle = Math.atan(1 / candidate);
        const difference = Math.abs(candidateAngle - angle);
        if (difference < minimumAngleDifference) {
          minimumAngleDifference = difference;
          switchNumber = candidate;
        }
      });
      const switchAngle = Math.atan(1 / switchNumber);
      const firstEdge = edges[chains[reference.chainIndex].edges[0].edgeIndex];
      const gaugeMm = firstEdge.gauge || defaultGaugeMm;
      const radius = 2 * (gaugeMm / 1000) * switchNumber * switchNumber;
      const leadLength = Math.min(80, Math.max(12, radius * switchAngle));
      chainCoordinates[reference.chainIndex] = blendChainEndpoint(
        chainCoordinates[reference.chainIndex],
        reference.side,
        referenceDirection,
        leadLength,
        originCoordinate,
        1 / radius,
      );
    });
  });
}

function parseGaugeCandidates(properties: Record<string, unknown>) {
  const raw = properties.gauge;
  if (typeof raw !== 'string' && typeof raw !== 'number') return [];
  const result: number[] = [];
  String(raw)
    .split(/[;|/\s]+/)
    .map(value => value.trim())
    .filter(Boolean)
    .forEach(token => {
      const value = Number.parseFloat(token.replace(/mm/gi, '').replace(/,/g, '.'));
      if (!Number.isFinite(value) || value <= 0) return;
      const millimeters = Math.round(value < 20 ? value * 1000 : value);
      if (!result.includes(millimeters)) result.push(millimeters);
    });
  return result;
}

function parseDesignSpeed(properties: Record<string, unknown>) {
  const raw = properties.maxspeed;
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const parsed = Number.parseFloat(String(raw));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function getTrackModelGauge(gaugeMm: number) {
  const supported = [1067, 1372, 1435];
  return supported.reduce((closest, candidate) =>
    Math.abs(candidate - gaugeMm) < Math.abs(closest - gaugeMm) ? candidate : closest
  );
}

function createTrackModel(gaugeMm: number): TrackModel {
  return {
    modelPath: `https://raw.githubusercontent.com/Densyakun/assets/main/railway/track/rail-50n-${getTrackModelGauge(gaugeMm)}.gltf`,
    start: 0,
    end: -1,
    isInclined: true,
    isTilting: true,
    span: 0,
    interval: 0,
    minDistance: 0,
    maxDistance: 0,
  };
}

function sanitizeIdPart(value: string) {
  return value.replace(/[^a-zA-Z0-9_-]+/g, '-');
}

function getEndpointDirection(track: SerializableTrack, side: 'start' | 'end') {
  let rotationY = track.rotationY;

  if (side === 'end') {
    const transition = track as SerializableTrack & {
      endRotationY?: number;
      curveDirection?: boolean;
    };
    if (typeof transition.endRotationY === 'number') {
      rotationY += (transition.curveDirection === false ? -1 : 1) * transition.endRotationY;
    } else if (track.radius !== 0) {
      rotationY += track.length / -track.radius;
    }
  }

  const x = Math.cos(rotationY);
  const z = -Math.sin(rotationY);
  return side === 'start' ? { x, z } : { x: -x, z: -z };
}

export function generateTracksFromFeatureCollections(
  featureCollections: FeatureCollectionsMap,
  options: GenerateTracksFromFeatureCollectionsOptions,
): GenerateTracksFromFeatureCollectionsResult {
  const featureCollectionIds = options.featureCollectionIds
    ?? Object.keys(featureCollections);
  const extractedFeatures = extractSourceFeatures(featureCollections, featureCollectionIds);
  const features = splitFeaturesAtSplits(extractedFeatures);
  const defaultGaugeMm = options.defaultGaugeMm ?? 1067;
  const { edges, chains, branchNodes, nodes, gaugeBoundaries } = buildSourceChains(features, defaultGaugeMm);
  const chainCoordinates = chains.map(chain => buildChainCoordinates(chain, edges, nodes));
  smoothBranchJunctions(
    chains,
    edges,
    chainCoordinates,
    branchNodes,
    options.originCoordinate,
    options.defaultGaugeMm ?? 1067,
  );

  const tracks: { [id: string]: SerializableTrack } = {};
  const switches: { [id: string]: Switch } = {};
  const trackIds: string[] = [];
  const chainTrackIds: string[][] = [];
  let closedChainCount = 0;

  chains.forEach((chain, chainIndex) => {
    chainTrackIds[chainIndex] = [];
    const coordinates = chainCoordinates[chainIndex];
    if (!coordinates || coordinates.length < 2) return;

    const firstEdge = edges[chain.edges[0].edgeIndex];
    const firstFeature = firstEdge.feature;
    const gaugeMm = firstEdge.gauge || defaultGaugeMm;
    const designSpeedKmh = Math.min(200, Math.max(20,
      parseDesignSpeed(firstFeature.properties) ?? options.defaultDesignSpeedKmh ?? 90,
    ));
    const idPrefix = `fc-${sanitizeIdPart(firstFeature.collectionId)}-${firstFeature.featureIndex}-${firstFeature.partIndex}`;
    const closed = chain.closed && 2 < coordinates.length;
    if (closed) closedChainCount++;

    const alignment = createAlignmentFromLineString(coordinates, {
      originCoordinate: options.originCoordinate,
      designSpeedKmh,
      gaugeMm,
      trackModels: [createTrackModel(gaugeMm)],
      idPrefix,
      maxCurveRadius: 2500,
      minCurveRadius: 30,
      minCurveLength: 10,
      minCurveArcLength: 5,
      maxCurveDeflection: 1.0,
      resampleInterval: 2,
      closed,
    });

    Object.assign(tracks, alignment.tracks);
    chainTrackIds[chainIndex] = alignment.trackIds;
    trackIds.push(...alignment.trackIds);
  });

  branchNodes.forEach((endpoints, nodeIndex) => {
    const references = endpoints
      .map(endpoint => {
        const ids = chainTrackIds[endpoint.chainIndex];
        if (!ids?.length) return undefined;
        const trackId = endpoint.side === 'start' ? ids[0] : ids[ids.length - 1];
        const track = tracks[trackId];
        if (!track) return undefined;
        return {
          trackId,
          track,
          side: endpoint.side,
          direction: getEndpointDirection(track, endpoint.side),
        };
      })
      .filter((reference): reference is NonNullable<typeof reference> => reference !== undefined);

    if (references.length < 2) return;

    if (references.length === 2) {
      const [first, second] = references;
      if (first.side === 'start') {
        first.track.idOfTrackOrSwitchConnectedFromStart = second.trackId;
        first.track.connectedFromStartIsTrack = true;
        first.track.connectedFromStartIsToEnd = second.side === 'end';
      } else {
        first.track.idOfTrackOrSwitchConnectedFromEnd = second.trackId;
        first.track.connectedFromEndIsTrack = true;
        first.track.connectedFromEndIsToEnd = second.side === 'end';
      }
      if (second.side === 'start') {
        second.track.idOfTrackOrSwitchConnectedFromStart = first.trackId;
        second.track.connectedFromStartIsTrack = true;
        second.track.connectedFromStartIsToEnd = first.side === 'end';
      } else {
        second.track.idOfTrackOrSwitchConnectedFromEnd = first.trackId;
        second.track.connectedFromEndIsTrack = true;
        second.track.connectedFromEndIsToEnd = first.side === 'end';
      }
      return;
    }

    let mainSecond = 1;
    let minimumDot = Infinity;
    for (let first = 0; first < references.length; first++) {
      for (let second = first + 1; second < references.length; second++) {
        const firstDirection = references[first].direction;
        const secondDirection = references[second].direction;
        const dot = firstDirection.x * secondDirection.x + firstDirection.z * secondDirection.z;
        if (dot < minimumDot) {
          minimumDot = dot;
          mainSecond = second;
        }
      }
    }

    const axis = references[mainSecond].direction;
    const positiveSide: number[] = [];
    const negativeSide: number[] = [];
    references.forEach((reference, index) => {
      const dot = reference.direction.x * axis.x + reference.direction.z * axis.z;
      if (dot >= 0) positiveSide.push(index);
      else negativeSide.push(index);
    });
    if (!positiveSide.length || !negativeSide.length) return;

    const getMaxDeviation = (indexes: number[], sideAxis: LocalVector) =>
      Math.max(...indexes.map(index => {
        const direction = references[index].direction;
        const dot = Math.max(-1, Math.min(1,
          direction.x * sideAxis.x + direction.z * sideAxis.z,
        ));
        return Math.acos(dot);
      }));

    let branchingIndexes: number[];
    if (positiveSide.length === negativeSide.length) {
      const positiveDeviation = getMaxDeviation(positiveSide, axis);
      const negativeDeviation = getMaxDeviation(negativeSide, { x: -axis.x, z: -axis.z });
      branchingIndexes = positiveDeviation <= negativeDeviation ? positiveSide : negativeSide;
    } else {
      branchingIndexes = positiveSide.length > negativeSide.length ? positiveSide : negativeSide;
    }

    const branchingAxis = branchingIndexes === positiveSide
      ? axis
      : { x: -axis.x, z: -axis.z };
    const orderedBranchingIndexes = [...branchingIndexes].sort((first, second) => {
      const firstDot = references[first].direction.x * branchingAxis.x
        + references[first].direction.z * branchingAxis.z;
      const secondDot = references[second].direction.x * branchingAxis.x
        + references[second].direction.z * branchingAxis.z;
      return secondDot - firstDot;
    });

    const switchId = `fc-switch-${nodeIndex}`;
    references.forEach(reference => {
      if (reference.side === 'start') {
        reference.track.idOfTrackOrSwitchConnectedFromStart = switchId;
        reference.track.connectedFromStartIsTrack = false;
      } else {
        reference.track.idOfTrackOrSwitchConnectedFromEnd = switchId;
        reference.track.connectedFromEndIsTrack = false;
      }
    });

    switches[switchId] = {
      connectedTrackIds: orderedBranchingIndexes.map(index => references[index].trackId),
      isConnectedToEnd: orderedBranchingIndexes.map(index => references[index].side === 'end'),
      currentConnected: 0,
    };
  });

  return {
    tracks,
    switches,
    trackIds,
    featureCount: features.length,
    chainCount: chains.length,
    closedChainCount,
    switchCount: Object.keys(switches).length,
    gaugeBoundaries,
  };
}
