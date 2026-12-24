import * as THREE from 'three';
import type { FeatureCollection, Position } from 'geojson';
import { deserialize, trackTypeId } from './game';
import { getRelativePosition } from './gis';
import { getGradient, getHeight, getPosition } from './tracks';
import type { GradientsType, SerializableTrack, Track } from './tracks';
import { getTerrainHeightAt } from './terrain';
import type { HeightmapType } from './terrain';

export type TerrainHeightmaps = {
  [tileY: string]: {
    [tileX: string]: HeightmapType;
  };
};

export type VerticalProfileSample = {
  distance: number;
  height: number | null;
};

export type VerticalProfileOptions = {
  sampleIntervalMeters?: number;
  smoothingWindowMeters?: number;
  simplificationToleranceMeters?: number;
  minSegmentLengthMeters?: number;
  mergeToleranceMeters?: number;
  maxVerticalCurveLengthMeters?: number;
  verticalCurveEndShare?: number;
  minGradeChangePermille?: number;
  endpointAreaRadiusMeters?: number;
  stationAreaRadiusMeters?: number;
  stationMatchRadiusMeters?: number;
  stationControlMinSpacingMeters?: number;
  nodeTerrainWeight?: number;
};

export type VerticalStationAnchor = {
  x: number;
  z: number;
  height: number;
};

export type VerticalProfile = {
  startHeight: number;
  gradients: GradientsType;
  vertices: { distance: number; height: number }[];
  totalLength: number;
  constantGradeLength: number;
  verticalCurveLength: number;
};

type ProfilePoint = {
  distance: number;
  height: number;
};

const defaultOptions: Required<VerticalProfileOptions> = {
  sampleIntervalMeters: 5,
  smoothingWindowMeters: 60,
  simplificationToleranceMeters: 0.8,
  minSegmentLengthMeters: 80,
  mergeToleranceMeters: 2,
  maxVerticalCurveLengthMeters: 80,
  verticalCurveEndShare: 0.15,
  minGradeChangePermille: 0.2,
  endpointAreaRadiusMeters: 100,
  stationAreaRadiusMeters: 80,
  stationMatchRadiusMeters: 80,
  stationControlMinSpacingMeters: 50,
  nodeTerrainWeight: 0.005,
};

function roundNumber(value: number, digits: number) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function sampleAreaElevation(
  x: number,
  z: number,
  originCoordinate: Position,
  terrains: TerrainHeightmaps,
  radiusMeters: number,
) {
  const heights: number[] = [];
  const halfRadius = radiusMeters / 2;
  for (const offsetX of [-radiusMeters, -halfRadius, 0, halfRadius, radiusMeters]) {
    for (const offsetZ of [-radiusMeters, -halfRadius, 0, halfRadius, radiusMeters]) {
      const height = getTerrainHeightAt(
        new THREE.Vector3(x + offsetX, 0, z + offsetZ),
        originCoordinate,
        terrains,
      );
      if (height !== null && Number.isFinite(height)) heights.push(height);
    }
  }
  if (!heights.length) return null;
  heights.sort((first, second) => first - second);
  const trim = Math.floor(heights.length * 0.2);
  const values = trim > 0 && heights.length - trim * 2 > 0
    ? heights.slice(trim, heights.length - trim)
    : heights;
  return values.reduce((total, height) => total + height, 0) / values.length;
}

export function collectStationAnchors(
  featureCollections: { [key: string]: { value?: FeatureCollection } },
  originCoordinate: Position,
  terrains: TerrainHeightmaps,
  areaRadiusMeters = defaultOptions.stationAreaRadiusMeters,
): VerticalStationAnchor[] {
  const anchors: VerticalStationAnchor[] = [];
  Object.values(featureCollections).forEach(featureCollectionEntry => {
    const features = featureCollectionEntry?.value?.features;
    if (!features) return;
    features.forEach(feature => {
      const geometry = feature.geometry;
      if (!geometry || geometry.type !== 'Point') return;
      const properties = feature.properties ?? {};
      if (properties.railway !== 'station' && properties.public_transport !== 'station')
        return;
      const position = getRelativePosition(geometry.coordinates, originCoordinate);
      const height = sampleAreaElevation(
        position.x,
        position.z,
        originCoordinate,
        terrains,
        areaRadiusMeters,
      );
      if (height === null) return;
      anchors.push({ x: position.x, z: position.z, height });
    });
  });
  return anchors;
}

