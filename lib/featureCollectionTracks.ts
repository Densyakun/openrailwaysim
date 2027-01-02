import * as THREE from 'three';
import type { Feature, FeatureCollection, LineString, Position } from 'geojson';
import {
  createAlignmentFromExplicitElements,
  createAlignmentFromLineString,
} from './osmAlignment';
import { getCoordinateFromRelativePosition, getRelativePosition } from './gis';
import {
  isCenterlineReference,
  matchesAlignmentSelector,
  type AlignmentAnnotation,
  type ExplicitAlignmentElement,
  type ParallelAlignmentAnnotation,
} from './alignmentAnnotations';
import { calculateVehicleOffset } from './tracks';
import type { SerializableTrack, Switch, TrackModel } from './tracks';
import {
  createFeatureStationLocator,
  getLineStringCoordinates,
} from './client/tracks/featureStation';
import {
  alignVerticalProfilesForChains,
  collectStationAnchors,
  type TerrainHeightmaps,
  type VerticalProfileOptions,
} from './verticalAlignment';

export type FeatureCollectionsMap = {
  [key: string]: { value: FeatureCollection };
};

export type GenerateTracksFromFeatureCollectionsOptions = {
  originCoordinate: Position;
  featureCollectionIds?: readonly string[];
  defaultGaugeMm?: number;
  defaultDesignSpeedKmh?: number;
  terrains?: TerrainHeightmaps;
  verticalProfile?: VerticalProfileOptions;
  alignmentAnnotations?: readonly AlignmentAnnotation[];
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
  synthetic?: boolean;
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
  const candidates: Position[][] = [];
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
          if (coordinateDistanceMeters(nodes[nodeIndex], coordinate) <= nodeToleranceMeters) {
            candidates[nodeIndex].push(coordinate);
            return nodeIndex;
          }
        }
      }
    }

    const nodeIndex = nodes.length;
    nodes.push(coordinate);
    candidates.push([coordinate]);
    const key = getCellKey(coordinate[0], coordinate[1]);
    const bucket = cells.get(key);
    if (bucket) bucket.push(nodeIndex);
    else cells.set(key, [nodeIndex]);
    return nodeIndex;
  };

  const finalize = () => {
    candidates.forEach((list, nodeIndex) => {
      if (list.length < 2) return;
      let best = list[0];
      let bestDistance = Infinity;
      list.forEach(candidate => {
        let distance = 0;
        list.forEach(other => {
          distance += coordinateDistanceMeters(candidate, other);
        });
        if (distance < bestDistance) {
          bestDistance = distance;
          best = candidate;
        }
      });
      nodes[nodeIndex] = best;
    });
  };

  return { getNodeIndex, finalize, nodes };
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

const tJunctionToleranceMeters = 0.1;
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
  const snaps = new Map<string, {
    featureIndex: number;
    endpointIndex: number;
    coordinate: Position;
    distance: number;
  }>();

  const addSplit = (featureIndex: number, split: TJunctionSplit) => {
    const list = splits.get(featureIndex);
    if (list) list.push(split);
    else splits.set(featureIndex, [split]);
  };

  const interiorOccurrences = new Map<string, {
    featureIndex: number;
    coordinateIndex: number;
    coordinate: Position;
  }[]>();
  features.forEach((feature, featureIndex) => {
    for (let coordinateIndex = 1; coordinateIndex < feature.coordinates.length - 1; coordinateIndex++) {
      const coordinate = feature.coordinates[coordinateIndex];
      const key = `${coordinate[0].toFixed(7)},${coordinate[1].toFixed(7)}`;
      const list = interiorOccurrences.get(key);
      const occurrence = { featureIndex, coordinateIndex, coordinate };
      if (list) list.push(occurrence);
      else interiorOccurrences.set(key, [occurrence]);
    }
  });
  interiorOccurrences.forEach(occurrences => {
    const featureIndexes = new Set(occurrences.map(occurrence => occurrence.featureIndex));
    if (featureIndexes.size < 2) return;
    occurrences.forEach(({ featureIndex, coordinateIndex, coordinate }) => {
      addSplit(featureIndex, {
        segmentIndex: coordinateIndex,
        t: 0,
        coordinate,
      });
    });
  });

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
            const distance = Math.hypot(projectedX, projectedZ);
            if (distance > tJunctionToleranceMeters) continue;

            const coordinate: Position = [
              a[0] + (b[0] - a[0]) * t,
              a[1] + (b[1] - a[1]) * t,
            ];
            addSplit(candidate.featureIndex, {
              segmentIndex: candidate.segmentIndex,
              t,
              coordinate,
            });

            if (1e-4 < t && t < 1 - 1e-4) {
              const snapKey = `${featureIndex}:${endpointIndex}`;
              const previous = snaps.get(snapKey);
              if (!previous || distance < previous.distance) {
                snaps.set(snapKey, {
                  featureIndex,
                  endpointIndex,
                  coordinate,
                  distance,
                });
              }
            }
          }
        }
      }
    });
  });

  return { splits, snaps };
}

