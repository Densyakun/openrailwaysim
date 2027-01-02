import * as THREE from 'three';
import type { Feature } from 'geojson';
import { describe, expect, it } from 'vitest';
import { generateTracksFromFeatureCollections } from '@/lib/featureCollectionTracks';
import {
  normalizeAlignmentAnnotations,
  type AlignmentAnnotation,
} from '@/lib/alignmentAnnotations';
import { getCoordinateFromRelativePosition } from '@/lib/gis';
import { createFeatureStationLocator } from '@/lib/client/tracks/featureStation';
import { deserialize, trackTypeId } from '@/lib/game';
import type { TransitionCurve } from '@/lib/tracks';

const origin: [number, number] = [139.7, 35.6];

function localCoordinate(x: number, z: number) {
  return getCoordinateFromRelativePosition(
    new THREE.Vector3(x, 0, z),
    origin,
  );
}

function createCollection(features: Feature[]) {
  return {
    test: {
      value: {
        type: 'FeatureCollection' as const,
        features,
      },
    },
  };
}

function lineFeature(z: number) {
  return {
    type: 'Feature',
    properties: { railway: 'rail' },
    geometry: {
      type: 'LineString',
      coordinates: [-200, -100, 0, 100, 200].map(x => localCoordinate(x, z)),
    },
  };
}

function trackLengths(result: ReturnType<typeof generateTracksFromFeatureCollections>, prefix: string) {
  return result.trackIds
    .filter(id => id.startsWith(prefix))
    .map(id => deserialize(trackTypeId, result.tracks[id]).length);
}