function interpolateMissingHeights(samples: VerticalProfileSample[]): ProfilePoint[] {
  const validIndices: number[] = [];
  samples.forEach((sample, index) => {
    if (typeof sample.height === 'number' && Number.isFinite(sample.height))
      validIndices.push(index);
  });
  if (!validIndices.length) return [];

  return samples.map((sample, index) => {
    if (typeof sample.height === 'number' && Number.isFinite(sample.height))
      return { distance: sample.distance, height: sample.height };

    const nextPosition = validIndices.findIndex(validIndex => index < validIndex);
    if (nextPosition <= 0) {
      const validIndex = nextPosition === 0
        ? validIndices[0]
        : validIndices[validIndices.length - 1];
      return {
        distance: sample.distance,
        height: samples[validIndex].height as number,
      };
    }
    const previousIndex = validIndices[nextPosition - 1];
    const nextIndex = validIndices[nextPosition];
    const previous = samples[previousIndex];
    const next = samples[nextIndex];
    const ratio = next.distance - previous.distance > 1e-9
      ? (sample.distance - previous.distance) / (next.distance - previous.distance)
      : 0;
    return {
      distance: sample.distance,
      height: (previous.height as number)
        + ((next.height as number) - (previous.height as number)) * ratio,
    };
  });
}

function smoothHeights(points: ProfilePoint[], windowMeters: number) {
  if (points.length < 3 || windowMeters <= 0)
    return points.map(point => ({ ...point }));

  const radius = windowMeters / 2;
  const medianHeights = points.map(point => {
    const values: number[] = [];
    for (let target = 0; target < points.length; target++) {
      if (Math.abs(points[target].distance - point.distance) <= radius)
        values.push(points[target].height);
    }
    if (!values.length) return point.height;
    values.sort((first, second) => first - second);
    const middle = Math.floor(values.length / 2);
    return values.length % 2
      ? values[middle]
      : (values[middle - 1] + values[middle]) / 2;
  });

  const averaged = medianHeights.map((height, index) => {
    const values: number[] = [];
    for (let target = 0; target < points.length; target++) {
      if (Math.abs(points[target].distance - points[index].distance) <= radius)
        values.push(medianHeights[target]);
    }
    return values.length
      ? values.reduce((total, value) => total + value, 0) / values.length
      : height;
  });

  const firstHeight = points[0].height;
  const lastHeight = points[points.length - 1].height;
  const totalLength = points[points.length - 1].distance - points[0].distance;
  const blendLength = Math.max(1, Math.min(windowMeters, totalLength));
  return points.map((point, index) => {
    const startWeight = Math.max(0, 1 - point.distance / blendLength);
    const endWeight = Math.max(0, 1 - (totalLength - point.distance) / blendLength);
    let height = averaged[index];
    height += (firstHeight - height) * startWeight;
    height += (lastHeight - height) * endWeight;
    return {
      distance: point.distance,
      height,
    };
  });
}

function verticalErrorToLine(points: ProfilePoint[], start: number, end: number) {
  const a = points[start];
  const b = points[end];
  const distance = b.distance - a.distance;
  if (Math.abs(distance) < 1e-9)
    return { index: start, error: 0 };
  let maximumError = 0;
  let maximumIndex = start;
  for (let index = start + 1; index < end; index++) {
    const point = points[index];
    const ratio = (point.distance - a.distance) / distance;
    const lineHeight = a.height + (b.height - a.height) * ratio;
    const error = Math.abs(point.height - lineHeight);
    if (maximumError < error) {
      maximumError = error;
      maximumIndex = index;
    }
  }
  return { index: maximumIndex, error: maximumError };
}

function simplifyRdp(points: ProfilePoint[], tolerance: number) {
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop() as [number, number];
    if (end <= start + 1) continue;
    const { index, error } = verticalErrorToLine(points, start, end);
    if (tolerance < error) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  const indices: number[] = [];
  keep.forEach((value, index) => {
    if (value) indices.push(index);
  });
  return indices;
}

function mergeError(points: ProfilePoint[], start: number, end: number) {
  return verticalErrorToLine(points, start, end).error;
}