function splitFeaturesAtSplits(features: SourceFeature[]) {
  const firstPass = findTJunctionSplits(features);
  if (!firstPass.splits.size && !firstPass.snaps.size) return features;

  const snappedFeatures = firstPass.snaps.size
    ? features.map((feature, featureIndex) => {
      const startSnap = firstPass.snaps.get(`${featureIndex}:0`);
      const endSnap = firstPass.snaps.get(`${featureIndex}:${feature.coordinates.length - 1}`);
      if (!startSnap && !endSnap) return feature;
      const coordinates = [...feature.coordinates];
      if (startSnap) coordinates[0] = startSnap.coordinate;
      if (endSnap) coordinates[coordinates.length - 1] = endSnap.coordinate;
      return { ...feature, coordinates };
    })
    : features;
  const splitsByFeature = firstPass.snaps.size
    ? findTJunctionSplits(snappedFeatures).splits
    : firstPass.splits;
  if (!splitsByFeature.size) return snappedFeatures;

  const result: SourceFeature[] = [];
  snappedFeatures.forEach((feature, featureIndex) => {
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
      .filter(split => 1 < split.distance && split.distance < totalLength - 1)
      .sort((a, b) => a.distance - b.distance)
      .filter((split, index, list) =>
        index === 0 || 1 < split.distance - list[index - 1].distance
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

  const featureGauges = new Map<string, Map<number, number>>();
  edges.forEach(edge => {
    const feature = edge.feature;
    const key = `${feature.collectionId}\0${feature.featureIndex}`;
    const counts = featureGauges.get(key) ?? new Map<number, number>();
    counts.set(edge.gauge, (counts.get(edge.gauge) ?? 0) + 1);
    featureGauges.set(key, counts);
  });
  featureGauges.forEach((counts, key) => {
    if (counts.size <= 1) return;
    let bestGauge = 0;
    let bestCount = -1;
    counts.forEach((count, gauge) => {
      if (bestCount < count || (count === bestCount && gauge < bestGauge)) {
        bestCount = count;
        bestGauge = gauge;
      }
    });
    edges.forEach(edge => {
      const feature = edge.feature;
      if (`${feature.collectionId}\0${feature.featureIndex}` === key)
        edge.gauge = bestGauge;
    });
  });
}

function getEdgeOutwardVectorAtNode(edge: SourceEdge, side: 'start' | 'end') {
  const coordinates = edge.feature.coordinates;
  const startIndex = side === 'start' ? 0 : coordinates.length - 1;
  const step = side === 'start' ? 1 : -1;
  const base = coordinates[startIndex];
  const kx = 111320 * Math.cos(base[1] * Math.PI / 180);
  const kz = 110540;
  for (
    let index = startIndex + step;
    0 <= index && index < coordinates.length;
    index += step
  ) {
    const x = (coordinates[index][0] - base[0]) * kx;
    const z = -(coordinates[index][1] - base[1]) * kz;
    const length = Math.hypot(x, z);
    if (0.05 < length) return { x: x / length, z: z / length };
  }
  return undefined;
}

function buildSourceChains(features: SourceFeature[], defaultGaugeMm: number) {
  const { getNodeIndex, finalize: finalizeNodes, nodes } = createNodeStore();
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

  finalizeNodes();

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

    const currentOutward = getEdgeOutwardVectorAtNode(
      edges[currentEdgeIndex],
      currentSide,
    );
    const continuationOutward = getEdgeOutwardVectorAtNode(
      edges[continuation.edgeIndex],
      continuation.side,
    );
    if (currentOutward && continuationOutward
      && 0 <= currentOutward.x * continuationOutward.x
        + currentOutward.z * continuationOutward.z)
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

  if (coordinates.length <= 2) return coordinates;
  let firstKept = 0;
  while (
    firstKept + 1 < coordinates.length - 1
    && coordinateDistanceMeters(coordinates[0], coordinates[firstKept + 1]) < 2
  ) firstKept++;
  let lastKept = coordinates.length - 1;
  while (
    0 < lastKept - 1
    && coordinateDistanceMeters(coordinates[lastKept - 1], coordinates[coordinates.length - 1]) < 2
  ) lastKept--;

  if (firstKept === 0 && lastKept === coordinates.length - 1) return coordinates;
  const result: Position[] = [coordinates[0]];
  for (let index = firstKept + 1; index < lastKept; index++)
    result.push(coordinates[index]);
  result.push(coordinates[coordinates.length - 1]);
  return result;
}

type LocalVector = { x: number; z: number };

const standardSwitchNumbers = [2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 30];
const maxAlignmentCurveRadius = 2500;
const doubleSlipStationRadiusMeters = 700;
const doubleSlipStationRules = [
  { name: '品川', operatorTokens: ['京浜急行', 'Keikyu', 'Keihin Kyuuko'] },
  { name: '上野', operatorTokens: ['東日本旅客鉄道', 'East Japan Railway', 'JR東日本'] },
];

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
      startHandleLength = Math.max(
        blendLength * 0.05,
        Math.min(blendLength * 0.5, solved),
      );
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

type BranchReference = {
  chainIndex: number;
  side: 'start' | 'end';
  outwardPath: Position[];
  gaugeMm: number;
  wayId: string;
  length: number;
  outward: LocalVector;
  synthetic: boolean;
};

type BranchNodeClassification = {
  references: BranchReference[];
  throughPairs: [number, number][];
  branches: number[];
};

type TurnoutPlan = {
  nodeIndex: number;
  classification: BranchNodeClassification;
  backwardIndex: number;
  forwardIndex: number;
  branchIndex: number;
  toe: Position;
  mainAfterPrefix: Position[];
  arcPositions: Position[];
  mainTrimDistance: number;
  branchKeepDistance: number;
};

type OutwardModification = {
  prefix: Position[];
  keepAfterDistance: number;
};

type ChainModification = {
  start?: OutwardModification;
  end?: OutwardModification;
};

function dotLocal(first: LocalVector, second: LocalVector) {
  return first.x * second.x + first.z * second.z;
}

function crossLocal(first: LocalVector, second: LocalVector) {
  return first.x * second.z - first.z * second.x;
}

function getReferenceEdge(
  chain: SourceChain,
  side: 'start' | 'end',
  edges: SourceEdge[],
) {
  const orientedEdge = side === 'start' ? chain.edges[0] : chain.edges[chain.edges.length - 1];
  return edges[orientedEdge.edgeIndex];
}

function buildBranchReferences(
  chains: SourceChain[],
  edges: SourceEdge[],
  chainCoordinates: Position[][],
  endpoints: ChainEndpoint[],
  node: Position,
  originCoordinate: Position,
) {
  const { toLocal } = createLocalProjection(originCoordinate);
  const nodeLocal = toLocal(node);
  const references: BranchReference[] = [];

  endpoints.forEach(endpoint => {
    const coordinates = chainCoordinates[endpoint.chainIndex];
    if (!coordinates || coordinates.length < 2) return;
    const outwardPath = endpoint.side === 'end' ? [...coordinates].reverse() : [...coordinates];
    let length = 0;
    let previous = toLocal(outwardPath[0]);
    for (let index = 1; index < outwardPath.length; index++) {
      const current = toLocal(outwardPath[index]);
      length += Math.hypot(current.x - previous.x, current.z - previous.z);
      previous = current;
    }
    if (length < 0.05) return;

    const sample = getPointAlongPath(outwardPath, Math.min(5, length * 0.5), toLocal);
    const outward = normalizeLocal({
      x: sample.local.x - nodeLocal.x,
      z: sample.local.z - nodeLocal.z,
    });
    if (Math.hypot(outward.x, outward.z) < 1e-6) return;

    const edge = getReferenceEdge(chains[endpoint.chainIndex], endpoint.side, edges);
    const rawWayId = edge.feature.properties['@id'];
    references.push({
      chainIndex: endpoint.chainIndex,
      side: endpoint.side,
      outwardPath,
      gaugeMm: edge.gauge,
      wayId: typeof rawWayId === 'string' ? rawWayId : '',
      length,
      outward,
      synthetic: Boolean(edge.feature.synthetic),
    });
  });

  return references;
}

function classifyBranchNode(references: BranchReference[]): BranchNodeClassification {
  const candidates: { a: number; b: number; score: number }[] = [];
  for (let first = 0; first < references.length; first++) {
    for (let second = first + 1; second < references.length; second++) {
      if (references[first].gaugeMm !== references[second].gaugeMm) continue;
      const dot = dotLocal(references[first].outward, references[second].outward);
      const sameWay = references[first].wayId !== ''
        && references[first].wayId === references[second].wayId;
      if (!sameWay && -0.9 < dot) continue;
      if (sameWay && 0 <= dot) continue;
      candidates.push({
        a: first,
        b: second,
        score: (sameWay ? 100 : 0) - dot,
      });
    }
  }
  candidates.sort((first, second) => second.score - first.score);

  const used = new Set<number>();
  const throughPairs: [number, number][] = [];
  candidates.forEach(candidate => {
    if (used.has(candidate.a) || used.has(candidate.b)) return;
    throughPairs.push([candidate.a, candidate.b]);
    used.add(candidate.a);
    used.add(candidate.b);
  });

  const branches = references
    .map((_, index) => index)
    .filter(index => !used.has(index));
  return { references, throughPairs, branches };
}

function sampleTurnoutCurve(
  toe: LocalVector,
  startDirection: LocalVector,
  target: LocalVector,
  endDirection: LocalVector,
) {
  const chordLength = Math.hypot(target.x - toe.x, target.z - toe.z);
  if (chordLength < 1e-6) return [toe, target];

  const deflection = Math.abs(Math.atan2(
    crossLocal(startDirection, endDirection),
    dotLocal(startDirection, endDirection),
  ));
  const circularHandle = 1e-4 < deflection
    ? chordLength * (2 / 3) * Math.tan(deflection / 4) / Math.sin(deflection / 2)
    : chordLength / 3;
  const handle = Math.max(
    chordLength * 0.05,
    Math.min(chordLength * 0.45, circularHandle),
  );
  const controlStart = {
    x: toe.x + startDirection.x * handle,
    z: toe.z + startDirection.z * handle,
  };
  const controlEnd = {
    x: target.x - endDirection.x * handle,
    z: target.z - endDirection.z * handle,
  };
  const steps = Math.min(64, Math.max(2, Math.ceil(chordLength * 1.1 / 2)));
  const points: LocalVector[] = [];
  for (let step = 0; step <= steps; step++) {
    const t = step / steps;
    const inverse = 1 - t;
    points.push({
      x: inverse ** 3 * toe.x
        + 3 * inverse ** 2 * t * controlStart.x
        + 3 * inverse * t ** 2 * controlEnd.x
        + t ** 3 * target.x,
      z: inverse ** 3 * toe.z
        + 3 * inverse ** 2 * t * controlStart.z
        + 3 * inverse * t ** 2 * controlEnd.z
        + t ** 3 * target.z,
    });
  }
  return points;
}

function sliceOutwardPathUntilDistance(
  outwardPath: Position[],
  distance: number,
  originCoordinate: Position,
) {
  const { toLocal, toCoordinate } = createLocalProjection(originCoordinate);
  const result: Position[] = [outwardPath[0]];
  if (distance <= 0) return result;
  const localPoints = outwardPath.map(toLocal);
  let accumulated = 0;
  for (let index = 1; index < outwardPath.length; index++) {
    const start = localPoints[index - 1];
    const end = localPoints[index];
    const segmentLength = Math.hypot(end.x - start.x, end.z - start.z);
    if (segmentLength < 1e-9) continue;
    if (accumulated + segmentLength < distance) {
      pushIfFar(result, outwardPath[index]);
      accumulated += segmentLength;
      continue;
    }
    const t = Math.max(0, Math.min(1, (distance - accumulated) / segmentLength));
    pushIfFar(result, toCoordinate({
      x: start.x + (end.x - start.x) * t,
      z: start.z + (end.z - start.z) * t,
    }));
    break;
  }
  return result;
}

function createTurnoutPlan(
  nodeIndex: number,
  node: Position,
  classification: BranchNodeClassification,
  originCoordinate: Position,
): TurnoutPlan | undefined {
  if (classification.throughPairs.length !== 1 || classification.branches.length !== 1)
    return undefined;

  const { references } = classification;
  const [firstThrough, secondThrough] = classification.throughPairs[0];
  const branchIndex = classification.branches[0];
  const branch = references[branchIndex];
  const firstDot = dotLocal(references[firstThrough].outward, branch.outward);
  const secondDot = dotLocal(references[secondThrough].outward, branch.outward);
  const forwardIndex = secondDot <= firstDot ? firstThrough : secondThrough;
  const backwardIndex = forwardIndex === firstThrough ? secondThrough : firstThrough;
  const forward = references[forwardIndex];
  const backward = references[backwardIndex];

  const mainDirection = normalizeLocal({
    x: forward.outward.x - backward.outward.x,
    z: forward.outward.z - backward.outward.z,
  });
  if (Math.hypot(mainDirection.x, mainDirection.z) < 1e-6) return undefined;

  const { toLocal, toCoordinate } = createLocalProjection(originCoordinate);
  const origin = toLocal(node);
  const gaugeMeters = branch.gaugeMm / 1000;
  const branchLocal = branch.outwardPath.map(toLocal);
  let qLocal: LocalVector | undefined;
  let branchKeepDistance = 0;
  let accumulated = 0;
  let previous = branchLocal[0];
  let previousPerpendicular = crossLocal(mainDirection, {
    x: previous.x - origin.x,
    z: previous.z - origin.z,
  });
  let side = 0;

  for (let index = 1; index < branchLocal.length; index++) {
    const current = branchLocal[index];
    const segmentLength = Math.hypot(current.x - previous.x, current.z - previous.z);
    if (segmentLength < 1e-9) continue;
    const perpendicular = crossLocal(mainDirection, {
      x: current.x - origin.x,
      z: current.z - origin.z,
    });
    if (side === 0 && 0.01 < Math.abs(perpendicular)) side = Math.sign(perpendicular);
    if (side !== 0 && 0.01 < Math.abs(perpendicular) && Math.sign(perpendicular) !== side)
      return undefined;

    if (Math.abs(previousPerpendicular) < gaugeMeters
      && gaugeMeters <= Math.abs(perpendicular)) {
      const denominator = Math.abs(perpendicular) - Math.abs(previousPerpendicular);
      const t = denominator > 1e-9
        ? (gaugeMeters - Math.abs(previousPerpendicular)) / denominator
        : 0;
      qLocal = {
        x: previous.x + (current.x - previous.x) * t,
        z: previous.z + (current.z - previous.z) * t,
      };
      branchKeepDistance = accumulated + segmentLength * t;
      break;
    }

    accumulated += segmentLength;
    previous = current;
    previousPerpendicular = perpendicular;
  }

  if (!qLocal) return undefined;

  const vector = { x: qLocal.x - origin.x, z: qLocal.z - origin.z };
  const tangentDistance = Math.hypot(vector.x, vector.z);
  if (tangentDistance < 0.5) return undefined;

  const signedDeflection = Math.atan2(
    crossLocal(mainDirection, vector),
    dotLocal(mainDirection, vector),
  );
  const deflection = Math.abs(signedDeflection);
  if (deflection < 0.5 * Math.PI / 180) return undefined;

  const switchNumber = 1 / Math.tan(deflection);
  if (switchNumber < standardSwitchNumbers[0]
    || standardSwitchNumbers[standardSwitchNumbers.length - 1] < switchNumber)
    return undefined;

  if (backward.length < tangentDistance + 0.5) return undefined;
  if (branch.length < branchKeepDistance + 0.5) return undefined;

  const radius = tangentDistance / Math.tan(deflection / 2);
  if (!Number.isFinite(radius) || radius <= 1 || maxAlignmentCurveRadius < radius)
    return undefined;

  const backwardSlice = sliceOutwardPathUntilDistance(
    backward.outwardPath,
    tangentDistance,
    originCoordinate,
  );
  const toe = backwardSlice[backwardSlice.length - 1];
  const backwardSample = getPointAlongPath(backward.outwardPath, tangentDistance, toLocal);
  const startDirection = normalizeLocal({
    x: -backwardSample.direction.x,
    z: -backwardSample.direction.z,
  });
  const branchSample = getPointAlongPath(branch.outwardPath, branchKeepDistance, toLocal);
  const endDirection = normalizeLocal(branchSample.direction);
  const branchSlice = sliceOutwardPathUntilDistance(
    branch.outwardPath,
    branchKeepDistance,
    originCoordinate,
  );
  const target = branchSlice[branchSlice.length - 1];
  const arcPositions = sampleTurnoutCurve(
    toLocal(toe),
    startDirection,
    toLocal(target),
    endDirection,
  ).map(toCoordinate);
  arcPositions[0] = toe;
  arcPositions[arcPositions.length - 1] = target;

  return {
    nodeIndex,
    classification,
    backwardIndex,
    forwardIndex,
    branchIndex,
    toe,
    mainAfterPrefix: [...backwardSlice].reverse(),
    arcPositions,
    mainTrimDistance: tangentDistance,
    branchKeepDistance,
  };
}

type DoubleSlipAnchor = {
  x: number;
  z: number;
  operatorTokens: string[];
};

function collectDoubleSlipAnchors(
  featureCollections: FeatureCollectionsMap,
  originCoordinate: Position,
) {
  const { toLocal } = createLocalProjection(originCoordinate);
  const anchors: DoubleSlipAnchor[] = [];
  Object.values(featureCollections).forEach(featureCollectionEntry => {
    const featureCollection = featureCollectionEntry?.value;
    if (!featureCollection?.features) return;
    featureCollection.features.forEach(feature => {
      const geometry = feature.geometry;
      if (!geometry || geometry.type !== 'Point') return;
      const properties = feature.properties ?? {};
      if (properties.railway !== 'station' && properties.public_transport !== 'station')
        return;
      const point = geometry.coordinates;
      const name = String(properties.name ?? '');
      const operatorText = [
        properties.operator,
        properties['operator:en'],
        properties.network,
      ].filter(value => typeof value === 'string').join(' ');
      doubleSlipStationRules.forEach(rule => {
        if (rule.name !== name) return;
        if (!rule.operatorTokens.some(token => operatorText.includes(token))) return;
        const local = toLocal(point);
        anchors.push({ x: local.x, z: local.z, operatorTokens: rule.operatorTokens });
      });
    });
  });
  return anchors;
}

function pairOppositeArms<T extends { outward: LocalVector }>(
  arms: T[],
): [T, T][] | undefined {
  if (arms.length !== 4) return undefined;
  const matchings: [[number, number], [number, number]][] = [
    [[0, 1], [2, 3]],
    [[0, 2], [1, 3]],
    [[0, 3], [1, 2]],
  ];
  let bestMatching = matchings[0];
  let bestScore = Infinity;
  matchings.forEach(matching => {
    const score = dotLocal(
      arms[matching[0][0]].outward,
      arms[matching[0][1]].outward,
    ) + dotLocal(
      arms[matching[1][0]].outward,
      arms[matching[1][1]].outward,
    );
    if (score < bestScore) {
      bestScore = score;
      bestMatching = matching;
    }
  });
  const pairs: [T, T][] = [
    [arms[bestMatching[0][0]], arms[bestMatching[0][1]]],
    [arms[bestMatching[1][0]], arms[bestMatching[1][1]]],
  ];
  if (pairs.some(([first, second]) => -0.9 < dotLocal(first.outward, second.outward)))
    return undefined;
  return pairs;
}

type FeatureCoordinateUpdate = {
  collectionId: string;
  featureIndex: number;
  oldCoordinate: Position;
  newCoordinate: Position;
};

type ConnectedSlipArm = {
  chainIndex: number;
  side: 'start' | 'end';
  path: Position[];
  length: number;
  outward: LocalVector;
  feature?: SourceFeature;
  sourceCoordinateIndex?: number;
  sourceLength: number;
  otherEndpoint?: Position;
  sourceEndpoint?: Position;
};

function getSourcePropertiesText(properties: Record<string, unknown>) {
  return [
    properties.name,
    properties.operator,
    properties['operator:en'],
    properties.network,
  ].filter(value => typeof value === 'string').join(' ');
}

function collectConnectedSlipStraighteningUpdates(
  chains: SourceChain[],
  edges: SourceEdge[],
  chainCoordinates: Position[][],
  nodes: Position[],
  originCoordinate: Position,
  anchors: DoubleSlipAnchor[],
) {
  const updates: FeatureCoordinateUpdate[] = [];
  if (!anchors.length || !nodes.length) return updates;
  const { toLocal, toCoordinate } = createLocalProjection(originCoordinate);

  const chainInfos = chains.map((chain, chainIndex) => {
    const coordinates = chainCoordinates[chainIndex];
    if (!coordinates || coordinates.length < 2) return undefined;
    const gaugeMm = edges[chain.edges[0].edgeIndex].gauge;
    const operatorTexts = chain.edges.map(orientedEdge =>
      getSourcePropertiesText(edges[orientedEdge.edgeIndex].feature.properties)
    );
    return {
      coordinates,
      gaugeMm,
      operatorTexts,
    };
  });

  const chainOperatorAllowed = (
    chainIndex: number,
    anchor: DoubleSlipAnchor,
  ) => {
    const info = chainInfos[chainIndex];
    if (!info) return { matched: false, allowed: false };
    let matched = false;
    let allowed = true;
    info.operatorTexts.forEach(text => {
      if (!text) return;
      if (anchor.operatorTokens.some(token => text.includes(token))) matched = true;
      else allowed = false;
    });
    return { matched, allowed };
  };

  const hasAlternativeRoute = (firstArm: ConnectedSlipArm, secondArm: ConnectedSlipArm) => {
    const firstEnd = firstArm.path[firstArm.path.length - 1];
    const secondEnd = secondArm.path[secondArm.path.length - 1];
    const tolerance = 2;
    return chainInfos.some((info, chainIndex) => {
      if (!info || chainIndex === firstArm.chainIndex || chainIndex === secondArm.chainIndex)
        return false;
      const start = info.coordinates[0];
      const end = info.coordinates[info.coordinates.length - 1];
      const startToFirst = coordinateDistanceMeters(start, firstEnd);
      const endToSecond = coordinateDistanceMeters(end, secondEnd);
      if (startToFirst <= tolerance && endToSecond <= tolerance) return true;
      const startToSecond = coordinateDistanceMeters(start, secondEnd);
      const endToFirst = coordinateDistanceMeters(end, firstEnd);
      return startToSecond <= tolerance && endToFirst <= tolerance;
    });
  };

  const endpointsByNode = new Map<number, {
    chainIndex: number;
    side: 'start' | 'end';
  }[]>();
  const addEndpoint = (nodeIndex: number, chainIndex: number, side: 'start' | 'end') => {
    const endpoints = endpointsByNode.get(nodeIndex);
    const value = { chainIndex, side };
    if (endpoints) endpoints.push(value);
    else endpointsByNode.set(nodeIndex, [value]);
  };
  chains.forEach((chain, chainIndex) => {
    if (chain.closed && chain.startNode === chain.endNode) return;
    addEndpoint(chain.startNode, chainIndex, 'start');
    addEndpoint(chain.endNode, chainIndex, 'end');
  });

  endpointsByNode.forEach((endpoints, nodeIndex) => {
    if (endpoints.length !== 4) return;
    const nodeCoordinate = nodes[nodeIndex];
    if (!nodeCoordinate) return;
    const nodeLocal = toLocal(nodeCoordinate);
    const nearAnchor = anchors.some(anchor =>
      Math.hypot(nodeLocal.x - anchor.x, nodeLocal.z - anchor.z)
        <= doubleSlipStationRadiusMeters
    );
    if (!nearAnchor) return;

    let gaugeMm: number | undefined;
    const arms: ConnectedSlipArm[] = [];
    let valid = true;
    endpoints.forEach(endpoint => {
      const info = chainInfos[endpoint.chainIndex];
      if (!info) {
        valid = false;
        return;
      }
      if (gaugeMm === undefined) gaugeMm = info.gaugeMm;
      else if (gaugeMm !== info.gaugeMm) valid = false;
      const path = endpoint.side === 'start'
        ? [...info.coordinates]
        : [...info.coordinates].reverse();
      let pathLength = 0;
      for (let index = 1; index < path.length; index++)
        pathLength += coordinateDistanceMeters(path[index - 1], path[index]);
      if (pathLength < 0.5) {
        valid = false;
        return;
      }
      const sample = getPointAlongPath(
        path,
        Math.min(5, pathLength * 0.5),
        toLocal,
      );
      const startLocal = toLocal(path[0]);
      const outward = normalizeLocal({
        x: sample.local.x - startLocal.x,
        z: sample.local.z - startLocal.z,
      });
      if (Math.hypot(outward.x, outward.z) < 1e-6) {
        valid = false;
        return;
      }

      const chain = chains[endpoint.chainIndex];
      const orientedEdge = endpoint.side === 'start'
        ? chain.edges[0]
        : chain.edges[chain.edges.length - 1];
      const feature = edges[orientedEdge.edgeIndex].feature;
      const source = feature.coordinates;
      const sourceEndpoint = endpoint.side === 'start'
        ? source[orientedEdge.reversed ? source.length - 1 : 0]
        : source[orientedEdge.reversed ? 0 : source.length - 1];
      let sourceCoordinateIndex: number | undefined;
      if (source.length > 2 && path.length > 1) {
        const adjacent = path[1];
        const matchedIndex = source.findIndex((coordinate, index) =>
          index !== 0 && index !== source.length - 1
          && coordinateDistanceMeters(coordinate, adjacent) < 0.02
        );
        if (matchedIndex !== -1) sourceCoordinateIndex = matchedIndex;
      }
      let otherEndpoint: Position | undefined;
      if (source.length === 3) {
        const nodeIsSourceStart = coordinateDistanceMeters(source[0], nodeCoordinate)
          <= coordinateDistanceMeters(source[2], nodeCoordinate);
        otherEndpoint = nodeIsSourceStart ? source[2] : source[0];
      }
      arms.push({
        chainIndex: endpoint.chainIndex,
        side: endpoint.side,
        path,
        length: pathLength,
        outward,
        feature,
        sourceCoordinateIndex,
        sourceLength: source.length,
        otherEndpoint,
        sourceEndpoint,
      });
    });
    if (!valid || !gaugeMm) return;
    const sourceEndpoints = arms
      .map(arm => arm.sourceEndpoint)
      .filter((coordinate): coordinate is Position => coordinate !== undefined);
    if (sourceEndpoints.length === 4 && sourceEndpoints.some((first, firstIndex) =>
      sourceEndpoints.some((second, secondIndex) =>
        firstIndex < secondIndex && 0.25 < coordinateDistanceMeters(first, second)
      )
    )) return;

    const anchorAllowed = anchors.some(anchor => {
      if (Math.hypot(nodeLocal.x - anchor.x, nodeLocal.z - anchor.z)
        > doubleSlipStationRadiusMeters)
        return false;
      let matched = false;
      for (const arm of arms) {
        const result = chainOperatorAllowed(arm.chainIndex, anchor);
        if (!result.allowed) return false;
        if (result.matched) matched = true;
      }
      return matched;
    });
    if (!anchorAllowed) return;

    const linePairs = pairOppositeArms(arms);
    if (!linePairs) return;
    const crossPairs: [ConnectedSlipArm, ConnectedSlipArm][] = [];
    for (const first of linePairs[0]) {
      for (const second of linePairs[1]) {
        if (dotLocal(first.outward, second.outward) < -0.5)
          crossPairs.push([first, second]);
      }
    }
    if (crossPairs.length !== 2) return;
    if (crossPairs.every(([first, second]) =>
      hasAlternativeRoute(first, second)
    )) return;

    const shiftArm = (arm: ConnectedSlipArm, targetOutward: LocalVector) => {
      if (!arm.feature || arm.sourceCoordinateIndex === undefined) return;
      const adjacent = arm.feature.coordinates[arm.sourceCoordinateIndex];
      if (!adjacent) return;
      const adjacentLocal = toLocal(adjacent);
      const distance = Math.hypot(
        adjacentLocal.x - nodeLocal.x,
        adjacentLocal.z - nodeLocal.z,
      );
      if (distance < 0.01) return;
      const newLocal = {
        x: nodeLocal.x + targetOutward.x * distance,
        z: nodeLocal.z + targetOutward.z * distance,
      };
      const newCoordinate = toCoordinate(newLocal);
      if (coordinateDistanceMeters(adjacent, newCoordinate) < 1e-4) return;
      updates.push({
        collectionId: arm.feature.collectionId,
        featureIndex: arm.feature.featureIndex,
        oldCoordinate: adjacent,
        newCoordinate,
      });
    };

    linePairs.forEach(([first, second]) => {
      if (!first.feature || !second.feature) return;
      const firstAdjustable = first.sourceCoordinateIndex !== undefined;
      const secondAdjustable = second.sourceCoordinateIndex !== undefined;
      if (!firstAdjustable && !secondAdjustable) return;

      const firstProject = firstAdjustable && first.sourceLength === 3
        && first.otherEndpoint !== undefined
        && !(secondAdjustable && second.sourceLength === 3 && second.otherEndpoint !== undefined);
      const secondProject = secondAdjustable && second.sourceLength === 3
        && second.otherEndpoint !== undefined
        && !firstProject;

      if (firstProject || secondProject) {
        const projectArm = firstProject ? first : second;
        const otherArm = firstProject ? second : first;
        const otherLocal = toLocal(projectArm.otherEndpoint!);
        const vx = otherLocal.x - nodeLocal.x;
        const vz = otherLocal.z - nodeLocal.z;
        const lengthSquared = vx * vx + vz * vz;
        if (lengthSquared < 1e-6) return;
        const projectFeature = projectArm.feature;
        if (!projectFeature) return;
        const interiorIndex = projectArm.sourceCoordinateIndex!;
        const interior = projectFeature.coordinates[interiorIndex];
        const interiorLocal = toLocal(interior);
        const t = ((interiorLocal.x - nodeLocal.x) * vx
          + (interiorLocal.z - nodeLocal.z) * vz) / lengthSquared;
        const projectedLocal = {
          x: nodeLocal.x + vx * t,
          z: nodeLocal.z + vz * t,
        };
        const projected = toCoordinate(projectedLocal);
        if (coordinateDistanceMeters(interior, projected) > 1e-4) {
          updates.push({
            collectionId: projectFeature.collectionId,
            featureIndex: projectFeature.featureIndex,
            oldCoordinate: interior,
            newCoordinate: projected,
          });
        }
        const chordOutward = normalizeLocal({ x: vx, z: vz });
        shiftArm(otherArm, { x: -chordOutward.x, z: -chordOutward.z });
        return;
      }

      if (firstAdjustable && !secondAdjustable) {
        shiftArm(first, { x: -second.outward.x, z: -second.outward.z });
      } else if (!firstAdjustable && secondAdjustable) {
        shiftArm(second, { x: -first.outward.x, z: -first.outward.z });
      } else {
        const direction = normalizeLocal({
          x: first.outward.x - second.outward.x,
          z: first.outward.z - second.outward.z,
        });
        if (Math.hypot(direction.x, direction.z) < 1e-6) return;
        shiftArm(first, direction);
        shiftArm(second, { x: -direction.x, z: -direction.z });
      }
    });
  });

  return updates;
}

function straightenSharedInteriorVertices(
  extractedFeatures: SourceFeature[],
  originCoordinate: Position,
  anchors: DoubleSlipAnchor[],
) {
  const { toLocal, toCoordinate } = createLocalProjection(originCoordinate);
  const occurrences = new Map<string, number[]>();
  extractedFeatures.forEach((feature, featureIndex) => {
    if (feature.coordinates.length !== 3) return;
    const coordinate = feature.coordinates[1];
    const key = `${coordinate[0].toFixed(7)},${coordinate[1].toFixed(7)}`;
    const list = occurrences.get(key);
    if (list) list.push(featureIndex);
    else occurrences.set(key, [featureIndex]);
  });

  const sharedCrossingCoordinates: Position[] = [];
  occurrences.forEach(featureIndexes => {
    if (featureIndexes.length !== 2) return;
    const first = extractedFeatures[featureIndexes[0]];
    const second = extractedFeatures[featureIndexes[1]];
    if (first.coordinates.length !== 3 || second.coordinates.length !== 3) return;
    const firstStart = toLocal(first.coordinates[0]);
    const firstEnd = toLocal(first.coordinates[2]);
    const secondStart = toLocal(second.coordinates[0]);
    const secondEnd = toLocal(second.coordinates[2]);
    const firstDirection = { x: firstEnd.x - firstStart.x, z: firstEnd.z - firstStart.z };
    const secondDirection = { x: secondEnd.x - secondStart.x, z: secondEnd.z - secondStart.z };
    const denominator = firstDirection.x * secondDirection.z
      - firstDirection.z * secondDirection.x;
    if (Math.abs(denominator) < 1e-6) return;
    const offset = { x: secondStart.x - firstStart.x, z: secondStart.z - firstStart.z };
    const t = (offset.x * secondDirection.z - offset.z * secondDirection.x) / denominator;
    const u = (offset.x * firstDirection.z - offset.z * firstDirection.x) / denominator;
    if (t < 0 || 1 < t || u < 0 || 1 < u) return;
    const intersection = {
      x: firstStart.x + firstDirection.x * t,
      z: firstStart.z + firstDirection.z * t,
    };
    const nearAnchor = anchors.some(anchor =>
      Math.hypot(intersection.x - anchor.x, intersection.z - anchor.z)
        <= doubleSlipStationRadiusMeters
    );
    if (!nearAnchor) return;
    const original = toLocal(first.coordinates[1]);
    if (2 < Math.hypot(intersection.x - original.x, intersection.z - original.z)) return;
    const coordinate = toCoordinate(intersection);
    first.coordinates[1] = [...coordinate];
    second.coordinates[1] = [...coordinate];
    sharedCrossingCoordinates.push(coordinate);
  });
  return sharedCrossingCoordinates;
}

function applyFeatureCoordinateUpdates(
  extractedFeatures: SourceFeature[],
  updates: FeatureCoordinateUpdate[],
) {
  if (!updates.length) return false;
  const featureByKey = new Map<string, SourceFeature>();
  extractedFeatures.forEach(feature => {
    featureByKey.set(`${feature.collectionId}\0${feature.featureIndex}`, feature);
  });
  let applied = false;
  updates.forEach(update => {
    const feature = featureByKey.get(`${update.collectionId}\0${update.featureIndex}`);
    if (!feature) return;
    const coordinateIndex = feature.coordinates.findIndex(coordinate =>
      coordinateDistanceMeters(coordinate, update.oldCoordinate) < 0.02
    );
    if (coordinateIndex === -1) return;
    feature.coordinates[coordinateIndex] = update.newCoordinate;
    applied = true;
  });
  return applied;
}

function createDoubleSlipFeatures(
  chains: SourceChain[],
  edges: SourceEdge[],
  chainCoordinates: Position[][],
  originCoordinate: Position,
  anchors: DoubleSlipAnchor[],
  nodes: Position[] = [],
) {
  if (!anchors.length) return [];
  const { toLocal, toCoordinate } = createLocalProjection(originCoordinate);
  const result: SourceFeature[] = [];
  let syntheticIndex = 0;

  const getPropertiesText = (properties: Record<string, unknown>) => [
    properties.name,
    properties.operator,
    properties['operator:en'],
    properties.network,
  ].filter(value => typeof value === 'string').join(' ');

  type ChainInfo = {
    coordinates: Position[];
    local: LocalVector[];
    gaugeMm: number;
    operatorTexts: string[];
  };

  const chainInfos: (ChainInfo | undefined)[] = chains.map((chain, chainIndex) => {
    const coordinates = chainCoordinates[chainIndex];
    if (!coordinates || coordinates.length < 2) return undefined;
    const gaugeMm = edges[chain.edges[0].edgeIndex].gauge;
    return {
      coordinates,
      local: coordinates.map(toLocal),
      gaugeMm,
      operatorTexts: chain.edges.map(orientedEdge =>
        getPropertiesText(edges[orientedEdge.edgeIndex].feature.properties)
      ),
    };
  });

  const getChainAnchorMatch = (info: ChainInfo, anchor: DoubleSlipAnchor) => {
    let matched = false;
    let foreign = false;
    info.operatorTexts.forEach(text => {
      if (!text) return;
      if (anchor.operatorTokens.some(token => text.includes(token))) matched = true;
      else foreign = true;
    });
    return { matched, allowed: !foreign };
  };

  type LocalSegment = {
    chainIndex: number;
    segmentIndex: number;
    a: LocalVector;
    b: LocalVector;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  const cellSize = 30;
  const segmentsByCell = new Map<string, LocalSegment[]>();
  const segments: LocalSegment[] = [];

  chainInfos.forEach((info, chainIndex) => {
    if (!info) return;
    const local = info.local;
    for (let segmentIndex = 0; segmentIndex < local.length - 1; segmentIndex++) {
      const a = local[segmentIndex];
      const b = local[segmentIndex + 1];
      if (Math.hypot(b.x - a.x, b.z - a.z) < 0.05) continue;
      const minX = Math.min(a.x, b.x);
      const maxX = Math.max(a.x, b.x);
      const minZ = Math.min(a.z, b.z);
      const maxZ = Math.max(a.z, b.z);
      const nearAnchor = anchors.some(anchor => {
        const dx = Math.max(minX - anchor.x, 0, anchor.x - maxX);
        const dz = Math.max(minZ - anchor.z, 0, anchor.z - maxZ);
        return Math.hypot(dx, dz) <= doubleSlipStationRadiusMeters;
      });
      if (!nearAnchor) continue;
      const segment: LocalSegment = {
        chainIndex,
        segmentIndex,
        a,
        b,
        minX,
        maxX,
        minZ,
        maxZ,
      };
      segments.push(segment);
      const minCellX = Math.floor(minX / cellSize);
      const maxCellX = Math.floor(maxX / cellSize);
      const minCellZ = Math.floor(minZ / cellSize);
      const maxCellZ = Math.floor(maxZ / cellSize);
      for (let x = minCellX; x <= maxCellX; x++) {
        for (let z = minCellZ; z <= maxCellZ; z++) {
          const key = `${x}:${z}`;
          const bucket = segmentsByCell.get(key);
          if (bucket) bucket.push(segment);
          else segmentsByCell.set(key, [segment]);
        }
      }
    }
  });

  type DoubleSlipArm = {
    chainIndex: number;
    path: Position[];
    length: number;
    outward: LocalVector;
  };
  type IntersectionCandidate = {
    firstChainIndex: number;
    secondChainIndex: number;
    point: LocalVector;
    coordinate: Position;
    firstSegmentIndex: number;
    firstT: number;
    secondSegmentIndex: number;
    secondT: number;
  };

  const buildArms = (
    info: ChainInfo,
    chainIndex: number,
    segmentIndex: number,
    t: number,
    point: LocalVector,
    coordinate: Position,
  ): DoubleSlipArm[] => {
    const coordinates = info.coordinates;
    let forwardStart: number;
    let backwardStart: number;
    if (t <= 1e-6) {
      forwardStart = segmentIndex + 1;
      backwardStart = segmentIndex - 1;
    } else if (1 - 1e-6 <= t) {
      forwardStart = segmentIndex + 2;
      backwardStart = segmentIndex;
    } else {
      forwardStart = segmentIndex + 1;
      backwardStart = segmentIndex;
    }

    const forwardPath: Position[] = [coordinate];
    for (let index = forwardStart; index < coordinates.length; index++)
      pushIfFar(forwardPath, coordinates[index]);
    const backwardPath: Position[] = [coordinate];
    for (let index = backwardStart; 0 <= index; index--)
      pushIfFar(backwardPath, coordinates[index]);

    const createArm = (path: Position[]): DoubleSlipArm | undefined => {
      let length = 0;
      for (let index = 1; index < path.length; index++)
        length += coordinateDistanceMeters(path[index - 1], path[index]);
      if (length < 0.5) return undefined;
      const sample = getPointAlongPath(path, Math.min(5, length * 0.5), toLocal);
      const outward = normalizeLocal({
        x: sample.local.x - point.x,
        z: sample.local.z - point.z,
      });
      return { chainIndex, path, length, outward };
    };

    return [createArm(forwardPath), createArm(backwardPath)]
      .filter((arm): arm is DoubleSlipArm => arm !== undefined);
  };

  const intersections: IntersectionCandidate[] = [];
  const checkedSegmentPairs = new Set<string>();
  const intersectionsByChainPair = new Map<string, IntersectionCandidate[]>();

  segmentsByCell.forEach(bucket => {
    if (bucket.length < 2 || 400 < bucket.length) return;
    for (let firstIndex = 0; firstIndex < bucket.length; firstIndex++) {
      for (let secondIndex = firstIndex + 1; secondIndex < bucket.length; secondIndex++) {
        let first = bucket[firstIndex];
        let second = bucket[secondIndex];
        if (first.chainIndex === second.chainIndex) continue;
        if (first.chainIndex > second.chainIndex) {
          const swap = first;
          first = second;
          second = swap;
        }
        const segmentKey = `${first.chainIndex}:${first.segmentIndex}|${second.chainIndex}:${second.segmentIndex}`;
        if (checkedSegmentPairs.has(segmentKey)) continue;
        checkedSegmentPairs.add(segmentKey);

        const firstInfo = chainInfos[first.chainIndex];
        const secondInfo = chainInfos[second.chainIndex];
        if (!firstInfo || !secondInfo || firstInfo.gaugeMm !== secondInfo.gaugeMm)
          continue;

        const rx = first.b.x - first.a.x;
        const rz = first.b.z - first.a.z;
        const sx = second.b.x - second.a.x;
        const sz = second.b.z - second.a.z;
        const denominator = rx * sz - rz * sx;
        if (Math.abs(denominator) < 1e-9) continue;
        const qx = second.a.x - first.a.x;
        const qz = second.a.z - first.a.z;
        const t = (qx * sz - qz * sx) / denominator;
        const u = (qx * rz - qz * rx) / denominator;
        const epsilon = 1e-6;
        if (t < -epsilon || 1 + epsilon < t || u < -epsilon || 1 + epsilon < u)
          continue;
        const clampedT = Math.max(0, Math.min(1, t));
        const clampedU = Math.max(0, Math.min(1, u));
        const point = {
          x: first.a.x + rx * clampedT,
          z: first.a.z + rz * clampedT,
        };
        const nearAnchor = anchors.some(anchor =>
          Math.hypot(point.x - anchor.x, point.z - anchor.z) <= doubleSlipStationRadiusMeters
        );
        if (!nearAnchor) continue;

        const pairKey = `${first.chainIndex}:${second.chainIndex}`;
        const pairList = intersectionsByChainPair.get(pairKey) ?? [];
        const duplicate = pairList.some(existing =>
          Math.hypot(existing.point.x - point.x, existing.point.z - point.z) < 0.5
        );
        if (duplicate) continue;
        const candidate: IntersectionCandidate = {
          firstChainIndex: first.chainIndex,
          secondChainIndex: second.chainIndex,
          point,
          coordinate: toCoordinate(point),
          firstSegmentIndex: first.segmentIndex,
          firstT: clampedT,
          secondSegmentIndex: second.segmentIndex,
          secondT: clampedU,
        };
        pairList.push(candidate);
        intersectionsByChainPair.set(pairKey, pairList);
        intersections.push(candidate);
      }
    }
  });

  const hasAlternativeRoute = (
    firstChainIndex: number,
    secondChainIndex: number,
    firstArm: DoubleSlipArm,
    secondArm: DoubleSlipArm,
  ) => {
    const firstEnd = firstArm.path[firstArm.path.length - 1];
    const secondEnd = secondArm.path[secondArm.path.length - 1];
    const tolerance = 2;
    return chainInfos.some((info, chainIndex) => {
      if (!info || chainIndex === firstChainIndex || chainIndex === secondChainIndex)
        return false;
      const start = info.coordinates[0];
      const end = info.coordinates[info.coordinates.length - 1];
      const startToFirst = coordinateDistanceMeters(start, firstEnd);
      const endToSecond = coordinateDistanceMeters(end, secondEnd);
      if (startToFirst <= tolerance && endToSecond <= tolerance) return true;
      const startToSecond = coordinateDistanceMeters(start, secondEnd);
      const endToFirst = coordinateDistanceMeters(end, firstEnd);
      return startToSecond <= tolerance && endToFirst <= tolerance;
    });
  };

  const buildSlipCurve = (
    backwardArm: DoubleSlipArm,
    forwardArm: DoubleSlipArm,
    gaugeMm: number,
  ): Position[] | undefined => {
    const mainDirection = {
      x: -backwardArm.outward.x,
      z: -backwardArm.outward.z,
    };
    const dot = Math.max(-1, Math.min(1, dotLocal(mainDirection, forwardArm.outward)));
    const angle = Math.acos(dot);
    if (angle < 0.5 * Math.PI / 180) return undefined;
    const switchNumber = 1 / Math.tan(angle);
    if (switchNumber < standardSwitchNumbers[0] || 60 < switchNumber) return undefined;
    const tangentDistance = (gaugeMm / 1000) / Math.sin(angle);
    const radius = tangentDistance / Math.tan(angle / 2);
    if (!Number.isFinite(radius) || radius < 30 || maxAlignmentCurveRadius < radius)
      return undefined;
    if (backwardArm.length + 0.05 < tangentDistance
      || forwardArm.length + 0.05 < tangentDistance)
      return undefined;

    const backwardSlice = sliceOutwardPathUntilDistance(
      backwardArm.path,
      tangentDistance,
      originCoordinate,
    );
    const toe = backwardSlice[backwardSlice.length - 1];
    const forwardSlice = sliceOutwardPathUntilDistance(
      forwardArm.path,
      tangentDistance,
      originCoordinate,
    );
    const target = forwardSlice[forwardSlice.length - 1];
    const backwardSample = getPointAlongPath(
      backwardArm.path,
      tangentDistance,
      toLocal,
    );
    const forwardSample = getPointAlongPath(
      forwardArm.path,
      tangentDistance,
      toLocal,
    );
    const startDirection = normalizeLocal({
      x: -backwardSample.direction.x,
      z: -backwardSample.direction.z,
    });
    const endDirection = normalizeLocal(forwardSample.direction);
    const curve = sampleTurnoutCurve(
      toLocal(toe),
      startDirection,
      toLocal(target),
      endDirection,
    ).map(toCoordinate);
    curve[0] = toe;
    curve[curve.length - 1] = target;
    return curve;
  };

  const pushSlipCurves = (curves: Position[][], gaugeMm: number) => {
    curves.forEach(coordinates => {
      result.push({
        collectionId: 'synthetic-slip',
        featureIndex: syntheticIndex++,
        partIndex: 0,
        coordinates,
        properties: { railway: 'rail', gauge: String(gaugeMm) },
        synthetic: true,
      });
    });
  };

  intersections.forEach(intersection => {
    const firstInfo = chainInfos[intersection.firstChainIndex];
    const secondInfo = chainInfos[intersection.secondChainIndex];
    if (!firstInfo || !secondInfo) return;

    const anchorAllowed = anchors.some(anchor => {
      if (Math.hypot(intersection.point.x - anchor.x, intersection.point.z - anchor.z)
        > doubleSlipStationRadiusMeters)
        return false;
      const firstMatch = getChainAnchorMatch(firstInfo, anchor);
      const secondMatch = getChainAnchorMatch(secondInfo, anchor);
      return firstMatch.allowed && secondMatch.allowed
        && (firstMatch.matched || secondMatch.matched);
    });
    if (!anchorAllowed) return;

    const firstArms = buildArms(
      firstInfo,
      intersection.firstChainIndex,
      intersection.firstSegmentIndex,
      intersection.firstT,
      intersection.point,
      intersection.coordinate,
    );
    const secondArms = buildArms(
      secondInfo,
      intersection.secondChainIndex,
      intersection.secondSegmentIndex,
      intersection.secondT,
      intersection.point,
      intersection.coordinate,
    );
    if (firstArms.length !== 2 || secondArms.length !== 2) return;

    const crossPairs: [DoubleSlipArm, DoubleSlipArm][] = [];
    firstArms.forEach(firstArm => {
      secondArms.forEach(secondArm => {
        if (dotLocal(firstArm.outward, secondArm.outward) < -0.5)
          crossPairs.push([firstArm, secondArm]);
      });
    });
    if (crossPairs.length !== 2) return;

    const curves: Position[][] = [];
    for (const [backwardArm, forwardArm] of crossPairs) {
      if (hasAlternativeRoute(
        intersection.firstChainIndex,
        intersection.secondChainIndex,
        backwardArm,
        forwardArm,
      ))
        continue;
      const curve = buildSlipCurve(backwardArm, forwardArm, firstInfo.gaugeMm);
      if (!curve) return;
      curves.push(curve);
    }
    pushSlipCurves(curves, firstInfo.gaugeMm);
  });

  if (nodes.length) {
    const endpointsByNode = new Map<number, {
      chainIndex: number;
      side: 'start' | 'end';
    }[]>();
    const addEndpoint = (nodeIndex: number, chainIndex: number, side: 'start' | 'end') => {
      const endpoints = endpointsByNode.get(nodeIndex);
      const value = { chainIndex, side };
      if (endpoints) endpoints.push(value);
      else endpointsByNode.set(nodeIndex, [value]);
    };
    chains.forEach((chain, chainIndex) => {
      if (chain.closed && chain.startNode === chain.endNode) return;
      addEndpoint(chain.startNode, chainIndex, 'start');
      addEndpoint(chain.endNode, chainIndex, 'end');
    });

    endpointsByNode.forEach((endpoints, nodeIndex) => {
      if (endpoints.length !== 4) return;
      const nodeCoordinate = nodes[nodeIndex];
      if (!nodeCoordinate) return;
      const nodeLocal = toLocal(nodeCoordinate);
      const nearAnchor = anchors.some(anchor =>
        Math.hypot(nodeLocal.x - anchor.x, nodeLocal.z - anchor.z)
          <= doubleSlipStationRadiusMeters
      );
      if (!nearAnchor) return;

      let gaugeMm: number | undefined;
      const arms: DoubleSlipArm[] = [];
      const armChainInfos: ChainInfo[] = [];
      const sourceEndpoints: Position[] = [];
      let valid = true;
      endpoints.forEach(endpoint => {
        const info = chainInfos[endpoint.chainIndex];
        if (!info) {
          valid = false;
          return;
        }
        if (gaugeMm === undefined) gaugeMm = info.gaugeMm;
        else if (gaugeMm !== info.gaugeMm) valid = false;
        const path = endpoint.side === 'start'
          ? [...info.coordinates]
          : [...info.coordinates].reverse();
        let armLength = 0;
        for (let index = 1; index < path.length; index++)
          armLength += coordinateDistanceMeters(path[index - 1], path[index]);
        if (armLength < 0.5) {
          valid = false;
          return;
        }
        const sample = getPointAlongPath(
          path,
          Math.min(5, armLength * 0.5),
          toLocal,
        );
        const pathStartLocal = toLocal(path[0]);
        const outward = normalizeLocal({
          x: sample.local.x - pathStartLocal.x,
          z: sample.local.z - pathStartLocal.z,
        });
        if (Math.hypot(outward.x, outward.z) < 1e-6) {
          valid = false;
          return;
        }
        arms.push({
          chainIndex: endpoint.chainIndex,
          path,
          length: armLength,
          outward,
        });
        armChainInfos.push(info);

        const chain = chains[endpoint.chainIndex];
        const orientedEdge = endpoint.side === 'start'
          ? chain.edges[0]
          : chain.edges[chain.edges.length - 1];
        const source = edges[orientedEdge.edgeIndex].feature.coordinates;
        sourceEndpoints.push(endpoint.side === 'start'
          ? source[orientedEdge.reversed ? source.length - 1 : 0]
          : source[orientedEdge.reversed ? 0 : source.length - 1]);
      });
      if (!valid || !gaugeMm || arms.length !== 4) return;
      if (sourceEndpoints.some((first, firstIndex) =>
        sourceEndpoints.some((second, secondIndex) =>
          firstIndex < secondIndex && 0.25 < coordinateDistanceMeters(first, second)
        )
      )) return;

      const anchorAllowed = anchors.some(anchor => {
        if (Math.hypot(nodeLocal.x - anchor.x, nodeLocal.z - anchor.z)
          > doubleSlipStationRadiusMeters)
          return false;
        let matched = false;
        let allowed = true;
        armChainInfos.forEach((info, index) => {
          const result = getChainAnchorMatch(info, anchor);
          if (!result.allowed) allowed = false;
          else if (result.matched) matched = true;
          void index;
        });
        return allowed && matched;
      });
      if (!anchorAllowed) return;

      const linePairs = pairOppositeArms(arms);
      if (!linePairs) return;
      const crossPairs: [DoubleSlipArm, DoubleSlipArm][] = [];
      for (const first of linePairs[0]) {
        for (const second of linePairs[1]) {
          if (dotLocal(first.outward, second.outward) < -0.5)
            crossPairs.push([first, second]);
        }
      }
      if (crossPairs.length !== 2) return;

      const curves: Position[][] = [];
      for (const [backwardArm, forwardArm] of crossPairs) {
        if (hasAlternativeRoute(
          backwardArm.chainIndex,
          forwardArm.chainIndex,
          backwardArm,
          forwardArm,
        ))
          continue;
        const curve = buildSlipCurve(backwardArm, forwardArm, gaugeMm);
        if (!curve) return;
        curves.push(curve);
      }
      pushSlipCurves(curves, gaugeMm);
    });
  }

  return result;
}
function pushIfFar(list: Position[], point: Position) {
  const previous = list[list.length - 1];
  if (!previous || 0.01 < coordinateDistanceMeters(previous, point))
    list.push(point);
}

function applyOutwardModification(
  outwardPath: Position[],
  modification: OutwardModification,
  originCoordinate: Position,
) {
  const { toLocal } = createLocalProjection(originCoordinate);
  const result = [...modification.prefix];
  if (modification.keepAfterDistance <= 0) {
    outwardPath.forEach(point => pushIfFar(result, point));
    return result;
  }

  const localPoints = outwardPath.map(toLocal);
  let accumulated = 0;
  for (let index = 1; index < outwardPath.length; index++) {
    const start = localPoints[index - 1];
    const end = localPoints[index];
    const segmentLength = Math.hypot(end.x - start.x, end.z - start.z);
    if (segmentLength < 1e-9) continue;
    if (accumulated + segmentLength < modification.keepAfterDistance) {
      accumulated += segmentLength;
      continue;
    }

    const t = Math.max(0, Math.min(1,
      (modification.keepAfterDistance - accumulated) / segmentLength,
    ));
    const interpolated: Position = t <= 1e-6
      ? outwardPath[index - 1]
      : 1 - 1e-6 <= t
        ? outwardPath[index]
        : [
          outwardPath[index - 1][0] + (outwardPath[index][0] - outwardPath[index - 1][0]) * t,
          outwardPath[index - 1][1] + (outwardPath[index][1] - outwardPath[index - 1][1]) * t,
        ];
    pushIfFar(result, interpolated);
    for (let next = index; next < outwardPath.length; next++)
      pushIfFar(result, outwardPath[next]);
    return result;
  }

  return result;
}

function smoothBranchNodeFallback(
  classification: BranchNodeClassification,
  chainCoordinates: Position[][],
  originCoordinate: Position,
  defaultGaugeMm: number,
  skipChains?: Set<number>,
  onBlend?: (chainIndex: number, side: 'start' | 'end', distance: number) => void,
  lockedChains?: Set<number>,
) {
  const { references } = classification;
  if (references.length < 2) return;

  let pivotIndex = 0;
  let throughIndex = 1;
  if (classification.throughPairs.length === 1) {
    [pivotIndex, throughIndex] = classification.throughPairs[0];
  } else {
    let minimumDot = Infinity;
    for (let first = 0; first < references.length; first++) {
      for (let second = first + 1; second < references.length; second++) {
        const dot = dotLocal(references[first].outward, references[second].outward);
        if (dot < minimumDot) {
          minimumDot = dot;
          pivotIndex = first;
          throughIndex = second;
        }
      }
    }
  }

  const axis = normalizeLocal({
    x: references[throughIndex].outward.x - references[pivotIndex].outward.x,
    z: references[throughIndex].outward.z - references[pivotIndex].outward.z,
  });
  if (Math.hypot(axis.x, axis.z) < 1e-6) return;

  references.forEach((reference, index) => {
    if (skipChains?.has(reference.chainIndex)) return;
    const isThrough = index === pivotIndex || index === throughIndex;
    if (isThrough) {
      const dot = dotLocal(reference.outward, axis);
      const desiredOutward = dot >= 0 ? axis : { x: -axis.x, z: -axis.z };
      const blendLength = lockedChains?.has(reference.chainIndex)
        ? Math.max(0, Math.min(25, reference.length - 6))
        : 25;
      if (blendLength <= 0.5) return;
      chainCoordinates[reference.chainIndex] = blendChainEndpoint(
        chainCoordinates[reference.chainIndex],
        reference.side,
        desiredOutward,
        blendLength,
        originCoordinate,
      );
      onBlend?.(reference.chainIndex, reference.side, blendLength);
      return;
    }

    const axisDot = dotLocal(reference.outward, axis);
    const referenceDirection = axisDot >= 0 ? axis : { x: -axis.x, z: -axis.z };
    const dot = Math.max(-1, Math.min(1, dotLocal(referenceDirection, reference.outward)));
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
    const gaugeMm = reference.gaugeMm || defaultGaugeMm;
    const radius = 2 * (gaugeMm / 1000) * switchNumber * switchNumber;
    const nominalLeadLength = Math.min(80, Math.max(12, radius * switchAngle));
    const leadLength = lockedChains?.has(reference.chainIndex)
      ? Math.max(0, Math.min(nominalLeadLength, reference.length - 6))
      : nominalLeadLength;
    if (leadLength <= 0.5) return;
    chainCoordinates[reference.chainIndex] = blendChainEndpoint(
      chainCoordinates[reference.chainIndex],
      reference.side,
      referenceDirection,
      leadLength,
      originCoordinate,
      1 / radius,
    );
    onBlend?.(reference.chainIndex, reference.side, leadLength);
  });
}

function smoothBranchJunctions(
  chains: SourceChain[],
  edges: SourceEdge[],
  chainCoordinates: Position[][],
  branchNodes: Map<number, ChainEndpoint[]>,
  nodes: Position[],
  originCoordinate: Position,
  defaultGaugeMm: number,
  lockedChains: Set<number> = new Set(),
) {
  const chainLengths = chainCoordinates.map(coordinates => {
    let length = 0;
    for (let index = 1; index < coordinates.length; index++)
      length += coordinateDistanceMeters(coordinates[index - 1], coordinates[index]);
    return length;
  });
  const classifications = new Map<number, BranchNodeClassification>();
  const plans: TurnoutPlan[] = [];
  const turnoutRanges = new Map<number, { start: number; end: number }>();
  const recordTurnoutRange = (
    chainIndex: number,
    side: 'start' | 'end',
    distance: number,
  ) => {
    if (distance <= 0) return;
    const range = turnoutRanges.get(chainIndex) ?? { start: 0, end: 0 };
    range[side] = Math.max(range[side], distance);
    turnoutRanges.set(chainIndex, range);
  };

  branchNodes.forEach((endpoints, nodeIndex) => {
    const references = buildBranchReferences(
      chains,
      edges,
      chainCoordinates,
      endpoints,
      nodes[nodeIndex],
      originCoordinate,
    );
    if (references.length < 2) return;
    if (references.some(reference => reference.synthetic)) return;
    const classification = classifyBranchNode(references);
    classifications.set(nodeIndex, classification);
    const plan = createTurnoutPlan(nodeIndex, nodes[nodeIndex], classification, originCoordinate);
    if (plan) plans.push(plan);
  });

  const modifications = new Map<number, ChainModification>();
  const consumed = new Map<number, number>();
  const appliedNodes = new Set<number>();

  plans.forEach(plan => {
    const { references } = plan.classification;
    const backward = references[plan.backwardIndex];
    const forward = references[plan.forwardIndex];
    const branch = references[plan.branchIndex];
    const planModifications: {
      chainIndex: number;
      side: 'start' | 'end';
      modification: OutwardModification;
    }[] = [
      {
        chainIndex: backward.chainIndex,
        side: backward.side,
        modification: { prefix: [plan.toe], keepAfterDistance: plan.mainTrimDistance },
      },
      {
        chainIndex: forward.chainIndex,
        side: forward.side,
        modification: { prefix: plan.mainAfterPrefix, keepAfterDistance: 0 },
      },
      {
        chainIndex: branch.chainIndex,
        side: branch.side,
        modification: { prefix: plan.arcPositions, keepAfterDistance: plan.branchKeepDistance },
      },
    ];

    const additions = new Map<number, number>();
    let valid = true;
    planModifications.forEach(modification => {
      const existing = modifications.get(modification.chainIndex);
      if (existing?.[modification.side]) valid = false;
      if (modification.modification.keepAfterDistance <= 0) return;
      additions.set(
        modification.chainIndex,
        (additions.get(modification.chainIndex) ?? 0)
          + modification.modification.keepAfterDistance,
      );
    });
    additions.forEach((amount, chainIndex) => {
      const minimumRemaining = lockedChains.has(chainIndex) ? 6 : 1;
      if (chainLengths[chainIndex] - minimumRemaining
        < (consumed.get(chainIndex) ?? 0) + amount)
        valid = false;
    });
    if (!valid) return;

    additions.forEach((amount, chainIndex) => {
      consumed.set(chainIndex, (consumed.get(chainIndex) ?? 0) + amount);
    });
    planModifications.forEach(modification => {
      const entry = modifications.get(modification.chainIndex) ?? {};
      entry[modification.side] = modification.modification;
      modifications.set(modification.chainIndex, entry);
    });
    appliedNodes.add(plan.nodeIndex);
  });

  if (modifications.size) {
    const originalCoordinates = chainCoordinates.map(coordinates => coordinates);
    const nextCoordinates = [...chainCoordinates];
    modifications.forEach((modification, chainIndex) => {
      const original = originalCoordinates[chainIndex];
      if (modification.start && modification.end) {
        const withStart = applyOutwardModification(
          original,
          modification.start,
          originCoordinate,
        );
        const withEnd = applyOutwardModification(
          [...withStart].reverse(),
          modification.end,
          originCoordinate,
        );
        nextCoordinates[chainIndex] = withEnd.reverse();
      } else if (modification.start) {
        nextCoordinates[chainIndex] = applyOutwardModification(
          original,
          modification.start,
          originCoordinate,
        );
      } else if (modification.end) {
        const outward = [...original].reverse();
        nextCoordinates[chainIndex] = applyOutwardModification(
          outward,
          modification.end,
          originCoordinate,
        ).reverse();
      }
    });
    nextCoordinates.forEach((coordinates, index) => {
      chainCoordinates[index] = coordinates;
    });
    modifications.forEach((modification, chainIndex) => {
      for (const side of ['start', 'end'] as const) {
        const applied = modification[side];
        if (!applied) continue;
        let prefixLength = 0;
        for (let index = 1; index < applied.prefix.length; index++)
          prefixLength += coordinateDistanceMeters(
            applied.prefix[index - 1],
            applied.prefix[index],
          );
        recordTurnoutRange(chainIndex, side, prefixLength);
      }
    });
  }

  branchNodes.forEach((_, nodeIndex) => {
    if (appliedNodes.has(nodeIndex)) return;
    const classification = classifications.get(nodeIndex);
    if (!classification) return;
    if (classification.references.length !== 3) return;
    if (2 <= classification.throughPairs.length) return;
    smoothBranchNodeFallback(
      classification,
      chainCoordinates,
      originCoordinate,
      defaultGaugeMm,
      new Set(modifications.keys()),
      recordTurnoutRange,
      lockedChains,
    );
  });

  return turnoutRanges;
}

function harmonizeTrackCants(
  tracks: { [id: string]: SerializableTrack },
  switches: { [id: string]: Switch },
  turnoutTrackIds: Set<string>,
) {
  const ids = Object.keys(tracks);
  const indexById = new Map<string, number>();
  ids.forEach((id, index) => indexById.set(id, index));

  const parents = new Int32Array(ids.length * 2);
  for (let index = 0; index < parents.length; index++) parents[index] = index;

  const find = (value: number) => {
    let root = value;
    while (parents[root] !== root) root = parents[root];
    while (parents[value] !== value) {
      const next = parents[value];
      parents[value] = root;
      value = next;
    }
    return root;
  };
  const union = (first: number, second: number) => {
    const firstRoot = find(first);
    const secondRoot = find(second);
    if (firstRoot !== secondRoot) parents[secondRoot] = firstRoot;
  };
  const endpointIndex = (trackIndex: number, side: 'start' | 'end') =>
    trackIndex * 2 + (side === 'start' ? 0 : 1);

  const switchEndpointGroups = new Map<string, number[]>();
  const addSwitchEndpoint = (switchId: string, endpoint: number) => {
    const endpoints = switchEndpointGroups.get(switchId);
    if (endpoints) endpoints.push(endpoint);
    else switchEndpointGroups.set(switchId, [endpoint]);
  };

  ids.forEach((id, trackIndex) => {
    const track = tracks[id];
    for (const side of ['start', 'end'] as const) {
      const isEnd = side === 'end';
      const target = isEnd
        ? track.idOfTrackOrSwitchConnectedFromEnd
        : track.idOfTrackOrSwitchConnectedFromStart;
      if (!target) continue;
      const endpoint = endpointIndex(trackIndex, side);
      if (switches[target]) {
        addSwitchEndpoint(target, endpoint);
        continue;
      }
      const targetTrack = tracks[target];
      if (!targetTrack) continue;
      let targetIsEnd: boolean;
      if (targetTrack.idOfTrackOrSwitchConnectedFromStart === id) targetIsEnd = false;
      else if (targetTrack.idOfTrackOrSwitchConnectedFromEnd === id) targetIsEnd = true;
      else targetIsEnd = isEnd
        ? track.connectedFromEndIsToEnd
        : track.connectedFromStartIsToEnd;
      union(endpoint, endpointIndex(indexById.get(target)!, targetIsEnd ? 'end' : 'start'));
    }
  });

  Object.entries(switches).forEach(([switchId, railroadSwitch]) => {
    const endpoints = [...(switchEndpointGroups.get(switchId) ?? [])];
    railroadSwitch.connectedTrackIds.forEach((trackId, index) => {
      const trackIndex = indexById.get(trackId);
      if (trackIndex === undefined) return;
      endpoints.push(endpointIndex(trackIndex, railroadSwitch.isConnectedToEnd[index] ? 'end' : 'start'));
    });
    if (endpoints.length < 2) return;
    endpoints.slice(1).forEach(endpoint => union(endpoints[0], endpoint));
  });

  const zeroEndpoints = new Set<number>();
  turnoutTrackIds.forEach(trackId => {
    const trackIndex = indexById.get(trackId);
    if (trackIndex === undefined) return;
    zeroEndpoints.add(endpointIndex(trackIndex, 'start'));
    zeroEndpoints.add(endpointIndex(trackIndex, 'end'));
  });
  switchEndpointGroups.forEach(endpoints => endpoints.forEach(endpoint => zeroEndpoints.add(endpoint)));

  const zeroRoots = new Set<number>();
  zeroEndpoints.forEach(endpoint => zeroRoots.add(find(endpoint)));

  const groupValues = new Map<number, number[]>();
  ids.forEach((id, trackIndex) => {
    if (turnoutTrackIds.has(id)) return;
    const track = tracks[id];
    const transitionCurves = (
      track as SerializableTrack & { transitionCurves?: unknown[] }
    ).transitionCurves;
    const curved = track.radius !== 0 || Boolean(transitionCurves?.length);
    if (!curved) return;
    const startRoot = find(endpointIndex(trackIndex, 'start'));
    const endRoot = find(endpointIndex(trackIndex, 'end'));
    if (!zeroRoots.has(startRoot)) {
      const values = groupValues.get(startRoot) ?? [];
      values.push(track.beginCant);
      groupValues.set(startRoot, values);
    }
    if (!zeroRoots.has(endRoot)) {
      const values = groupValues.get(endRoot) ?? [];
      values.push(track.endCant);
      groupValues.set(endRoot, values);
    }
  });

  const rootValues = new Map<number, number>();
  groupValues.forEach((values, root) => {
    const nonZero = values.filter(value => Math.abs(value) > 1e-9);
    const source = nonZero.length ? nonZero : values;
    const average = source.reduce((sum, value) => sum + value, 0) / source.length;
    rootValues.set(root, Math.abs(average) < 1e-9 ? 0 : average);
  });

  ids.forEach((id, trackIndex) => {
    const track = tracks[id];
    if (turnoutTrackIds.has(id)) {
      track.beginCant = 0;
      track.endCant = 0;
      return;
    }
    const startRoot = find(endpointIndex(trackIndex, 'start'));
    const endRoot = find(endpointIndex(trackIndex, 'end'));
    track.beginCant = zeroRoots.has(startRoot) ? 0 : (rootValues.get(startRoot) ?? 0);
    track.endCant = zeroRoots.has(endRoot) ? 0 : (rootValues.get(endRoot) ?? 0);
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

type LocalPoint = { x: number; z: number };

function toLocalPoint(coordinate: Position, originCoordinate: Position): LocalPoint {
  const position = getRelativePosition(coordinate, originCoordinate);
  return { x: position.x, z: position.z };
}

function fromLocalPoint(point: LocalPoint, originCoordinate: Position): Position {
  return getCoordinateFromRelativePosition(
    new THREE.Vector3(point.x, 0, point.z),
    originCoordinate,
  );
}

function getReferenceSample(
  reference: LocalPoint[],
  distances: number[],
  station: number,
): { point: LocalPoint; direction: LocalPoint } {
  const total = distances[distances.length - 1];
  const targetStation = Math.max(0, Math.min(total, station));
  let index = 0;
  while (
    index + 1 < distances.length - 1
    && distances[index + 1] < targetStation
  ) index++;
  const start = reference[index];
  const end = reference[index + 1];
  const segmentLength = distances[index + 1] - distances[index];
  const t = segmentLength > 1e-9
    ? (targetStation - distances[index]) / segmentLength
    : 0;
  const point = {
    x: start.x + (end.x - start.x) * t,
    z: start.z + (end.z - start.z) * t,
  };
  const length = Math.hypot(end.x - start.x, end.z - start.z);
  const direction = length > 1e-9
    ? { x: (end.x - start.x) / length, z: (end.z - start.z) / length }
    : { x: 1, z: 0 };
  return { point, direction };
}

function projectOntoReference(
  point: LocalPoint,
  reference: LocalPoint[],
  distances: number[],
): { station: number; point: LocalPoint; direction: LocalPoint } {
  let bestDistance = Infinity;
  let bestStation = 0;
  let bestPoint: LocalPoint = reference[0];
  let bestDirection: LocalPoint = { x: 1, z: 0 };
  for (let index = 1; index < reference.length; index++) {
    const start = reference[index - 1];
    const end = reference[index];
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const lengthSquared = dx * dx + dz * dz;
    if (lengthSquared < 1e-9) continue;
    const t = Math.max(0, Math.min(1,
      ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared,
    ));
    const projected = { x: start.x + dx * t, z: start.z + dz * t };
    const distance = Math.hypot(point.x - projected.x, point.z - projected.z);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestStation = distances[index - 1] + Math.sqrt(lengthSquared) * t;
      bestPoint = projected;
      const length = Math.sqrt(lengthSquared);
      bestDirection = { x: dx / length, z: dz / length };
    }
  }
  return { station: bestStation, point: bestPoint, direction: bestDirection };
}

function smoothStep(t: number) {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * (3 - 2 * clamped);
}

function applyParallelAnnotation(
  referenceCoordinates: Position[],
  targetCoordinates: Position[],
  annotation: ParallelAlignmentAnnotation,
  originCoordinate: Position,
): Position[] {
  if (referenceCoordinates.length < 2 || targetCoordinates.length < 2)
    return targetCoordinates;
  const reference = referenceCoordinates.map(coordinate =>
    toLocalPoint(coordinate, originCoordinate)
  );
  const target = targetCoordinates.map(coordinate =>
    toLocalPoint(coordinate, originCoordinate)
  );
  const distances = [0];
  for (let index = 1; index < reference.length; index++)
    distances.push(
      distances[index - 1]
        + Math.hypot(
          reference[index].x - reference[index - 1].x,
          reference[index].z - reference[index - 1].z,
        ),
    );
  const referenceTotal = distances[distances.length - 1];
  if (referenceTotal < 0.1) return targetCoordinates;

  const closed = 2 < target.length
    && Math.hypot(
      target[0].x - target[target.length - 1].x,
      target[0].z - target[target.length - 1].z,
    ) < 0.05;
  const startProjection = projectOntoReference(target[0], reference, distances);
  const endProjection = projectOntoReference(
    target[target.length - 1],
    reference,
    distances,
  );
  const referenceSelector = isCenterlineReference(annotation.reference)
    ? undefined
    : annotation.reference;
  let startStation = referenceSelector?.fromStation ?? startProjection.station;
  let endStation = referenceSelector?.toStation ?? endProjection.station;
  if (closed && referenceSelector?.fromStation === undefined
    && referenceSelector?.toStation === undefined) {
    startStation = 0;
    endStation = referenceTotal;
  }
  startStation = Math.max(0, Math.min(referenceTotal, startStation));
  endStation = Math.max(0, Math.min(referenceTotal, endStation));
  if (Math.abs(endStation - startStation) < 0.1)
    return targetCoordinates;

  let leftSign: number;
  if (annotation.side === 'left') leftSign = 1;
  else if (annotation.side === 'right') leftSign = -1;
  else {
    const middle = projectOntoReference(
      target[Math.floor(target.length / 2)],
      reference,
      distances,
    );
    const leftNormal = {
      x: middle.direction.z,
      z: -middle.direction.x,
    };
    const delta = {
      x: target[Math.floor(target.length / 2)].x - middle.point.x,
      z: target[Math.floor(target.length / 2)].z - middle.point.z,
    };
    leftSign = leftNormal.x * delta.x + leftNormal.z * delta.z >= 0 ? 1 : -1;
  }

  const distance = annotation.distance;
  const curveOffsetMode = annotation.curveOffsetMode ?? 'both';
  const vehicleOffsetConstant = annotation.vehicleOffsetConstant ?? 24000;
  const getCurveOffsetAdjustment = (station: number) => {
    if (curveOffsetMode === 'none') return 0;
    const before = getReferenceSample(reference, distances, station - 2);
    const after = getReferenceSample(reference, distances, station + 2);
    const cross = before.direction.x * after.direction.z
      - before.direction.z * after.direction.x;
    const dot = before.direction.x * after.direction.x
      + before.direction.z * after.direction.z;
    const angle = Math.atan2(cross, dot);
    const radius = Math.abs(angle) > 1e-5 ? 4 / Math.abs(angle) : undefined;
    if (!radius || radius < 1) return 0;
    const outerSideSign = Math.sign(cross) || 1;
    const outerIsTarget = leftSign === outerSideSign;
    const vehicleOffsetReference = calculateVehicleOffset(radius, vehicleOffsetConstant);
    const targetRadius = Math.max(
      1,
      radius + (outerIsTarget ? distance : -distance),
    );
    const vehicleOffsetTarget = calculateVehicleOffset(targetRadius, vehicleOffsetConstant);
    if (curveOffsetMode === 'both')
      return vehicleOffsetReference + vehicleOffsetTarget;
    if (curveOffsetMode === 'outer')
      return outerIsTarget ? vehicleOffsetTarget : vehicleOffsetReference;
    return outerIsTarget ? vehicleOffsetReference : vehicleOffsetTarget;
  };
  const span = Math.abs(endStation - startStation);
  const sampleCount = Math.max(2, Math.ceil(span / 2));
  const offsetPoints: LocalPoint[] = [];
  for (let index = 0; index <= sampleCount; index++) {
    const station = startStation + (endStation - startStation) * index / sampleCount;
    const sample = getReferenceSample(reference, distances, station);
    const leftNormal = {
      x: sample.direction.z,
      z: -sample.direction.x,
    };
    const sampleDistance = distance + getCurveOffsetAdjustment(station);
    offsetPoints.push({
      x: sample.point.x + leftNormal.x * leftSign * sampleDistance,
      z: sample.point.z + leftNormal.z * leftSign * sampleDistance,
    });
  }

  if (closed) {
    offsetPoints[offsetPoints.length - 1] = { ...offsetPoints[0] };
  } else {
    const cumulative = [0];
    for (let index = 1; index < offsetPoints.length; index++)
      cumulative.push(
        cumulative[index - 1]
          + Math.hypot(
            offsetPoints[index].x - offsetPoints[index - 1].x,
            offsetPoints[index].z - offsetPoints[index - 1].z,
          ),
      );
    const total = cumulative[cumulative.length - 1];
    const blendLength = Math.min(25, total * 0.25);
    if (blendLength > 0.01) {
      const startOriginal = target[0];
      const endOriginal = target[target.length - 1];
      for (let index = 0; index < offsetPoints.length; index++) {
        let blend = 0;
        let anchor = startOriginal;
        if (cumulative[index] < blendLength) {
          blend = smoothStep(cumulative[index] / blendLength);
          anchor = startOriginal;
        } else if (total - cumulative[index] < blendLength) {
          blend = smoothStep((total - cumulative[index]) / blendLength);
          anchor = endOriginal;
        }
        if (blend > 0) {
          offsetPoints[index] = {
            x: anchor.x + (offsetPoints[index].x - anchor.x) * blend,
            z: anchor.z + (offsetPoints[index].z - anchor.z) * blend,
          };
        }
      }
    }
  }

  return offsetPoints.map(point => fromLocalPoint(point, originCoordinate));
}

function buildCenterlineCoordinates(
  chainIndexes: number[],
  chainCoordinates: Position[][],
  originCoordinate: Position,
): Position[] {
  const localChains = chainIndexes
    .map(index => chainCoordinates[index])
    .filter((coordinates): coordinates is Position[] => coordinates.length >= 2)
    .map(coordinates => coordinates.map(coordinate =>
      toLocalPoint(coordinate, originCoordinate)
    ));
  if (!localChains.length) return [];
  if (localChains.length === 1)
    return localChains[0].map(point => fromLocalPoint(point, originCoordinate));

  const getDistances = (points: LocalPoint[]) => {
    const distances = [0];
    for (let index = 1; index < points.length; index++)
      distances.push(
        distances[index - 1]
          + Math.hypot(
            points[index].x - points[index - 1].x,
            points[index].z - points[index - 1].z,
          ),
      );
    return distances;
  };
  const base = localChains[0];
  const baseDistances = getDistances(base);
  const totalLength = baseDistances[baseDistances.length - 1];
  if (totalLength < 0.1) return [];
  const others = localChains.slice(1).map(points => ({
    points,
    distances: getDistances(points),
  }));
  const sampleCount = Math.max(2, Math.ceil(totalLength / 2));
  const centerline: LocalPoint[] = [];
  for (let index = 0; index <= sampleCount; index++) {
    const station = totalLength * index / sampleCount;
    const sample = getReferenceSample(base, baseDistances, station);
    let sumX = sample.point.x;
    let sumZ = sample.point.z;
    others.forEach(other => {
      const projected = projectOntoReference(
        sample.point,
        other.points,
        other.distances,
      ).point;
      sumX += projected.x;
      sumZ += projected.z;
    });
    const count = 1 + others.length;
    centerline.push({ x: sumX / count, z: sumZ / count });
  }
  return centerline.map(point => fromLocalPoint(point, originCoordinate));
}

function estimateRadiusFromCoordinates(
  coordinates: Position[],
  originCoordinate: Position,
): number | undefined {
  const points = coordinates.map(coordinate =>
    toLocalPoint(coordinate, originCoordinate)
  );
  if (points.length < 3) return undefined;
  const distances = [0];
  for (let index = 1; index < points.length; index++)
    distances.push(
      distances[index - 1]
        + Math.hypot(
          points[index].x - points[index - 1].x,
          points[index].z - points[index - 1].z,
        ),
    );
  const total = distances[distances.length - 1];
  if (total < 1) return undefined;
  const start = getReferenceSample(points, distances, total * 0.25).point;
  const middle = getReferenceSample(points, distances, total * 0.5).point;
  const end = getReferenceSample(points, distances, total * 0.75).point;
  const a = Math.hypot(middle.x - end.x, middle.z - end.z);
  const b = Math.hypot(start.x - end.x, start.z - end.z);
  const c = Math.hypot(start.x - middle.x, start.z - middle.z);
  const area = 0.5 * Math.abs(
    (middle.x - start.x) * (end.z - start.z)
    - (middle.z - start.z) * (end.x - start.x),
  );
  if (area < 1e-4) return undefined;
  return a * b * c / (4 * area);
}

export function generateTracksFromFeatureCollections(
  featureCollections: FeatureCollectionsMap,
  options: GenerateTracksFromFeatureCollectionsOptions,
): GenerateTracksFromFeatureCollectionsResult {
  const featureCollectionIds = options.featureCollectionIds
    ?? Object.keys(featureCollections);
  const extractedFeatures = extractSourceFeatures(featureCollections, featureCollectionIds);
  const defaultGaugeMm = options.defaultGaugeMm ?? 1067;
  const doubleSlipAnchors = collectDoubleSlipAnchors(
    featureCollections,
    options.originCoordinate,
  );
  straightenSharedInteriorVertices(
    extractedFeatures,
    options.originCoordinate,
    doubleSlipAnchors,
  );
  let features = splitFeaturesAtSplits(extractedFeatures);
  let sourceGraph = buildSourceChains(features, defaultGaugeMm);
  const detectionCoordinates = sourceGraph.chains.map(chain =>
    buildChainCoordinates(chain, sourceGraph.edges, sourceGraph.nodes)
  );
  const coordinateUpdates = collectConnectedSlipStraighteningUpdates(
    sourceGraph.chains,
    sourceGraph.edges,
    detectionCoordinates,
    sourceGraph.nodes,
    options.originCoordinate,
    doubleSlipAnchors,
  );
  if (applyFeatureCoordinateUpdates(extractedFeatures, coordinateUpdates)) {
    features = splitFeaturesAtSplits(extractedFeatures);
    sourceGraph = buildSourceChains(features, defaultGaugeMm);
  }
  const slipFeatures = createDoubleSlipFeatures(
    sourceGraph.chains,
    sourceGraph.edges,
    sourceGraph.chains.map(chain =>
      buildChainCoordinates(chain, sourceGraph.edges, sourceGraph.nodes)
    ),
    options.originCoordinate,
    doubleSlipAnchors,
    sourceGraph.nodes,
  );
  if (slipFeatures.length) {
    features = splitFeaturesAtSplits([...extractedFeatures, ...slipFeatures]);
    sourceGraph = buildSourceChains(features, defaultGaugeMm);
  }
  const { edges, chains, branchNodes, nodes, gaugeBoundaries } = sourceGraph;
  const chainCoordinates = chains.map(chain => buildChainCoordinates(chain, edges, nodes));
  const lockedChains = new Set<number>();
  const turnoutRanges = smoothBranchJunctions(
    chains,
    edges,
    chainCoordinates,
    branchNodes,
    nodes,
    options.originCoordinate,
    defaultGaugeMm,
    lockedChains,
  );

  const explicitElementsByChain = new Map<number, ExplicitAlignmentElement[]>();
  const curveRadiusOverridesByChain = new Map<number, {
    fromStation: number;
    toStation: number;
    radius: number;
  }[]>();
  const alignmentAnnotations = options.alignmentAnnotations ?? [];
  if (alignmentAnnotations.length) {
    const findChains = (selector: Parameters<typeof matchesAlignmentSelector>[0]) => {
      const matched: number[] = [];
      chains.forEach((chain, chainIndex) => {
        if (chain.edges.some(orientedEdge =>
          matchesAlignmentSelector(selector, edges[orientedEdge.edgeIndex].feature)
        )) matched.push(chainIndex);
      });
      return matched;
    };
    const getFeatureLocator = (selector: Parameters<typeof matchesAlignmentSelector>[0]) => {
      if (selector.collectionId === undefined || selector.featureIndex === undefined)
        return undefined;
      const feature = featureCollections[selector.collectionId]?.value.features[selector.featureIndex];
      const featureCoordinates = getLineStringCoordinates(feature);
      if (!featureCoordinates) return undefined;
      return createFeatureStationLocator(featureCoordinates, options.originCoordinate);
    };
    const estimateReferenceRadius = (
      selector: Parameters<typeof matchesAlignmentSelector>[0],
    ) => {
      const locator = getFeatureLocator(selector);
      if (!locator) return undefined;
      const fromStation = selector.fromStation ?? 0;
      const toStation = selector.toStation ?? locator.totalLength;
      if (toStation - fromStation < 1) return undefined;
      const start = locator.getAtStation(fromStation).position;
      const middle = locator.getAtStation((fromStation + toStation) / 2).position;
      const end = locator.getAtStation(toStation).position;
      const a = Math.hypot(middle.x - end.x, middle.z - end.z);
      const b = Math.hypot(start.x - end.x, start.z - end.z);
      const c = Math.hypot(start.x - middle.x, start.z - middle.z);
      const area = 0.5 * Math.abs(
        (middle.x - start.x) * (end.z - start.z)
        - (middle.z - start.z) * (end.x - start.x),
      );
      if (area < 1e-4) return undefined;
      return a * b * c / (4 * area);
    };
    const resolveMemoRadius = (
      annotation: Extract<AlignmentAnnotation, { kind: 'memo' }>,
    ) => {
      const radiusReference = annotation.radiusReference;
      if (annotation.radiusMode === 'reference') {
        if (annotation.referenceRadius !== undefined)
          return annotation.referenceRadius;
        if (!radiusReference) return undefined;
        if (isCenterlineReference(radiusReference)) {
          const indexes = radiusReference.centerlineOf.flatMap(selector => {
            const [chainIndex] = findChains(selector);
            return chainIndex === undefined ? [] : [chainIndex];
          });
          const uniqueIndexes = [...new Set(indexes)];
          if (uniqueIndexes.length < 2) return undefined;
          const centerline = buildCenterlineCoordinates(
            uniqueIndexes,
            chainCoordinates,
            options.originCoordinate,
          );
          const baseRadius = estimateRadiusFromCoordinates(
            centerline,
            options.originCoordinate,
          );
          if (baseRadius === undefined) return undefined;
          return baseRadius + (annotation.radiusOffset ?? 0);
        }
        const referenceRadius = alignmentAnnotations.find(candidate =>
          candidate.kind === 'memo'
          && candidate.shape === 'circular'
          && candidate.radiusMode !== 'reference'
          && candidate.radius !== undefined
          && candidate.selector.collectionId === radiusReference.collectionId
          && candidate.selector.featureIndex === radiusReference.featureIndex
        );
        const baseRadius = referenceRadius?.kind === 'memo'
          ? referenceRadius.radius
          : estimateReferenceRadius(radiusReference);
        if (baseRadius === undefined) return undefined;
        return baseRadius + (annotation.radiusOffset ?? 0);
      }
      return annotation.radius;
    };
    alignmentAnnotations.forEach(annotation => {
      if (annotation.kind === 'memo') {
        if (annotation.shape !== 'circular') return;
        const radius = resolveMemoRadius(annotation);
        if (radius === undefined || radius <= 0) return;
        const [chainIndex] = findChains(annotation.selector);
        if (chainIndex === undefined) return;
        const locator = getFeatureLocator(annotation.selector);
        if (!locator) return;
        const fromPosition = locator.getAtStation(
          annotation.selector.fromStation ?? 0,
        ).position;
        const toPosition = locator.getAtStation(
          annotation.selector.toStation ?? locator.totalLength,
        ).position;
        const chainPoints = chainCoordinates[chainIndex].map(coordinate =>
          toLocalPoint(coordinate, options.originCoordinate)
        );
        const distances = [0];
        for (let index = 1; index < chainPoints.length; index++)
          distances.push(
            distances[index - 1]
              + Math.hypot(
                chainPoints[index].x - chainPoints[index - 1].x,
                chainPoints[index].z - chainPoints[index - 1].z,
              ),
          );
        const fromStation = projectOntoReference(
          fromPosition,
          chainPoints,
          distances,
        ).station;
        const toStation = projectOntoReference(
          toPosition,
          chainPoints,
          distances,
        ).station;
        if (Math.abs(toStation - fromStation) < 0.5) return;
        const overrides = curveRadiusOverridesByChain.get(chainIndex) ?? [];
        overrides.push({
          fromStation: Math.min(fromStation, toStation),
          toStation: Math.max(fromStation, toStation),
          radius,
        });
        curveRadiusOverridesByChain.set(chainIndex, overrides);
        return;
      }
      if (annotation.kind === 'alignment') {
        const [chainIndex] = findChains(annotation.selector);
        if (chainIndex !== undefined)
          explicitElementsByChain.set(chainIndex, [...annotation.elements]);
        return;
      }
      if (annotation.kind === 'parallel') {
        let referenceCoordinates: Position[];
        let referenceIndex: number | undefined;
        if (isCenterlineReference(annotation.reference)) {
          const indexes = [...new Set(annotation.reference.centerlineOf.flatMap(selector => {
            const [chainIndex] = findChains(selector);
            return chainIndex === undefined ? [] : [chainIndex];
          }))];
          if (indexes.length < 2) return;
          referenceCoordinates = buildCenterlineCoordinates(
            indexes,
            chainCoordinates,
            options.originCoordinate,
          );
          if (referenceCoordinates.length < 2) return;
          referenceIndex = indexes[0];
        } else {
          const [foundReferenceIndex] = findChains(annotation.reference);
          if (foundReferenceIndex === undefined) return;
          referenceIndex = foundReferenceIndex;
          referenceCoordinates = chainCoordinates[referenceIndex];
        }
        const referenceFirstEdge = chains[referenceIndex].edges[0];
        const referenceGaugeMm = referenceFirstEdge
          ? edges[referenceFirstEdge.edgeIndex].gauge || defaultGaugeMm
          : defaultGaugeMm;
        const centerDistance = annotation.distance
          + (annotation.distanceMode === 'rail' ? referenceGaugeMm / 1000 : 0);
        const targetIndexes = findChains(annotation.target);
        targetIndexes.forEach(targetIndex => {
          if (!isCenterlineReference(annotation.reference)
            && targetIndex === referenceIndex) return;
          chainCoordinates[targetIndex] = applyParallelAnnotation(
            referenceCoordinates,
            chainCoordinates[targetIndex],
            { ...annotation, distance: centerDistance, distanceMode: 'center' },
            options.originCoordinate,
          );
        });
      }
    });
  }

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

    const alignmentOptions = {
      originCoordinate: options.originCoordinate,
      designSpeedKmh,
      gaugeMm,
      trackModels: [createTrackModel(gaugeMm)],
      idPrefix,
      maxCurveRadius: maxAlignmentCurveRadius,
      minCurveRadius: 15,
      minCurveLength: 5,
      minCurveArcLength: 2,
      maxCurveDeflection: 0.1,
      resampleInterval: 2,
      closed,
      curveRadiusOverrides: curveRadiusOverridesByChain.get(chainIndex),
    };
    const explicitElements = explicitElementsByChain.get(chainIndex);
    const alignment = explicitElements
      ? createAlignmentFromExplicitElements(coordinates, explicitElements, alignmentOptions)
      : createAlignmentFromLineString(coordinates, alignmentOptions);

    Object.assign(tracks, alignment.tracks);
    chainTrackIds[chainIndex] = alignment.trackIds;
    trackIds.push(...alignment.trackIds);
  });

  const connectReferencePair = (
    first: {
      trackId: string;
      track: SerializableTrack;
      side: 'start' | 'end';
    },
    second: {
      trackId: string;
      track: SerializableTrack;
      side: 'start' | 'end';
    },
  ) => {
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
  };

  branchNodes.forEach((endpoints, nodeIndex) => {
    const references = endpoints
      .map(endpoint => {
        const ids = chainTrackIds[endpoint.chainIndex];
        if (!ids?.length) return undefined;
        const trackId = endpoint.side === 'start' ? ids[0] : ids[ids.length - 1];
        const track = tracks[trackId];
        if (!track) return undefined;
        const edge = getReferenceEdge(chains[endpoint.chainIndex], endpoint.side, edges);
        const rawWayId = edge.feature.properties['@id'];
        return {
          trackId,
          track,
          side: endpoint.side,
          direction: getEndpointDirection(track, endpoint.side),
          wayId: typeof rawWayId === 'string' ? rawWayId : '',
        };
      })
      .filter((reference): reference is NonNullable<typeof reference> => reference !== undefined);

    if (references.length < 2) return;

    if (references.length === 2) {
      connectReferencePair(references[0], references[1]);
      return;
    }

    if (references.length === 4) {
      const pairCandidates: { first: number; second: number; score: number }[] = [];
      for (let first = 0; first < references.length; first++) {
        for (let second = first + 1; second < references.length; second++) {
          const dot = references[first].direction.x * references[second].direction.x
            + references[first].direction.z * references[second].direction.z;
          const sameWay = references[first].wayId !== ''
            && references[first].wayId === references[second].wayId;
          if (!sameWay && -0.9 < dot) continue;
          if (sameWay && 0 <= dot) continue;
          pairCandidates.push({
            first,
            second,
            score: (sameWay ? 100 : 0) - dot,
          });
        }
      }
      pairCandidates.sort((a, b) => b.score - a.score);
      const usedReferences = new Set<number>();
      const matchedPairs: [number, number][] = [];
      pairCandidates.forEach(candidate => {
        if (usedReferences.has(candidate.first) || usedReferences.has(candidate.second))
          return;
        usedReferences.add(candidate.first);
        usedReferences.add(candidate.second);
        matchedPairs.push([candidate.first, candidate.second]);
      });
      if (matchedPairs.length === 2 && usedReferences.size === 4) {
        matchedPairs.forEach(([first, second]) => {
          connectReferencePair(references[first], references[second]);
        });
        return;
      }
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

  const turnoutTrackIds = new Set<string>();
  const isTurnoutCurveTrack = (track: SerializableTrack) => track.radius !== 0;
  turnoutRanges.forEach((range, chainIndex) => {
    const ids = chainTrackIds[chainIndex] ?? [];
    const lengths = ids.map(id => tracks[id]?.length ?? 0);
    const totalLength = lengths.reduce((sum, value) => sum + value, 0);
    let position = 0;
    ids.forEach((id, index) => {
      const midpoint = position + lengths[index] / 2;
      if (isTurnoutCurveTrack(tracks[id])
        && ((0 < range.start && midpoint <= range.start)
          || (0 < range.end && totalLength - midpoint <= range.end)))
        turnoutTrackIds.add(id);
      position += lengths[index];
    });
  });
  chains.forEach((chain, chainIndex) => {
    const firstEdge = edges[chain.edges[0].edgeIndex];
    if (firstEdge.feature.collectionId !== 'synthetic-slip') return;
    (chainTrackIds[chainIndex] ?? []).forEach(id => turnoutTrackIds.add(id));
  });
  const switchIds = new Set(Object.keys(switches));
  Object.values(switches).forEach(railroadSwitch => {
    railroadSwitch.connectedTrackIds.forEach(id => {
      if (tracks[id] && isTurnoutCurveTrack(tracks[id])) turnoutTrackIds.add(id);
    });
  });
  Object.entries(tracks).forEach(([id, track]) => {
    if (!isTurnoutCurveTrack(track)) return;
    if (switchIds.has(track.idOfTrackOrSwitchConnectedFromStart)
      || switchIds.has(track.idOfTrackOrSwitchConnectedFromEnd))
      turnoutTrackIds.add(id);
  });
  harmonizeTrackCants(tracks, switches, turnoutTrackIds);

  if (options.terrains) {
    const stationAnchors = collectStationAnchors(
      featureCollections,
      options.originCoordinate,
      options.terrains,
      options.verticalProfile?.stationAreaRadiusMeters,
    );
    alignVerticalProfilesForChains(
      chains.map((chain, chainIndex) => ({
        chainIndex,
        trackIds: chainTrackIds[chainIndex] ?? [],
        startNode: chain.startNode,
        endNode: chain.endNode,
        closed: chain.closed,
      })),
      nodes,
      tracks,
      options.originCoordinate,
      options.terrains as TerrainHeightmaps,
      stationAnchors,
      options.verticalProfile,
    );
  }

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