describe('alignment annotations', () => {
  it('normalizes memo, alignment and parallel annotations', () => {
    const annotations = normalizeAlignmentAnnotations({
      alignmentAnnotations: [
        {
          kind: 'memo',
          selector: { wayId: '123' },
          station: 10,
          memo: 'カーブ開始',
        },
        {
          kind: 'alignment',
          selector: { collectionId: 'test', featureIndex: 0 },
          elements: [
            { type: 'straight', length: 100 },
            { type: 'circular', radius: 200, angleDegrees: 15, direction: 'left' },
          ],
        },
        {
          kind: 'parallel',
          reference: { collectionId: 'test', featureIndex: 0 },
          target: { collectionId: 'test', featureIndex: 1 },
          distance: 3.8,
        },
      ],
    });
    expect(annotations).toHaveLength(3);
    expect(annotations[0].kind).toBe('memo');
    expect(annotations[1].kind).toBe('alignment');
    expect(annotations[2].kind).toBe('parallel');
  });

  it('keeps feature-relative ranges on memo annotations', () => {
    const coordinates = [
      localCoordinate(0, 0),
      localCoordinate(100, 0),
      localCoordinate(200, 0),
    ];
    const locator = createFeatureStationLocator(coordinates, origin);
    expect(locator.totalLength).toBeCloseTo(200, 1);
    expect(locator.getAtStation(50).position.x).toBeCloseTo(50, 1);
    expect(locator.getAtStation(150).position.x).toBeCloseTo(150, 1);
    const hit = locator.getStationFromSegmentPoint(
      1,
      new THREE.Vector3(125, 0, 0),
    );
    expect(hit.station).toBeCloseTo(125, 1);

    const annotations = normalizeAlignmentAnnotations([{
      kind: 'memo',
      selector: {
        collectionId: 'line-yamanote',
        featureIndex: 0,
        fromStation: 125,
        toStation: 175,
      },
      memo: '曲線区間',
    }, {
      kind: 'memo',
      selector: {
        collectionId: 'line-yamanote',
        featureIndex: 0,
        fromStation: 0,
        toStation: 50,
      },
      shape: 'straight',
    }]);
    expect(annotations).toHaveLength(2);
    expect(annotations[0].kind).toBe('memo');
    if (annotations[0].kind === 'memo') {
      expect(annotations[0].selector.fromStation).toBe(125);
      expect(annotations[0].selector.toStation).toBe(175);
    }
    expect(annotations[1].kind).toBe('memo');
    if (annotations[1].kind === 'memo') {
      expect(annotations[1].shape).toBe('straight');
      expect(annotations[1].memo).toBe('');
    }

    const centerlineAnnotations = normalizeAlignmentAnnotations([{
      kind: 'memo',
      selector: {
        collectionId: 'line-yamanote',
        featureIndex: 0,
        fromStation: 0,
        toStation: 100,
      },
      shape: 'circular',
      radiusMode: 'reference',
      radiusReference: {
        centerlineOf: [
          { collectionId: 'line-yamanote', featureIndex: 0 },
          { collectionId: 'line-yamanote', featureIndex: 1 },
        ],
      },
      radiusOffset: 3.8,
    }]);
    expect(centerlineAnnotations).toHaveLength(1);
    if (centerlineAnnotations[0].kind === 'memo') {
      expect(centerlineAnnotations[0].radiusMode).toBe('reference');
      expect(centerlineAnnotations[0].radiusOffset).toBe(3.8);
      const reference = centerlineAnnotations[0].radiusReference;
      expect(reference && 'centerlineOf' in reference).toBe(true);
    }
  });

  it('generates explicit straight, transition and circular elements', () => {
    const annotations: AlignmentAnnotation[] = [{
      kind: 'alignment',
      selector: { collectionId: 'test', featureIndex: 0 },
      elements: [
        { type: 'straight', length: 100 },
        { type: 'transition', length: 30, beginRadius: null, endRadius: 100, direction: 'right' },
        { type: 'circular', radius: 100, angleDegrees: 30, direction: 'right' },
        { type: 'transition', length: 30, beginRadius: 100, endRadius: null, direction: 'right' },
        { type: 'straight', length: 100 },
      ],
    }];
    const result = generateTracksFromFeatureCollections(
      createCollection([lineFeature(0), lineFeature(-5)]),
      { originCoordinate: origin, alignmentAnnotations: annotations },
    );
    const ids = result.trackIds.filter(id => id.startsWith('fc-test-0-'));
    expect(ids).toHaveLength(5);
    const tracks = ids.map(id => deserialize(trackTypeId, result.tracks[id]));
    expect(tracks[0].radius).toBe(0);
    expect(tracks[2].radius).toBeCloseTo(100, 3);
    expect(tracks[2].length).toBeCloseTo(100 * Math.PI / 6, 2);
    expect((tracks[1] as TransitionCurve).beginCurvature ?? 0).toBeCloseTo(0, 6);
    expect((tracks[1] as TransitionCurve).endCurvature).toBeCloseTo(-0.01, 6);
    expect(tracks[1].endCant).toBeCloseTo(tracks[2].beginCant, 6);
    expect(tracks[3].beginCant).toBeCloseTo(tracks[2].endCant, 6);
  });

  it('keeps constant spacing and correct curve lengths for parallel tracks', () => {
    const reference = Array.from({ length: 31 }, (_, index) => {
      const angle = index * Math.PI / 90;
      return localCoordinate(200 * Math.cos(angle), 200 * Math.sin(angle));
    });
    const target = Array.from({ length: 31 }, (_, index) => {
      const angle = index * Math.PI / 90;
      return localCoordinate(204 * Math.cos(angle), 204 * Math.sin(angle));
    });
    const annotations: AlignmentAnnotation[] = [{
      kind: 'parallel',
      reference: { collectionId: 'test', featureIndex: 0 },
      target: { collectionId: 'test', featureIndex: 1 },
      distance: 4,
      side: 'left',
      distanceMode: 'center',
    }];
    const result = generateTracksFromFeatureCollections(
      createCollection([
        { type: 'Feature', properties: { railway: 'rail' }, geometry: { type: 'LineString', coordinates: reference } },
        { type: 'Feature', properties: { railway: 'rail' }, geometry: { type: 'LineString', coordinates: target } },
      ]),
      { originCoordinate: origin, alignmentAnnotations: annotations },
    );
    const referenceLength = trackLengths(result, 'fc-test-0-').reduce((a, b) => a + b, 0);
    const targetLength = trackLengths(result, 'fc-test-1-').reduce((a, b) => a + b, 0);
    expect(referenceLength).toBeGreaterThan(200);
    expect(targetLength).toBeGreaterThan(referenceLength);
    expect(targetLength / referenceLength).toBeCloseTo(204 / 200, 1);
  });
});