function createProfilePoints(
  samples: VerticalProfileSample[],
  options: Required<VerticalProfileOptions>,
  closed: boolean,
) {
  const normalized = samples
    .filter(sample => Number.isFinite(sample.distance))
    .map(sample => ({
      distance: sample.distance,
      height: sample.height,
    }))
    .sort((first, second) => first.distance - second.distance);

  const unique: VerticalProfileSample[] = [];
  const startDistance = normalized[0]?.distance ?? 0;
  normalized.forEach(sample => {
    const shifted = {
      distance: sample.distance - startDistance,
      height: sample.height,
    };
    const previous = unique[unique.length - 1];
    if (!previous || 0.01 < shifted.distance - previous.distance)
      unique.push(shifted);
  });
  if (unique.length < 2) return [];

  const filled = interpolateMissingHeights(unique);
  if (filled.length < 2) return [];
  if (closed) filled[filled.length - 1].height = filled[0].height;

  const smoothed = smoothHeights(filled, options.smoothingWindowMeters);
  if (smoothed.length < 2) return [];
  return smoothed;
}

function buildVerticalProfile(
  profileVertices: ProfilePoint[],
  options: Required<VerticalProfileOptions>,
  totalLength: number,
): VerticalProfile {
  const grades: number[] = [];
  for (let index = 1; index < profileVertices.length; index++) {
    const previous = profileVertices[index - 1];
    const current = profileVertices[index];
    const segmentLength = current.distance - previous.distance;
    const grade = segmentLength > 1e-9
      ? (current.height - previous.height) / segmentLength * 1000
      : 0;
    grades.push(grade);
  }

  const gradients: GradientsType = {};
  const addGradient = (distance: number, gradient: number) => {
    const key = roundNumber(Math.max(0, Math.min(totalLength, distance)), 3);
    gradients[key] = roundNumber(gradient, 3);
  };

  addGradient(0, grades[0]);
  let verticalCurveLength = 0;
  const maxHalfLength = options.maxVerticalCurveLengthMeters / 2;
  for (let index = 1; index < profileVertices.length - 1; index++) {
    const previous = profileVertices[index - 1];
    const current = profileVertices[index];
    const next = profileVertices[index + 1];
    const gradeChange = Math.abs(grades[index] - grades[index - 1]);
    if (gradeChange < 1e-6) continue;
    const leftLength = current.distance - previous.distance;
    const rightLength = next.distance - current.distance;
    const halfLength = Math.min(
      maxHalfLength,
      options.verticalCurveEndShare * Math.min(leftLength, rightLength),
    );
    if (halfLength < 0.05) continue;
    const start = Math.max(previous.distance, current.distance - halfLength);
    const end = Math.min(next.distance, current.distance + halfLength);
    if (end <= start) continue;
    addGradient(start, grades[index - 1]);
    addGradient(end, grades[index]);
    verticalCurveLength += end - start;
  }
  addGradient(totalLength, grades[grades.length - 1]);

  return {
    startHeight: profileVertices[0].height,
    gradients,
    vertices: profileVertices,
    totalLength,
    constantGradeLength: Math.max(0, totalLength - verticalCurveLength),
    verticalCurveLength,
  };
}

export function createVerticalProfile(
  samples: VerticalProfileSample[],
  partialOptions: VerticalProfileOptions = {},
  closed = false,
): VerticalProfile | undefined {
  const options = { ...defaultOptions, ...partialOptions };
  const points = createProfilePoints(samples, options, closed);
  if (points.length < 2) return undefined;

  const totalLength = points[points.length - 1].distance;
  if (totalLength < 0.5) return undefined;

  const vertices = simplifyRdp(points, options.simplificationToleranceMeters);
  const mergeTolerance = Math.max(
    options.mergeToleranceMeters,
    options.simplificationToleranceMeters * 1.5,
  );

  while (vertices.length > 2) {
    let bestPosition = -1;
    let bestError = Infinity;
    for (let position = 1; position < vertices.length - 1; position++) {
      const previous = vertices[position - 1];
      const current = vertices[position];
      const next = vertices[position + 1];
      const leftLength = points[current].distance - points[previous].distance;
      const rightLength = points[next].distance - points[current].distance;
      const leftGrade = (points[current].height - points[previous].height) / leftLength;
      const rightGrade = (points[next].height - points[current].height) / rightLength;
      const gradeChange = Math.abs(rightGrade - leftGrade) * 1000;
      const shortSegment = leftLength < options.minSegmentLengthMeters
        || rightLength < options.minSegmentLengthMeters;
      if (!shortSegment && gradeChange >= options.minGradeChangePermille)
        continue;
      const error = mergeError(points, previous, next);
      if (error <= mergeTolerance && error < bestError) {
        bestError = error;
        bestPosition = position;
      }
    }
    if (bestPosition < 0) break;
    vertices.splice(bestPosition, 1);
  }

  const profileVertices = vertices.map(index => ({ ...points[index] }));
  profileVertices[0].height = points[0].height;
  profileVertices[profileVertices.length - 1].height = closed
    ? points[0].height
    : points[points.length - 1].height;
  return buildVerticalProfile(profileVertices, options, totalLength);
}

