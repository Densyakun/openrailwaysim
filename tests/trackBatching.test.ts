import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Track, TrackModel } from '@/lib/tracks';
import {
  collectTrackModelPlacements,
  createTrackModelMatrix,
} from '@/lib/client/tracks/batching';

function createTrack(overrides: Partial<Track> = {}): Track {
  return {
    position: new THREE.Vector3(),
    rotationY: 0,
    length: 100,
    radius: 0,
    gradients: { 0: 0 },
    trackModels: [],
    idOfTrackOrSwitchConnectedFromStart: '',
    idOfTrackOrSwitchConnectedFromEnd: '',
    connectedFromStartIsTrack: true,
    connectedFromEndIsTrack: true,
    connectedFromStartIsToEnd: false,
    connectedFromEndIsToEnd: false,
    beginCant: 0,
    endCant: 0,
    ...overrides,
  };
}

function createRailModel(overrides: Partial<TrackModel> = {}): TrackModel {
  return {
    modelPath: 'rail.gltf',
    start: 0,
    end: -1,
    isInclined: true,
    isTilting: true,
    span: 0,
    interval: 0,
    minDistance: 0,
    maxDistance: 0,
    ...overrides,
  };
}

describe('track batching helpers', () => {
  it('creates one continuous rail placement per alignment segment', () => {
    const track = createTrack({ trackModels: [createRailModel()] });
    const placements = collectTrackModelPlacements(
      track,
      [0, 50, 100],
      [0, 0],
      '#ff0',
    );

    expect(placements).toHaveLength(2);
    expect(placements.map(placement => [placement.from, placement.to]))
      .toEqual([[0, 50], [50, 100]]);
    expect(placements.every(placement =>
      placement.isRail && placement.color === '#ff0'
    )).toBe(true);
  });

  it('creates repeated placements for interval models', () => {
    const track = createTrack({
      length: 100,
      trackModels: [createRailModel({ start: 0, end: 50, interval: 10 })],
    });
    const placements = collectTrackModelPlacements(track, [0, 100], [0]);

    expect(placements).toHaveLength(5);
    expect(placements[0]).toMatchObject({ from: 0, to: 0, isRail: false });
  });

  it('builds a stretched matrix for rail placements and a unit scale otherwise', () => {
    const track = createTrack({ trackModels: [createRailModel()] });
    const [rail] = collectTrackModelPlacements(track, [0, 100], [0]);
    const railMatrix = createTrackModelMatrix(track, rail);
    const railScale = new THREE.Vector3();
    railMatrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), railScale);
    expect(railScale.z).toBeCloseTo(100, 4);

    const [model] = collectTrackModelPlacements(track, [0, 100], [0]).map(
      placement => ({ ...placement, isRail: false }),
    );
    const modelMatrix = createTrackModelMatrix(track, model);
    const modelScale = new THREE.Vector3();
    modelMatrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), modelScale);
    expect(modelScale.z).toBeCloseTo(1, 4);
  });
});
