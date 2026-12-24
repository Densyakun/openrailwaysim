import * as THREE from 'three';
import {
  getCant,
  getPosition,
  getRotation,
  type Track,
  type TrackModel,
} from '@/lib/tracks';
import { getRotationFromTwoPoints } from './index';

export type TrackModelPlacement = {
  modelPath: string;
  from: number;
  to: number;
  isInclined: boolean;
  tilt: number;
  isRail: boolean;
  minDistance: number;
  maxDistance: number;
  color?: string;
};

function pushPlacement(
  placements: TrackModelPlacement[],
  trackModel: TrackModel,
  track: Track,
  from: number,
  to: number,
  isInclined: boolean,
  tilt: number,
  isRail: boolean,
  color?: string,
) {
  placements.push({
    modelPath: trackModel.modelPath,
    from,
    to,
    isInclined,
    tilt,
    isRail,
    minDistance: trackModel.minDistance,
    maxDistance: trackModel.maxDistance,
    color,
  });
}

export function collectTrackModelPlacements(
  track: Track,
  lengthOfPoints: readonly number[],
  cantList: readonly number[],
  color?: string,
  switchMode = false,
): TrackModelPlacement[] {
  const placements: TrackModelPlacement[] = [];
  const { length, trackModels } = track;

  lengthOfPoints.forEach((currentLength, pointIndex) => {
    if (pointIndex === 0) return;
    const previousLength = lengthOfPoints[pointIndex - 1];
    trackModels.forEach(trackModel => {
      if (
        trackModel.interval !== 0
        || currentLength < trackModel.start
        || (trackModel.end !== -1 && trackModel.end < previousLength)
      ) return;
      pushPlacement(
        placements,
        trackModel,
        track,
        Math.max(previousLength, trackModel.start),
        Math.min(currentLength, trackModel.end === -1 ? length : trackModel.end),
        trackModel.isInclined,
        trackModel.isTilting ? (cantList[pointIndex - 1] ?? 0) : 0,
        !switchMode,
        color,
      );
    });
  });

  trackModels.forEach(trackModel => {
    if (trackModel.start === trackModel.end) {
      pushPlacement(
        placements,
        trackModel,
        track,
        trackModel.start,
        trackModel.start + trackModel.span,
        trackModel.isInclined,
        trackModel.isTilting ? getCant(track, trackModel.start) : 0,
        false,
        color,
      );
      return;
    }

    if (trackModel.interval === 0) return;

    const modelLength = (trackModel.end === -1 ? length : trackModel.end) - trackModel.start;
    const modelCount = Math.round(modelLength / trackModel.interval);
    for (let index = 0; index < modelCount; index++) {
      const from = trackModel.start + modelLength * index / modelCount;
      const to = trackModel.span === 0
        ? from
        : trackModel.span === -1
          ? trackModel.start + modelLength * (index + 1) / modelCount
          : from + trackModel.span;
      pushPlacement(
        placements,
        trackModel,
        track,
        from,
        to,
        trackModel.isInclined,
        trackModel.isTilting
          ? getCant(track, modelLength * (index - 0.5) / modelCount)
          : 0,
        false,
        color,
      );
    }
  });

  return placements;
}

export function createTrackModelMatrix(
  track: Track,
  placement: TrackModelPlacement,
  overrideGradients?: { [key: number]: number },
) {
  const fromPosition = getPosition(track, placement.from, overrideGradients);
  if (placement.from === placement.to) {
    const rotation = getRotation(track, placement.from);
    rotation.z = -placement.tilt;
    return new THREE.Matrix4().compose(
      fromPosition,
      new THREE.Quaternion().setFromEuler(rotation),
      new THREE.Vector3(1, 1, 1),
    );
  }

  const toPosition = getPosition(track, placement.to, overrideGradients);
  if (!placement.isInclined) toPosition.y = fromPosition.y;
  const rotation = getRotationFromTwoPoints(fromPosition, toPosition, placement.tilt);
  const scaleZ = placement.isRail ? fromPosition.distanceTo(toPosition) : 1;
  return new THREE.Matrix4().compose(
    fromPosition,
    new THREE.Quaternion().setFromEuler(rotation),
    new THREE.Vector3(1, 1, scaleZ),
  );
}