export function createVerticalProfileFromControls(
  controls: ProfilePoint[],
  partialOptions: VerticalProfileOptions = {},
): VerticalProfile | undefined {
  const options = { ...defaultOptions, ...partialOptions };
  const normalized = controls
    .filter(control =>
      Number.isFinite(control.distance) && Number.isFinite(control.height))
    .map(control => ({ ...control }))
    .sort((first, second) => first.distance - second.distance);
  if (normalized.length < 2) return undefined;

  const baseDistance = normalized[0].distance;
  const profileVertices: ProfilePoint[] = [];
  normalized.forEach(control => {
    const point = {
      distance: control.distance - baseDistance,
      height: control.height,
    };
    const previous = profileVertices[profileVertices.length - 1];
    if (!previous || 0.05 < point.distance - previous.distance) {
      profileVertices.push(point);
    } else {
      previous.height = (previous.height + point.height) / 2;
    }
  });
  if (profileVertices.length < 2) return undefined;
  const totalLength = profileVertices[profileVertices.length - 1].distance;
  if (totalLength < 0.5) return undefined;
  return buildVerticalProfile(profileVertices, options, totalLength);
}

function collectTrackChainPathSamples(
  trackIds: string[],
  tracks: { [id: string]: SerializableTrack },
  originCoordinate: Position,
  terrains: TerrainHeightmaps,
  sampleIntervalMeters: number,
) {
  const samples: {
    distance: number;
    x: number;
    z: number;
    height: number | null;
  }[] = [];
  let chainDistance = 0;
  let previousDistance = -Infinity;

  trackIds.forEach(trackId => {
    const rawTrack = tracks[trackId];
    if (!rawTrack) return;
    const track = deserialize(trackTypeId, rawTrack) as Track;
    const sampleCount = Math.max(1, Math.ceil(rawTrack.length / sampleIntervalMeters));
    for (let sampleIndex = 0; sampleIndex <= sampleCount; sampleIndex++) {
      const localDistance = rawTrack.length * sampleIndex / sampleCount;
      const distance = chainDistance + localDistance;
      if (distance <= previousDistance + 0.005) continue;
      previousDistance = distance;
      const position = getPosition(track, localDistance);
      const height = getTerrainHeightAt(
        new THREE.Vector3(position.x, 0, position.z),
        originCoordinate,
        terrains,
      );
      samples.push({
        distance,
        x: position.x,
        z: position.z,
        height,
      });
    }
    chainDistance += rawTrack.length;
  });
  return samples;
}

function projectStationOntoPath(
  station: VerticalStationAnchor,
  path: ReturnType<typeof collectTrackChainPathSamples>,
) {
  let best: { distance: number; lateralDistance: number } | undefined;
  for (let index = 1; index < path.length; index++) {
    const previous = path[index - 1];
    const current = path[index];
    const dx = current.x - previous.x;
    const dz = current.z - previous.z;
    const lengthSquared = dx * dx + dz * dz;
    if (lengthSquared < 1e-9) continue;
    const t = Math.max(0, Math.min(1,
      ((station.x - previous.x) * dx + (station.z - previous.z) * dz) / lengthSquared,
    ));
    const x = previous.x + dx * t;
    const z = previous.z + dz * t;
    const lateralDistance = Math.hypot(station.x - x, station.z - z);
    if (!best || lateralDistance < best.lateralDistance) {
      best = {
        distance: previous.distance + (current.distance - previous.distance) * t,
        lateralDistance,
      };
    }
  }
  return best;
}

