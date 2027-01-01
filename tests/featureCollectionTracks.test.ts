import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Feature, FeatureCollection, LineString, Point, Position } from 'geojson';
import { generateTracksFromFeatureCollections } from '@/lib/featureCollectionTracks';
import { deserialize, trackTypeId } from '@/lib/game';
import { getCoordinateFromRelativePosition, getRelativePosition } from '@/lib/gis';
import { createAlignmentFromLineString } from '@/lib/osmAlignment';
import { getPosition, type SerializableTrack, type Track } from '@/lib/tracks';

const originCoordinate: Position = [139.7, 35.7];
const kx = 111320 * Math.cos(originCoordinate[1] * Math.PI / 180);
const kz = 110540;

type CurvedTrack = SerializableTrack & {
  endPosition?: [number, number, number];
  transitionCurves?: {
    position: [number, number, number];
    rotationY: number;
    curvature: number;
  }[];
};

function localCoordinate(x: number, z: number): Position {
  return [
    originCoordinate[0] + x / kx,
    originCoordinate[1] - z / kz,
  ];
}

function relativeCoordinate(x: number, z: number): Position {
  return getCoordinateFromRelativePosition(new THREE.Vector3(x, 0, z), originCoordinate);
}

function lineFeature(
  coordinates: Position[],
  properties: Record<string, unknown> = {},
): Feature<LineString> {
  return {
    type: 'Feature',
    properties: { railway: 'rail', gauge: '1067', ...properties },
    geometry: { type: 'LineString', coordinates },
  };
}

function maxAbsCurvature(track: CurvedTrack) {
  let maximum = track.radius !== 0 ? Math.abs(1 / track.radius) : 0;
  if (track.transitionCurves)
    maximum = track.transitionCurves.reduce(
      (value, segment) => Math.max(value, Math.abs(segment.curvature)),
      maximum,
    );
  return maximum;
}

function trackCurvatures(track: CurvedTrack) {
  if (track.transitionCurves)
    return track.transitionCurves.map(segment => segment.curvature);
  return track.radius !== 0 ? [-1 / track.radius] : [];
}

