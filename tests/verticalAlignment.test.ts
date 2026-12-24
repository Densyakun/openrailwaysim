import { describe, expect, it } from 'vitest';
import { trackTypeId, deserialize } from '@/lib/game';
import { getGradient, getHeight, getPosition } from '@/lib/tracks';
import type { SerializableTrack } from '@/lib/tracks';
import { merc, terrainZoom } from '@/lib/terrain';
import {
  applyTerrainVerticalAlignmentToTrackChain,
  createVerticalProfile,
  createVerticalProfileFromControls,
} from '@/lib/verticalAlignment';
import type { TerrainHeightmaps } from '@/lib/verticalAlignment';

describe('vertical alignment', () => {
  it('keeps a constant-grade terrain section as one grade', () => {
    const profile = createVerticalProfile(
      Array.from({ length: 121 }, (_, index) => ({
        distance: index * 5,
        height: index * 5 * 0.01,
      })),
    );

    expect(profile).toBeDefined();
    expect(profile!.vertices.length).toBe(2);
    expect(profile!.verticalCurveLength).toBe(0);
    expect(profile!.constantGradeLength).toBeCloseTo(600, 3);
    expect(getGradient(100, profile!.gradients)).toBeCloseTo(10, 1);
    expect(getGradient(500, profile!.gradients)).toBeCloseTo(10, 1);
  });

  it('uses shorter vertical curves than constant-grade sections', () => {
    const profile = createVerticalProfile(
      Array.from({ length: 121 }, (_, index) => {
        const distance = index * 5;
        return {
          distance,
          height: distance <= 300
            ? distance * 0.005
            : 1.5 + (distance - 300) * 0.015,
        };
      }),
    );

    expect(profile).toBeDefined();
    expect(profile!.verticalCurveLength).toBeGreaterThan(0);
    expect(profile!.constantGradeLength).toBeGreaterThan(profile!.verticalCurveLength);
    expect(Math.abs(getGradient(100, profile!.gradients) - 5)).toBeLessThan(1);
    expect(Math.abs(getGradient(500, profile!.gradients) - 15)).toBeLessThan(1);
  });

  it('uses control heights for constant grades and shorter vertical curves', () => {
    const profile = createVerticalProfileFromControls([
      { distance: 0, height: 0 },
      { distance: 300, height: 1.5 },
      { distance: 600, height: 6 },
    ]);

    expect(profile).toBeDefined();
    expect(profile!.vertices.length).toBe(3);
    expect(profile!.verticalCurveLength).toBeGreaterThan(0);
    expect(profile!.constantGradeLength).toBeGreaterThan(profile!.verticalCurveLength);
    expect(getGradient(100, profile!.gradients)).toBeCloseTo(5, 1);
    expect(getGradient(500, profile!.gradients)).toBeCloseTo(15, 1);
    expect(getHeight(600, profile!.gradients)).toBeCloseTo(6, 1);
  });

  it('uses a nearby station height as a control point', () => {
    const heightmap = Array.from({ length: 256 }, () =>
      Array.from({ length: 256 }, () => 12));
    const [px, py] = merc.px([0, 0], terrainZoom) as [number, number];
    const terrains: TerrainHeightmaps = {
      [Math.floor(py / 256)]: {
        [Math.floor(px / 256)]: heightmap,
      },
    };
    const track: SerializableTrack = {
      position: [0, 0, 0],
      rotationY: 0,
      length: 100,
      radius: 0,
      gradients: { 0: 0 },
      idOfTrackOrSwitchConnectedFromStart: '',
      idOfTrackOrSwitchConnectedFromEnd: '',
      connectedFromStartIsTrack: true,
      connectedFromEndIsTrack: true,
      connectedFromStartIsToEnd: false,
      connectedFromEndIsToEnd: false,
      beginCant: 0,
      endCant: 0,
      trackModels: [],
    };
    const tracks = { track };
    const profile = applyTerrainVerticalAlignmentToTrackChain(
      ['track'],
      tracks,
      [0, 0],
      terrains,
      { stationMatchRadiusMeters: 10, stationControlMinSpacingMeters: 10 },
      false,
      [{ x: 50, z: 0, height: 20 }],
    );

    expect(profile).toBeDefined();
    expect(profile!.vertices.some(vertex =>
      Math.abs(vertex.distance - 50) < 1 && Math.abs(vertex.height - 20) < 0.1
    )).toBe(true);
    const end = getPosition(deserialize(trackTypeId, track), track.length);
    expect(end.y).toBeCloseTo(12, 1);
  });

  it('applies terrain elevation and gradients to a track chain', () => {
    const heightmap = Array.from({ length: 256 }, () =>
      Array.from({ length: 256 }, () => 12));
    const [px, py] = merc.px([0, 0], terrainZoom) as [number, number];
    const tileX = Math.floor(px / 256);
    const tileY = Math.floor(py / 256);
    const terrains: TerrainHeightmaps = {
      [tileY]: {
        [tileX]: heightmap,
      },
    };
    const track: SerializableTrack = {
      position: [0, 0, 0],
      rotationY: 0,
      length: 100,
      radius: 0,
      gradients: { 0: 0 },
      idOfTrackOrSwitchConnectedFromStart: '',
      idOfTrackOrSwitchConnectedFromEnd: '',
      connectedFromStartIsTrack: true,
      connectedFromEndIsTrack: true,
      connectedFromStartIsToEnd: false,
      connectedFromEndIsToEnd: false,
      beginCant: 0,
      endCant: 0,
      trackModels: [],
    };
    const tracks = { track };

    const profile = applyTerrainVerticalAlignmentToTrackChain(
      ['track'],
      tracks,
      [0, 0],
      terrains,
    );

    expect(profile).toBeDefined();
    expect(track.position[1]).toBeCloseTo(12, 2);
    expect(getGradient(50, track.gradients)).toBeCloseTo(0, 3);
    expect(getHeight(100, track.gradients)).toBeCloseTo(0, 3);
    const serialized = deserialize(trackTypeId, track);
    const end = getPosition(serialized, track.length);
    expect(end.y).toBeCloseTo(12, 2);
  });
});