function buildStationControls(
  path: ReturnType<typeof collectTrackChainPathSamples>,
  totalLength: number,
  stations: VerticalStationAnchor[],
  options: Required<VerticalProfileOptions>,
): ProfilePoint[] {
  const minimumSpacing = options.stationControlMinSpacingMeters;
  if (!stations.length || minimumSpacing * 2 >= totalLength) return [];
  const stationControls: ProfilePoint[] = [];
  stations.forEach(station => {
    const projection = projectStationOntoPath(station, path);
    if (!projection || projection.lateralDistance > options.stationMatchRadiusMeters)
      return;
    if (projection.distance < minimumSpacing
      || totalLength - projection.distance < minimumSpacing)
      return;
    stationControls.push({
      distance: projection.distance,
      height: station.height,
    });
  });
  stationControls.sort((a, b) => a.distance - b.distance);
  const mergedStations: ProfilePoint[] = [];
  stationControls.forEach(control => {
    const previous = mergedStations[mergedStations.length - 1];
    if (previous && control.distance - previous.distance < minimumSpacing) {
      previous.distance = (previous.distance + control.distance) / 2;
      previous.height = (previous.height + control.height) / 2;
    } else {
      mergedStations.push({ ...control });
    }
  });
  return mergedStations;
}

export function collectTerrainSamplesForTrackChain(
  trackIds: string[],
  tracks: { [id: string]: SerializableTrack },
  originCoordinate: Position,
  terrains: TerrainHeightmaps,
  sampleIntervalMeters = defaultOptions.sampleIntervalMeters,
): VerticalProfileSample[] {
  return collectTrackChainPathSamples(trackIds, tracks, originCoordinate, terrains, sampleIntervalMeters)
    .map(sample => ({ distance: sample.distance, height: sample.height }));
}

export function applyTerrainVerticalAlignmentToTrackChain(
  trackIds: string[],
  tracks: { [id: string]: SerializableTrack },
  originCoordinate: Position,
  terrains: TerrainHeightmaps,
  options: VerticalProfileOptions = {},
  closed = false,
  stations: VerticalStationAnchor[] = [],
): VerticalProfile | undefined {
  if (!trackIds.length) return undefined;
  const mergedOptions = { ...defaultOptions, ...options };
  const pathSamples = collectTrackChainPathSamples(
    trackIds,
    tracks,
    originCoordinate,
    terrains,
    mergedOptions.sampleIntervalMeters,
  );
  if (pathSamples.length < 2) return undefined;
  const totalLength = pathSamples[pathSamples.length - 1].distance;
  if (totalLength < 0.5) return undefined;

  const firstValidHeight = (() => {
    for (const sample of pathSamples) {
      if (typeof sample.height === 'number' && Number.isFinite(sample.height))
        return sample.height;
    }
    return null;
  })();
  const lastValidHeight = (() => {
    for (let index = pathSamples.length - 1; 0 <= index; index--) {
      const height = pathSamples[index].height;
      if (typeof height === 'number' && Number.isFinite(height)) return height;
    }
    return null;
  })();
  const first = pathSamples[0];
  const last = pathSamples[pathSamples.length - 1];
  const startHeight = sampleAreaElevation(
    first.x,
    first.z,
    originCoordinate,
    terrains,
    mergedOptions.endpointAreaRadiusMeters,
  ) ?? firstValidHeight;
  const endHeight = closed
    ? startHeight
    : sampleAreaElevation(
      last.x,
      last.z,
      originCoordinate,
      terrains,
      mergedOptions.endpointAreaRadiusMeters,
    ) ?? lastValidHeight;
  if (startHeight === null || endHeight === null) return undefined;

  const controls: ProfilePoint[] = [
    { distance: 0, height: startHeight },
    { distance: totalLength, height: endHeight },
    ...buildStationControls(pathSamples, totalLength, stations, mergedOptions),
  ];
  controls.sort((a, b) => a.distance - b.distance);

  const profile = createVerticalProfileFromControls(controls, options);
  if (!profile) return undefined;
  applyVerticalProfileToTracks(trackIds, tracks, profile);
  return profile;
}