describe('createAlignmentFromLineString', () => {
  it('keeps the radius and endpoint of a short circular arc', () => {
    const radius = 118;
    const deflection = 7.71 * Math.PI / 180;
    const coordinates: Position[] = [];
    const steps = 16;
    for (let index = 0; index <= steps; index++) {
      const angle = deflection * index / steps;
      coordinates.push(relativeCoordinate(
        -radius * Math.sin(deflection) + radius * Math.sin(angle),
        radius * (1 - Math.cos(angle)),
      ));
    }

    const result = createAlignmentFromLineString(coordinates, {
      originCoordinate,
      designSpeedKmh: 90,
      gaugeMm: 1067,
      trackModels: [],
      idPrefix: 'short-arc',
      maxCurveRadius: 2500,
      minCurveRadius: 30,
      minCurveLength: 10,
      minCurveArcLength: 5,
      maxCurveDeflection: 1.0,
      resampleInterval: 2,
      closed: false,
    });

    const curvedTracks = Object.values(result.tracks) as CurvedTrack[];
    const maximumCurvature = Math.max(...curvedTracks.map(maxAbsCurvature));
    expect(maximumCurvature).toBeGreaterThan(0);
    expect(1 / maximumCurvature).toBeGreaterThan(radius * 0.9);
    expect(1 / maximumCurvature).toBeLessThan(radius * 1.1);

    const lastTrack = result.tracks[result.trackIds[result.trackIds.length - 1]];
    const lastPosition = getPosition(deserialize(trackTypeId, lastTrack) as Track, lastTrack.length);
    const expected = getRelativePosition(coordinates[coordinates.length - 1], originCoordinate);
    expect(lastPosition.distanceTo(expected)).toBeLessThan(0.5);
  });

  it('detects opposite short curves separated by a straight section', () => {
    const radius = 118;
    const deflection = 7.7 * Math.PI / 180;
    const localPoints: { x: number; z: number }[] = [{ x: 0, z: 0 }];
    let x = 0;
    let z = 0;
    let heading = 0;

    const appendArc = (turn: number) => {
      const steps = 16;
      const delta = turn / steps;
      for (let index = 0; index < steps; index++) {
        const chord = 2 * radius * Math.sin(Math.abs(delta) / 2);
        const direction = heading + delta / 2;
        x += chord * Math.cos(direction);
        z += chord * Math.sin(direction);
        heading += delta;
        localPoints.push({ x, z });
      }
    };

    appendArc(deflection);
    for (let index = 0; index < 3; index++) {
      x += 5 * Math.cos(heading);
      z += 5 * Math.sin(heading);
      localPoints.push({ x, z });
    }
    appendArc(-deflection);

    const coordinates = localPoints.map(point => relativeCoordinate(point.x, point.z));
    const result = createAlignmentFromLineString(coordinates, {
      originCoordinate,
      designSpeedKmh: 90,
      gaugeMm: 1067,
      trackModels: [],
      idPrefix: 's-curve',
      maxCurveRadius: 2500,
      minCurveRadius: 30,
      minCurveLength: 10,
      minCurveArcLength: 5,
      maxCurveDeflection: 1.0,
      resampleInterval: 2,
      closed: false,
    });

    const curvatures = (Object.values(result.tracks) as CurvedTrack[])
      .flatMap(trackCurvatures)
      .filter(curvature => 1e-9 < Math.abs(curvature));
    expect(curvatures.some(curvature => curvature > 0)).toBe(true);
    expect(curvatures.some(curvature => curvature < 0)).toBe(true);
    const maximumCurvature = Math.max(...curvatures.map(curvature => Math.abs(curvature)));
    expect(1 / maximumCurvature).toBeGreaterThan(radius * 0.9);
    expect(1 / maximumCurvature).toBeLessThan(radius * 1.1);
  });

  it('sets cant on curve tracks and keeps straight tracks level', () => {
    const radius = 200;
    const deflection = 24 * Math.PI / 180;
    const localPoints: { x: number; z: number }[] = [];
    for (let distance = 0; distance <= 100; distance += 10)
      localPoints.push({ x: distance, z: 0 });
    for (let index = 1; index <= 32; index++) {
      const angle = deflection * index / 32;
      const arcStartX = 100;
      localPoints.push({
        x: arcStartX + radius * Math.sin(angle),
        z: radius * (1 - Math.cos(angle)),
      });
    }
    const heading = deflection;
    let x = 100 + radius * Math.sin(deflection);
    let z = radius * (1 - Math.cos(deflection));
    for (let index = 0; index < 10; index++) {
      x += 10 * Math.cos(heading);
      z += 10 * Math.sin(heading);
      localPoints.push({ x, z });
    }

    const result = createAlignmentFromLineString(
      localPoints.map(point => relativeCoordinate(point.x, point.z)),
      {
        originCoordinate,
        designSpeedKmh: 90,
        gaugeMm: 1067,
        trackModels: [],
        idPrefix: 'cant',
        maxCurveRadius: 2500,
        minCurveRadius: 30,
        minCurveLength: 10,
        minCurveArcLength: 5,
        maxCurveDeflection: 1.0,
        resampleInterval: 2,
        closed: false,
      },
    );

    const tracks = Object.values(result.tracks) as CurvedTrack[];
    const curvedTracks = tracks.filter(track =>
      track.radius !== 0 || Boolean(track.transitionCurves?.length)
    );
    expect(curvedTracks.length).toBeGreaterThan(0);
    expect(curvedTracks.some(track =>
      Math.abs(track.beginCant) > 1e-4 || Math.abs(track.endCant) > 1e-4
    )).toBe(true);
    curvedTracks.forEach(track => {
      if (track.radius !== 0) {
        expect(Math.abs(track.beginCant)).toBeGreaterThan(1e-4);
        expect(track.beginCant).toBeCloseTo(track.endCant, 6);
      }
    });
    tracks.forEach(track => {
      if (track.radius === 0 && !track.transitionCurves?.length) {
        expect(track.beginCant).toBe(0);
        expect(track.endCant).toBe(0);
      }
    });
  });
});

