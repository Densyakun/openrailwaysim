import * as THREE from 'three';
import type { Position } from 'geojson';
import { getRelativePosition } from '@/lib/gis';

export function getLineStringCoordinates(
  feature: { geometry?: { type: string; coordinates?: unknown } } | undefined,
): Position[] | undefined {
  if (!feature || feature.geometry?.type !== 'LineString') return undefined;
  return feature.geometry.coordinates as Position[];
}

export function createFeatureStationLocator(
  coordinates: Position[],
  originCoordinate: Position,
) {
  const local = coordinates.map(coordinate => getRelativePosition(coordinate, originCoordinate));
  const distances = [0];
  for (let index = 1; index < local.length; index++) {
    distances.push(
      distances[index - 1]
        + Math.hypot(
          local[index].x - local[index - 1].x,
          local[index].z - local[index - 1].z,
        ),
    );
  }
  const totalLength = distances[distances.length - 1];
  const clampStation = (station: number) =>
    Math.max(0, Math.min(totalLength, station));

  const getAtStation = (rawStation: number) => {
    const station = clampStation(rawStation);
    let index = 0;
    while (index + 1 < distances.length - 1 && distances[index + 1] < station)
      index++;
    const start = coordinates[index];
    const end = coordinates[index + 1];
    const segmentStart = local[index];
    const segmentEnd = local[index + 1];
    const segmentLength = distances[index + 1] - distances[index];
    const t = segmentLength > 1e-9
      ? (station - distances[index]) / segmentLength
      : 0;
    return {
      station,
      position: {
        x: segmentStart.x + (segmentEnd.x - segmentStart.x) * t,
        z: segmentStart.z + (segmentEnd.z - segmentStart.z) * t,
      },
      coordinate: [
        start[0] + (end[0] - start[0]) * t,
        start[1] + (end[1] - start[1]) * t,
      ] as Position,
    };
  };

  const getStationFromSegmentPoint = (
    segmentIndex: number,
    point: THREE.Vector3,
  ) => {
    const index = Math.max(0, Math.min(coordinates.length - 2, segmentIndex));
    const start = local[index];
    const end = local[index + 1];
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const lengthSquared = dx * dx + dz * dz;
    const t = lengthSquared > 1e-9
      ? Math.max(0, Math.min(1,
        ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared,
      ))
      : 0;
    const station = distances[index]
      + (distances[index + 1] - distances[index]) * t;
    const a = coordinates[index];
    const b = coordinates[index + 1];
    return {
      station,
      coordinate: [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
      ] as Position,
    };
  };

  return { totalLength, getAtStation, getStationFromSegmentPoint };
}