function applyVerticalProfileToTracks(
  trackIds: string[],
  tracks: { [id: string]: SerializableTrack },
  profile: VerticalProfile,
) {
  let offset = 0;
  trackIds.forEach(trackId => {
    const rawTrack = tracks[trackId];
    if (!rawTrack) return;
    if (rawTrack.length <= 0.01) return;

    const startGradient = getGradient(offset, profile.gradients);
    const endGradient = getGradient(offset + rawTrack.length, profile.gradients);
    const relativeGradients = new Map<number, number>();
    relativeGradients.set(0, startGradient);
    relativeGradients.set(rawTrack.length, endGradient);
    Object.entries(profile.gradients).forEach(([positionText, gradient]) => {
      const globalPosition = Number(positionText);
      if (offset + 1e-4 < globalPosition
        && globalPosition < offset + rawTrack.length - 1e-4) {
        relativeGradients.set(globalPosition - offset, gradient);
      }
    });

    const gradients: GradientsType = {};
    [...relativeGradients.entries()]
      .sort((first, second) => first[0] - second[0])
      .forEach(([position, gradient]) => {
        const key = roundNumber(position, 3);
        gradients[key] = roundNumber(gradient, 3);
      });

    const startHeight = profile.startHeight + getHeight(offset, profile.gradients);
    rawTrack.position = [
      rawTrack.position[0],
      roundNumber(startHeight, 3),
      rawTrack.position[2],
    ];
    rawTrack.gradients = gradients;
    offset += rawTrack.length;
  });
}

export type VerticalAlignmentChain = {
  chainIndex: number;
  trackIds: string[];
  startNode: number;
  endNode: number;
  closed?: boolean;
};