describe('generateTracksFromFeatureCollections', () => {
  it('places a turnout curve so the reference lines intersect at the osm node', () => {
    const angle = Math.atan(1 / 12);
    const mainCoordinates: Position[] = [];
    for (let distance = -100; distance <= 100; distance += 10)
      mainCoordinates.push(localCoordinate(distance, 0));

    const branchCoordinates: Position[] = [];
    for (let distance = 0; distance <= 100; distance += 10) {
      branchCoordinates.push(localCoordinate(
        distance * Math.cos(angle),
        distance * Math.sin(angle),
      ));
    }

    const featureCollection: FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        lineFeature(mainCoordinates, { name: 'main' }),
        lineFeature(branchCoordinates, { name: 'branch' }),
      ],
    };
    const result = generateTracksFromFeatureCollections(
      { 'line-test': { value: featureCollection } },
      { originCoordinate, featureCollectionIds: ['line-test'] },
    );

    const switchEntries = Object.entries(result.switches);
    expect(switchEntries).toHaveLength(1);
    const [switchId, railroadSwitch] = switchEntries[0];
    expect(railroadSwitch.connectedTrackIds).toHaveLength(2);

    const toePositions: THREE.Vector3[] = [];
    let branchCurvature = 0;
    Object.values(result.tracks).forEach(rawTrack => {
      const track = rawTrack as CurvedTrack;
      const deserialized = deserialize(trackTypeId, track) as Track;
      branchCurvature = Math.max(branchCurvature, maxAbsCurvature(track));
      if (track.idOfTrackOrSwitchConnectedFromStart === switchId) {
        toePositions.push(getPosition(deserialized, 0));
      }
      if (track.idOfTrackOrSwitchConnectedFromEnd === switchId) {
        toePositions.push(getPosition(deserialized, track.length));
      }
    });

    expect(toePositions).toHaveLength(3);
    toePositions.forEach(position => {
      expect(position.distanceTo(toePositions[0])).toBeLessThan(0.05);
    });

    const expectedTangent = 1.067 / Math.sin(angle);
    const expectedRadius = expectedTangent / Math.tan(angle / 2);
    expect(Math.abs(toePositions[0].x + expectedTangent)).toBeLessThan(0.5);
    expect(Math.abs(toePositions[0].z)).toBeLessThan(0.5);
    expect(branchCurvature).toBeGreaterThan(0);
    expect(1 / branchCurvature).toBeGreaterThan(expectedRadius * 0.9);
    expect(1 / branchCurvature).toBeLessThan(expectedRadius * 1.15);
  });

  it('keeps the main line and branch tangent at a switch on a curved main line', () => {
    const radius = 200;
    const angle = Math.atan(1 / 12);
    const mainCoordinates: Position[] = [];
    for (let distance = -80; distance <= 80; distance += 4) {
      const theta = distance / radius;
      mainCoordinates.push(localCoordinate(
        radius * Math.sin(theta),
        radius * (1 - Math.cos(theta)),
      ));
    }
    const branchCoordinates: Position[] = [];
    for (let distance = 0; distance <= 100; distance += 5) {
      branchCoordinates.push(localCoordinate(
        distance * Math.cos(angle),
        distance * Math.sin(angle),
      ));
    }

    const featureCollection: FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        lineFeature(mainCoordinates, { name: 'main' }),
        lineFeature(branchCoordinates, { name: 'branch' }),
      ],
    };
    const result = generateTracksFromFeatureCollections(
      { 'line-test': { value: featureCollection } },
      { originCoordinate, featureCollectionIds: ['line-test'] },
    );

    const [switchId] = Object.keys(result.switches);
    Object.values(result.tracks).forEach(rawTrack => {
      const track = rawTrack as CurvedTrack;
      for (const side of ['start', 'end'] as const) {
        const isEnd = side === 'end';
        const cant = isEnd ? track.endCant : track.beginCant;
        const target = isEnd
          ? track.idOfTrackOrSwitchConnectedFromEnd
          : track.idOfTrackOrSwitchConnectedFromStart;
        if (!target) continue;
        if (result.switches[target]) {
          expect(cant).toBe(0);
          continue;
        }
        const other = result.tracks[target] as CurvedTrack | undefined;
        if (!other) continue;
        let otherIsEnd: boolean;
        if (other.idOfTrackOrSwitchConnectedFromStart === '' && other.idOfTrackOrSwitchConnectedFromEnd === '')
          continue;
        if (other.idOfTrackOrSwitchConnectedFromStart === Object.keys(result.tracks).find(id => result.tracks[id] === track))
          otherIsEnd = false;
        else if (other.idOfTrackOrSwitchConnectedFromEnd === Object.keys(result.tracks).find(id => result.tracks[id] === track))
          otherIsEnd = true;
        else
          otherIsEnd = isEnd ? track.connectedFromEndIsToEnd : track.connectedFromStartIsToEnd;
        const otherCant = otherIsEnd ? other.endCant : other.beginCant;
        expect(cant).toBeCloseTo(otherCant, 8);
      }
    });
    const outwardDirections: THREE.Vector3[] = [];
    Object.values(result.tracks).forEach(rawTrack => {
      const track = rawTrack as CurvedTrack;
      const deserialized = deserialize(trackTypeId, track) as Track;
      if (track.idOfTrackOrSwitchConnectedFromStart === switchId) {
        const start = getPosition(deserialized, 0);
        const next = getPosition(deserialized, Math.min(0.01, track.length));
        outwardDirections.push(next.sub(start).normalize());
      }
      if (track.idOfTrackOrSwitchConnectedFromEnd === switchId) {
        const end = getPosition(deserialized, track.length);
        const previous = getPosition(deserialized, Math.max(0, track.length - 0.01));
        outwardDirections.push(previous.sub(end).normalize());
      }
    });

    expect(outwardDirections).toHaveLength(3);
    let oppositeDot = Infinity;
    let firstIndex = 0;
    let secondIndex = 1;
    for (let first = 0; first < outwardDirections.length; first++) {
      for (let second = first + 1; second < outwardDirections.length; second++) {
        const dot = outwardDirections[first].dot(outwardDirections[second]);
        if (dot < oppositeDot) {
          oppositeDot = dot;
          firstIndex = first;
          secondIndex = second;
        }
      }
    }
    const branchIndex = [0, 1, 2].find(index => index !== firstIndex && index !== secondIndex)!;
    const mainForwardIndex = outwardDirections[firstIndex].dot(outwardDirections[branchIndex])
      > outwardDirections[secondIndex].dot(outwardDirections[branchIndex])
      ? firstIndex
      : secondIndex;
    const mainDeviation = Math.acos(Math.max(-1, Math.min(1, -oppositeDot))) * 180 / Math.PI;
    const branchDeviation = Math.acos(Math.max(
      -1,
      Math.min(1, outwardDirections[mainForwardIndex].dot(outwardDirections[branchIndex])),
    )) * 180 / Math.PI;

    expect(mainDeviation).toBeLessThan(1);
    expect(branchDeviation).toBeLessThan(1.5);
  });

  it('keeps crossing tracks straight and connects through pairs directly', () => {
    const angle = 35 * Math.PI / 180;
    const directions: [number, number][] = [
      [1, 0],
      [-1, 0],
      [Math.cos(angle), Math.sin(angle)],
      [-Math.cos(angle), -Math.sin(angle)],
    ];
    const featureCollection: FeatureCollection = {
      type: 'FeatureCollection',
      features: directions.map(([x, z]) => {
        const coordinates: Position[] = [];
        for (let distance = 100; distance >= 0; distance -= 10)
          coordinates.push(localCoordinate(distance * x, distance * z));
        return lineFeature(coordinates, { name: 'crossing' });
      }),
    };

    const result = generateTracksFromFeatureCollections(
      { 'line-test': { value: featureCollection } },
      { originCoordinate, featureCollectionIds: ['line-test'] },
    );

    expect(Object.keys(result.switches)).toHaveLength(0);
    const maximumCurvature = Math.max(
      ...(Object.values(result.tracks) as CurvedTrack[]).map(maxAbsCurvature),
    );
    expect(maximumCurvature).toBe(0);
  });

  it('creates slip curves for a double slip switch crossing', () => {
    const angle = 4 * Math.PI / 180;
    const stationFeature: Feature<Point> = {
      type: 'Feature',
      properties: {
        name: '上野',
        operator: '東日本旅客鉄道',
        railway: 'station',
      },
      geometry: {
        type: 'Point',
        coordinates: localCoordinate(0, 0),
      },
    };
    const lines: { x: number; z: number }[][] = [
      Array.from({ length: 41 }, (_, index) => {
        const distance = -100 + index * 5;
        return [{ x: distance, z: 0 }];
      }).flat(),
      Array.from({ length: 41 }, (_, index) => {
        const distance = -100 + index * 5;
        return [{
          x: distance * Math.cos(angle),
          z: distance * Math.sin(angle),
        }];
      }).flat(),
    ];
    const featureCollection: FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        stationFeature,
        ...lines.map(points => lineFeature(
          points.map(point => localCoordinate(point.x, point.z)),
          {
            name: 'double-slip',
            operator: '東日本旅客鉄道',
          },
        )),
      ],
    };

    const result = generateTracksFromFeatureCollections(
      { 'line-test': { value: featureCollection } },
      { originCoordinate, featureCollectionIds: ['line-test'] },
    );

    const slipTrackIds = Object.keys(result.tracks)
      .filter(trackId => trackId.startsWith('fc-synthetic-slip-'));
    expect(slipTrackIds.length).toBeGreaterThan(0);
    const slipCurvature = Math.max(
      ...slipTrackIds.map(trackId => maxAbsCurvature(result.tracks[trackId] as CurvedTrack)),
    );
    expect(slipCurvature).toBeGreaterThan(0);
    expect(Object.keys(result.switches).length).toBeGreaterThanOrEqual(4);
  });
});