export function alignVerticalProfilesForChains(
  chains: VerticalAlignmentChain[],
  nodeCoordinates: Position[],
  tracks: { [id: string]: SerializableTrack },
  originCoordinate: Position,
  terrains: TerrainHeightmaps,
  stations: VerticalStationAnchor[] = [],
  options: VerticalProfileOptions = {},
): Map<number, VerticalProfile> {
  const mergedOptions = { ...defaultOptions, ...options };
  const contexts: {
    chain: VerticalAlignmentChain;
    path: ReturnType<typeof collectTrackChainPathSamples>;
    totalLength: number;
    stationControls: ProfilePoint[];
  }[] = [];

  chains.forEach(chain => {
    if (!chain.trackIds.length) return;
    const path = collectTrackChainPathSamples(
      chain.trackIds,
      tracks,
      originCoordinate,
      terrains,
      mergedOptions.sampleIntervalMeters,
    );
    if (path.length < 2) return;
    const totalLength = path[path.length - 1].distance;
    if (totalLength < 0.5) return;
    contexts.push({
      chain,
      path,
      totalLength,
      stationControls: buildStationControls(path, totalLength, stations, mergedOptions),
    });
  });
  if (!contexts.length) return new Map();

  const nodeStates = new Map<string, {
    terrainTarget: number | null;
    fixedHeight: number | null;
    endpointCount: number;
  }>();
  const ensureNode = (key: string, terrainTarget: number | null) => {
    if (!nodeStates.has(key)) {
      nodeStates.set(key, {
        terrainTarget,
        fixedHeight: null,
        endpointCount: 0,
      });
    }
    return nodeStates.get(key) as {
      terrainTarget: number | null;
      fixedHeight: number | null;
      endpointCount: number;
    };
  };
  const registerSourceNode = (nodeId: number, fallbackX: number, fallbackZ: number) => {
    const key = `node:${nodeId}`;
    const coordinate = nodeCoordinates[nodeId];
    const local = coordinate ? getRelativePosition(coordinate, originCoordinate) : undefined;
    const x = local?.x ?? fallbackX;
    const z = local?.z ?? fallbackZ;
    const state = ensureNode(
      key,
      sampleAreaElevation(
        x,
        z,
        originCoordinate,
        terrains,
        mergedOptions.endpointAreaRadiusMeters,
      ),
    );
    state.endpointCount++;
  };

  contexts.forEach(context => {
    registerSourceNode(
      context.chain.startNode,
      context.path[0].x,
      context.path[0].z,
    );
    const last = context.path[context.path.length - 1];
    registerSourceNode(context.chain.endNode, last.x, last.z);
    context.stationControls.forEach((control, index) => {
      ensureNode(
        `station:${context.chain.chainIndex}:${index}`,
        null,
      ).fixedHeight = control.height;
    });
  });

  const adjacencyMap = new Map<string, Map<string, number>>();
  const addEdge = (firstKey: string, secondKey: string, length: number) => {
    if (firstKey === secondKey || length < 0.05) return;
    const weight = 1 / Math.max(length, 0.5);
    if (!adjacencyMap.has(firstKey)) adjacencyMap.set(firstKey, new Map());
    if (!adjacencyMap.has(secondKey)) adjacencyMap.set(secondKey, new Map());
    const firstEdges = adjacencyMap.get(firstKey) as Map<string, number>;
    const secondEdges = adjacencyMap.get(secondKey) as Map<string, number>;
    firstEdges.set(secondKey, (firstEdges.get(secondKey) ?? 0) + weight);
    secondEdges.set(firstKey, (secondEdges.get(firstKey) ?? 0) + weight);
  };

  contexts.forEach(context => {
    const sequence: { key: string; distance: number }[] = [{
      key: `node:${context.chain.startNode}`,
      distance: 0,
    }];
    context.stationControls.forEach((control, index) => {
      sequence.push({
        key: `station:${context.chain.chainIndex}:${index}`,
        distance: control.distance,
      });
    });
    sequence.push({
      key: `node:${context.chain.endNode}`,
      distance: context.totalLength,
    });
    for (let index = 1; index < sequence.length; index++) {
      const previous = sequence[index - 1];
      const current = sequence[index];
      addEdge(previous.key, current.key, current.distance - previous.distance);
    }
  });

  const keys = [...nodeStates.keys()];
  const indexByKey = new Map(keys.map((key, index) => [key, index]));
  const fixedHeights = keys.map(key => {
    const state = nodeStates.get(key) as {
      terrainTarget: number | null;
      fixedHeight: number | null;
      endpointCount: number;
    };
    if (state.fixedHeight !== null) return state.fixedHeight;
    if (state.terrainTarget === null) return 0;
    if (state.endpointCount <= 1) return state.terrainTarget;
    const adjacent = adjacencyMap.get(key);
    if (!adjacent?.size) return state.terrainTarget;
    return null;
  });
  const adjacency = keys.map(key => {
    const edges = adjacencyMap.get(key);
    if (!edges) return [];
    return [...edges.entries()].map(([neighborKey, weight]) => ({
      neighbor: indexByKey.get(neighborKey) as number,
      weight,
    }));
  });
  const heights = keys.map((_, index) =>
    fixedHeights[index]
    ?? (nodeStates.get(keys[index]) as { terrainTarget: number | null }).terrainTarget
    ?? 0
  );
  const terrainWeight = mergedOptions.nodeTerrainWeight;
  for (let iteration = 0; iteration < 400; iteration++) {
    let maximumChange = 0;
    for (let index = 0; index < keys.length; index++) {
      if (fixedHeights[index] !== null) continue;
      const terrainTarget = (nodeStates.get(keys[index]) as {
        terrainTarget: number | null;
      }).terrainTarget ?? 0;
      let sum = terrainWeight * terrainTarget;
      let weightSum = terrainWeight;
      adjacency[index].forEach(edge => {
        sum += edge.weight * heights[edge.neighbor];
        weightSum += edge.weight;
      });
      if (weightSum <= 1e-9) continue;
      const next = sum / weightSum;
      maximumChange = Math.max(maximumChange, Math.abs(next - heights[index]));
      heights[index] = next;
    }
    if (maximumChange < 1e-4) break;
  }

  const profiles = new Map<number, VerticalProfile>();
  contexts.forEach(context => {
    const startKey = `node:${context.chain.startNode}`;
    const endKey = `node:${context.chain.endNode}`;
    const startHeight = heights[indexByKey.get(startKey) as number];
    const endHeight = context.chain.closed
      ? startHeight
      : heights[indexByKey.get(endKey) as number];
    const controls: ProfilePoint[] = [
      { distance: 0, height: startHeight },
      ...context.stationControls,
      { distance: context.totalLength, height: endHeight },
    ].sort((first, second) => first.distance - second.distance);
    const profile = createVerticalProfileFromControls(controls, options);
    if (!profile) return;
    applyVerticalProfileToTracks(context.chain.trackIds, tracks, profile);
    profiles.set(context.chain.chainIndex, profile);
  });
  return profiles;
}
