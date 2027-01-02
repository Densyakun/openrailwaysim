// OSM の LineString から、直線・緩和曲線・円曲線で構成される軌道を作成する
import * as THREE from "three";
import type { Position } from "geojson";
import { deserialize, trackTypeId } from "./game";
import {
  applyTransitionCurveToSerializableTrack, connectTwoTracks, createTransitionCurve,
  getPosition, getTransitionCurveData,
} from "./tracks";
import type { SerializableTrack, Track, TrackModel, TransitionCurve } from "./tracks";
import { getRelativePosition } from "./gis";
import type { ExplicitAlignmentElement } from "./alignmentAnnotations";

export type LineAlignmentOptions = {
  originCoordinate: Position;
  designSpeedKmh: number;
  gaugeMm: number;
  trackModels: TrackModel[];
  idPrefix: string;
  /** これより緩い曲線は直線として扱う（半径 m） */
  maxCurveRadius?: number;
  /** 円曲線半径の下限（m） */
  minCurveRadius?: number;
  minCurveLength?: number;
  /** これより短い円曲線は直線として扱う（m） */
  minCurveArcLength?: number;
  /** 1つの曲線区間で許容する最大の向き変化（rad） */
  maxCurveDeflection?: number;
  resampleInterval?: number;
  closed?: boolean;
  minStartStraightLength?: number;
  minEndStraightLength?: number;
  forcedStartDirection?: { x: number; z: number };
  forcedEndDirection?: { x: number; z: number };
  curveRadiusOverrides?: {
    fromStation: number;
    toStation: number;
    radius: number;
  }[];
};

export type LineAlignmentResult = {
  tracks: { [trackId: string]: SerializableTrack };
  trackIds: string[];
  curveCount: number;
};

type Vec2 = { x: number; z: number };

type Line = {
  point: Vec2;
  dir: Vec2;
};

type CurveInterval = {
  start: number;
  end: number;
  sign: number;
};

type Kinematics = {
  distances: number[];
  headings: number[];
  curvatures: number[];
};

type CurvePlan = {
  interval: CurveInterval;
  lineIn: Line;
  lineOut: Line;
  pi: Vec2;
  deflection: number;
  isRight: boolean;
  fittedRadius: number;
  radius: number;
  transitionLength: number;
  tangentLength: number;
  ts: Vec2;
  st: Vec2;
};

const PI = Math.PI;

function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, z: a.z + b.z };
}

function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, z: a.z - b.z };
}

function mul(a: Vec2, scalar: number): Vec2 {
  return { x: a.x * scalar, z: a.z * scalar };
}

function dot(a: Vec2, b: Vec2) {
  return a.x * b.x + a.z * b.z;
}

function cross(a: Vec2, b: Vec2) {
  return a.x * b.z - a.z * b.x;
}

function length(a: Vec2) {
  return Math.hypot(a.x, a.z);
}

function distance(a: Vec2, b: Vec2) {
  return length(sub(a, b));
}

function normalize(a: Vec2): Vec2 {
  const len = length(a);
  return len < 1e-9 ? { x: 0, z: 0 } : { x: a.x / len, z: a.z / len };
}

function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function headingToDirection(heading: number): Vec2 {
  return { x: Math.cos(heading), z: -Math.sin(heading) };
}

function directionToHeading(direction: Vec2) {
  return Math.atan2(-direction.z, direction.x);
}

function unwrapHeading(previous: number, current: number) {
  let value = current;
  while (value - previous > PI) value -= PI * 2;
  while (value - previous < -PI) value += PI * 2;
  return value;
}

function projectPolyline(coordinates: Position[], originCoordinate: Position): Vec2[] {
  return coordinates.map(coordinate => {
    const position = getRelativePosition(coordinate, originCoordinate);
    return { x: position.x, z: position.z };
  });
}

function resamplePolyline(points: Vec2[], interval: number): Vec2[] {
  if (points.length < 2) return [...points];

  let totalLength = 0;
  for (let index = 1; index < points.length; index++)
    totalLength += distance(points[index - 1], points[index]);
  if (totalLength < 1e-6) return [points[0], points[points.length - 1]];

  const segments = Math.max(1, Math.round(totalLength / interval));
  const step = totalLength / segments;
  const result: Vec2[] = [points[0]];
  let accumulated = 0;
  let targetDistance = step;

  for (let index = 1; index < points.length && result.length <= segments; index++) {
    const a = points[index - 1];
    const b = points[index];
    const segmentLength = distance(a, b);
    if (segmentLength < 1e-6) continue;

    while (result.length <= segments && targetDistance <= accumulated + segmentLength + 1e-9) {
      const t = (targetDistance - accumulated) / segmentLength;
      result.push(lerp(a, b, Math.max(0, Math.min(1, t))));
      targetDistance += step;
    }

    accumulated += segmentLength;
  }

  const last = points[points.length - 1];
  if (distance(result[result.length - 1], last) > 1e-3)
    result.push(last);
  else
    result[result.length - 1] = last;

  return result;
}

function computeKinematics(points: Vec2[], interval: number): Kinematics {
  const count = points.length;
  const distances = new Array<number>(count).fill(0);

  for (let index = 1; index < count; index++)
    distances[index] = distances[index - 1] + distance(points[index - 1], points[index]);

  const headingWindow = Math.max(1, Math.round(8 / interval));
  const headings = new Array<number>(count).fill(0);

  for (let index = 0; index < count; index++) {
    const window = Math.min(headingWindow, index, count - 1 - index);
    if (window === 0) {
      const start = index === 0 ? 0 : count - 2;
      const end = index === 0 ? 1 : count - 1;
      headings[index] = directionToHeading(sub(points[end], points[start]));
    } else {
      headings[index] = directionToHeading(sub(points[index + window], points[index - window]));
    }
  }

  for (let index = 1; index < count; index++)
    headings[index] = unwrapHeading(headings[index - 1], headings[index]);

  if (3 <= count) {
    headings[0] = 2 * headings[1] - headings[2];
    headings[count - 1] = 2 * headings[count - 2] - headings[count - 3];
  }

  const curvatureWindow = Math.max(1, Math.round(4 / interval));
  const rawCurvatures = new Array<number>(count).fill(0);

  for (let index = 0; index < count; index++) {
    const start = Math.max(0, index - curvatureWindow);
    const end = Math.min(count - 1, index + curvatureWindow);
    const distance_ = distances[end] - distances[start];
    rawCurvatures[index] = distance_ > 1e-6
      ? (headings[end] - headings[start]) / distance_
      : 0;
  }

  const smoothingRadius = 2;
  const curvatures = rawCurvatures.map((_, index) => {
    let sum = 0;
    let count_ = 0;
    for (let offset = -smoothingRadius; offset <= smoothingRadius; offset++) {
      const target = index + offset;
      if (target < 0 || count <= target) continue;
      sum += rawCurvatures[target];
      count_++;
    }
    return count_ ? sum / count_ : 0;
  });

  return { distances, headings, curvatures };
}

function detectCurveIntervals(
  kinematics: Kinematics,
  options: Required<Pick<LineAlignmentOptions, "resampleInterval" | "maxCurveRadius" | "minCurveLength">>,
): CurveInterval[] {
  const threshold = 1 / options.maxCurveRadius;
  const flags = kinematics.curvatures.map(curvature => Math.abs(curvature) > threshold);
  const rawIntervals: CurveInterval[] = [];

  let index = 0;
  while (index < flags.length) {
    if (!flags[index]) {
      index++;
      continue;
    }

    let end = index;
    let sum = 0;
    const sign = Math.sign(kinematics.curvatures[index]) || 1;
    while (
      end < flags.length
      && flags[end]
      && Math.sign(kinematics.curvatures[end]) === sign
    ) {
      sum += kinematics.curvatures[end];
      end++;
    }

    rawIntervals.push({
      start: index,
      end: end - 1,
      sign: Math.sign(sum),
    });
    index = end;
  }

  const mergeGap = Math.max(1, Math.round(5 / options.resampleInterval));
  const merged: CurveInterval[] = [];

  rawIntervals.forEach(interval => {
    const previous = merged[merged.length - 1];
    if (
      previous
      && interval.start - previous.end <= mergeGap
      && Math.sign(interval.sign) === Math.sign(previous.sign)
    ) {
      previous.end = interval.end;
      previous.sign = Math.sign(previous.sign + interval.sign);
    } else {
      merged.push({ ...interval });
    }
  });

  return merged.filter(interval => {
    const runLength = kinematics.distances[interval.end] - kinematics.distances[interval.start];
    if (runLength < options.minCurveLength) return false;

    const deflection = Math.abs(kinematics.headings[interval.end] - kinematics.headings[interval.start]);
    return 0.5 * PI / 180 < deflection;
  });
}

function splitLongCurveIntervals(
  intervals: CurveInterval[],
  kinematics: Kinematics,
  maxDeflection: number,
): CurveInterval[] {
  const result: CurveInterval[] = [];

  intervals.forEach(interval => {
    let start = interval.start;

    while (start < interval.end) {
      let end = start;

      while (
        end < interval.end
        && Math.abs(kinematics.headings[end + 1] - kinematics.headings[start]) <= maxDeflection
      ) {
        end++;
      }

      if (end === start) end = Math.min(interval.end, start + 1);
      result.push({ start, end, sign: interval.sign });
      start = end;
    }
  });

  return result;
}

function rotateClosedPolyline(points: Vec2[], kinematics: Kinematics, intervals: CurveInterval[]): Vec2[] {
  if (intervals.length === 0) return points;

  const count = points.length;
  const uniqueCount = count - 1;
  if (uniqueCount < 2) return points;

  const gaps: { start: number; end: number; size: number }[] = [];

  intervals.forEach((interval, index) => {
    const next = intervals[(index + 1) % intervals.length];
    const start = interval.end;
    const end = index === intervals.length - 1 ? next.start + uniqueCount : next.start;
    gaps.push({ start, end, size: end - start });
  });

  const longest = gaps.sort((a, b) => b.size - a.size)[0];
  if (!longest) return points;

  const cut = Math.floor(((longest.start + longest.end) / 2) % uniqueCount);
  if (cut === 0) return points;

  const base = points.slice(0, uniqueCount);
  const rotated = [...base.slice(cut), ...base.slice(0, cut)];
  rotated.push(rotated[0]);
  return rotated;
}

function fitLine(points: Vec2[]): Line | null {
  if (points.length < 2) return null;

  let centerX = 0;
  let centerZ = 0;
  points.forEach(point => {
    centerX += point.x;
    centerZ += point.z;
  });
  centerX /= points.length;
  centerZ /= points.length;

  let xx = 0;
  let xz = 0;
  let zz = 0;

  points.forEach(point => {
    const x = point.x - centerX;
    const z = point.z - centerZ;
    xx += x * x;
    xz += x * z;
    zz += z * z;
  });

  const theta = 0.5 * Math.atan2(2 * xz, xx - zz);
  let direction = { x: Math.cos(theta), z: Math.sin(theta) };

  const travel = sub(points[points.length - 1], points[0]);
  if (dot(direction, travel) < 0)
    direction = mul(direction, -1);

  if (length(direction) < 1e-6) return null;

  return {
    point: { x: centerX, z: centerZ },
    dir: normalize(direction),
  };
}

function lineFromHeading(point: Vec2, heading: number): Line {
  return { point, dir: headingToDirection(heading) };
}

function projectPointOntoLine(point: Vec2, line: Line): Vec2 {
  return add(line.point, mul(line.dir, dot(sub(point, line.point), line.dir)));
}

function intersectLines(a: Line, b: Line): Vec2 | null {
  const denominator = cross(a.dir, b.dir);
  if (Math.abs(denominator) < 1e-8) return null;

  const t = cross(sub(b.point, a.point), b.dir) / denominator;
  if (!Number.isFinite(t)) return null;

  return add(a.point, mul(a.dir, t));
}

function fitCircle(points: Vec2[]): { center: Vec2; radius: number } | null {
  if (points.length < 3) return null;

  let sumX = 0;
  let sumZ = 0;
  let sumXX = 0;
  let sumXZ = 0;
  let sumZZ = 0;
  let sumXXX = 0;
  let sumXZZ = 0;
  let sumXXZ = 0;
  let sumZZZ = 0;

  points.forEach(point => {
    const x = point.x;
    const z = point.z;
    sumX += x;
    sumZ += z;
    sumXX += x * x;
    sumXZ += x * z;
    sumZZ += z * z;
    sumXXX += x * x * x;
    sumXZZ += x * z * z;
    sumXXZ += x * x * z;
    sumZZZ += z * z * z;
  });

  const count = points.length;
  const a11 = sumXX;
  const a12 = sumXZ;
  const a13 = sumX;
  const a21 = sumXZ;
  const a22 = sumZZ;
  const a23 = sumZ;
  const a31 = sumX;
  const a32 = sumZ;
  const a33 = count;

  const b1 = -(sumXXX + sumXZZ);
  const b2 = -(sumXXZ + sumZZZ);
  const b3 = -(sumXX + sumZZ);

  const determinant =
    a11 * (a22 * a33 - a23 * a32)
    - a12 * (a21 * a33 - a23 * a31)
    + a13 * (a21 * a32 - a22 * a31);

  if (Math.abs(determinant) < 1e-9) return null;

  const solve = (replace: number) => {
    const matrix = [
      [a11, a12, a13],
      [a21, a22, a23],
      [a31, a32, a33],
    ];
    const values = [b1, b2, b3];
    matrix.forEach((row, index) => {
      row[replace] = values[index];
    });

    const det =
      matrix[0][0] * (matrix[1][1] * matrix[2][2] - matrix[1][2] * matrix[2][1])
      - matrix[0][1] * (matrix[1][0] * matrix[2][2] - matrix[1][2] * matrix[2][0])
      + matrix[0][2] * (matrix[1][0] * matrix[2][1] - matrix[1][1] * matrix[2][0]);

    return det / determinant;
  };

  const d = solve(0);
  const e = solve(1);
  const f = solve(2);
  const centerX = -d / 2;
  const centerZ = -e / 2;

  const radius = Math.sqrt(Math.max(0, centerX * centerX + centerZ * centerZ - f));
  if (!Number.isFinite(radius) || radius <= 0) return null;

  return {
    center: { x: centerX, z: centerZ },
    radius,
  };
}

/**
 * 緩和曲線長を求める。
 * 在来線の一般的な計算（カントによる3点支持・乗り心地・カント不足の変化）を使用する。
 */
export function calculateCantMeters(designSpeedKmh: number, radius: number, gaugeMm: number) {
  if (!Number.isFinite(radius) || radius <= 0) return 0;

  const speed = Math.max(0, designSpeedKmh);
  const standardGauge = gaugeMm >= 1435;
  const cantConstant = standardGauge ? 11.3 : 8.4;
  const maxCant = 0.105;
  return Math.min(maxCant, Math.max(0, cantConstant * speed * speed / radius / 1000));
}

export function calculateCantAngle(designSpeedKmh: number, radius: number, gaugeMm: number) {
  if (!Number.isFinite(radius) || radius <= 0) return 0;

  const cantMeters = calculateCantMeters(designSpeedKmh, radius, gaugeMm);
  const gaugeMeters = gaugeMm / 1000;
  if (gaugeMeters <= 0) return 0;
  return Math.asin(clamp(cantMeters / gaugeMeters, -1, 1));
}

export function calculateTransitionLength(designSpeedKmh: number, radius: number, gaugeMm: number) {
  if (!Number.isFinite(radius) || radius <= 0) return 0;

  const speed = Math.max(0, designSpeedKmh);
  const standardGauge = gaugeMm >= 1435;
  const cant = calculateCantMeters(designSpeedKmh, radius, gaugeMm);
  const cantDeficiency = standardGauge ? 0.050 : 0.070;

  const l1 = 300 * cant;
  const l2 = (standardGauge ? 7.4 : 10.0) * cant * speed;
  const l3 = (standardGauge ? 6.7 : 9.0) * cantDeficiency * speed;

  return clamp(Math.max(10, l1, l2, l3), 10, 200);
}

function tangentLength(radius: number, transitionLength: number, deflection: number) {
  const shift = transitionLength ** 2 / (24 * radius)
    - transitionLength ** 4 / (2688 * radius ** 3);
  return (radius + shift) * Math.tan(Math.abs(deflection) / 2) + transitionLength / 2;
}

/**
 * 実際に作成する緩和曲線・円曲線の数値積分結果から接線長を求める。
 * 級数近似の誤差で軌道の接続点がずれるのを防ぐ。
 */
function actualTangentLength(
  radius: number,
  transitionLength: number,
  deflection: number,
  isRight: boolean,
) {
  const deflectionAbs = Math.abs(deflection);
  if (transitionLength < 0.01) return tangentLength(radius, 0, deflectionAbs);
  const sign = isRight ? -1 : 1;
  const curvature = sign / radius;
  const first = getTransitionCurveData(0, curvature, transitionLength);
  const circularAngle = deflectionAbs - 2 * Math.abs(first.endRotationY);

  if (circularAngle < 0) return null;

  const circularLength = radius * circularAngle;
  const circular = {
    position: first.endPosition.clone(),
    rotationY: first.endRotationY,
    length: circularLength,
    radius: isRight ? radius : -radius,
    gradients: { 0: 0 },
    trackModels: [],
  } as unknown as Track;
  const circularEnd = getPosition(circular, circularLength);
  const secondStartHeading = first.endRotationY + sign * circularLength / radius;
  const second = getTransitionCurveData(curvature, 0, transitionLength);

  const cos = Math.cos(secondStartHeading);
  const sin = Math.sin(secondStartHeading);
  const endX = circularEnd.x + second.endPosition.x * cos + second.endPosition.z * sin;
  const endZ = circularEnd.z - second.endPosition.x * sin + second.endPosition.z * cos;
  const endHeading = secondStartHeading + second.endRotationY;

  const direction = { x: Math.cos(endHeading), z: -Math.sin(endHeading) };
  const denominator = direction.z;
  if (Math.abs(denominator) < 1e-9) return null;

  const t = (endX * direction.z - endZ * direction.x) / denominator;
  return Number.isFinite(t) && t > 0 ? t : null;
}

function solveCurve(
  fittedRadius: number,
  designSpeedKmh: number,
  gaugeMm: number,
  deflection: number,
  tangentLimit: number,
  minRadius: number,
) {
  const deflectionAbs = Math.abs(deflection);
  if (deflectionAbs < 1e-5 || tangentLimit <= 0) return null;

  const nominalTransition = calculateTransitionLength(designSpeedKmh, fittedRadius, gaugeMm);
  let radius = clamp(fittedRadius, minRadius, 20000);
  let transitionLength = Math.min(nominalTransition, 0.8 * radius * deflectionAbs);
  let tangent = tangentLength(radius, transitionLength, deflectionAbs);

  for (let iteration = 0; iteration < 60 && tangent > tangentLimit; iteration++) {
    if (transitionLength > 1) {
      transitionLength *= 0.7;
    } else {
      radius *= 0.9;
      if (radius < minRadius) break;
    }

    transitionLength = Math.min(transitionLength, 0.8 * radius * deflectionAbs);
    tangent = tangentLength(radius, transitionLength, deflectionAbs);
  }

  if (transitionLength < 5 || tangent > tangentLimit) {
    transitionLength = 0;
    radius = clamp(
      Math.min(fittedRadius, tangentLimit / Math.tan(deflectionAbs / 2)),
      minRadius,
      20000,
    );
    tangent = tangentLength(radius, transitionLength, deflectionAbs);
  }

  if (!Number.isFinite(radius) || radius < minRadius || !Number.isFinite(tangent) || tangent <= 0)
    return null;

  return { radius, transitionLength, tangent };
}

function fitCurveToTangent(
  fittedRadius: number,
  designSpeedKmh: number,
  gaugeMm: number,
  deflection: number,
  targetTangent: number,
  minRadius: number,
) {
  const deflectionAbs = Math.abs(deflection);
  if (deflectionAbs < 1e-5 || targetTangent <= 0) return null;

  const nominalTransition = calculateTransitionLength(designSpeedKmh, fittedRadius, gaugeMm);
  let radius = clamp(fittedRadius, minRadius, 20000);
  let transitionLength = Math.min(nominalTransition, 0.8 * radius * deflectionAbs);
  let tangent = tangentLength(radius, transitionLength, deflectionAbs);

  for (let iteration = 0; iteration < 80 && Math.abs(tangent - targetTangent) > 0.001; iteration++) {
    if (tangent > targetTangent) {
      if (transitionLength > 1)
        transitionLength *= 0.85;
      else
        radius *= 0.95;
    } else {
      transitionLength = Math.min(nominalTransition, transitionLength * 1.05 + 0.1);
      if (transitionLength >= nominalTransition)
        radius *= 1.02;
    }

    if (radius < minRadius) radius = minRadius;
    if (radius > 20000) radius = 20000;
    transitionLength = Math.min(transitionLength, 0.8 * radius * deflectionAbs);
    tangent = tangentLength(radius, transitionLength, deflectionAbs);
  }

  if (transitionLength < 5) {
    transitionLength = 0;
    radius = clamp(
      Math.min(fittedRadius, targetTangent / Math.tan(deflectionAbs / 2)),
      minRadius,
      20000,
    );
    tangent = tangentLength(radius, transitionLength, deflectionAbs);
  }

  if (!Number.isFinite(radius) || !Number.isFinite(tangent) || tangent <= 0)
    return null;

  return { radius, transitionLength, tangent };
}

function fitCurveToActualTangent(
  fittedRadius: number,
  designSpeedKmh: number,
  gaugeMm: number,
  deflection: number,
  isRight: boolean,
  targetTangent: number,
  minRadius: number,
) {
  const deflectionAbs = Math.abs(deflection);
  if (deflectionAbs < 1e-5 || targetTangent <= 0.1) return null;

  const nominalTransition = calculateTransitionLength(designSpeedKmh, fittedRadius, gaugeMm);
  let radius = clamp(fittedRadius, minRadius, 20000);
  let transitionLength = Math.min(nominalTransition, 0.8 * radius * deflectionAbs);
  let tangent = actualTangentLength(radius, transitionLength, deflection, isRight)
    ?? tangentLength(radius, transitionLength, deflectionAbs);

  for (let iteration = 0; iteration < 80 && Math.abs(tangent - targetTangent) > 0.001; iteration++) {
    if (tangent > targetTangent) {
      if (transitionLength > 1)
        transitionLength *= 0.85;
      else
        radius *= 0.95;
    } else {
      transitionLength = Math.min(nominalTransition, transitionLength * 1.05 + 0.1);
      if (transitionLength >= nominalTransition)
        radius *= 1.02;
    }

    radius = clamp(radius, minRadius, 20000);
    transitionLength = Math.min(transitionLength, 0.8 * radius * deflectionAbs);
    tangent = actualTangentLength(radius, transitionLength, deflection, isRight)
      ?? tangentLength(radius, transitionLength, deflectionAbs);
  }

  if (transitionLength < 5) {
    transitionLength = 0;
    radius = clamp(
      Math.min(fittedRadius, targetTangent / Math.tan(deflectionAbs / 2)),
      minRadius,
      20000,
    );
    tangent = actualTangentLength(radius, transitionLength, deflection, isRight)
      ?? tangentLength(radius, transitionLength, deflectionAbs);
  }

  if (!Number.isFinite(radius) || !Number.isFinite(tangent) || tangent <= 0) {
    const fallbackRadius = targetTangent / Math.tan(deflectionAbs / 2);
    if (!Number.isFinite(fallbackRadius) || fallbackRadius <= 0) return null;
    return { radius: fallbackRadius, transitionLength: 0, tangent: targetTangent };
  }

  return { radius, transitionLength, tangent };
}

function createStraightTrack(
  position: Vec2,
  direction: Vec2,
  trackLength: number,
  trackModels: TrackModel[],
): SerializableTrack {
  return {
    position: [position.x, 0, position.z],
    rotationY: directionToHeading(direction),
    length: trackLength,
    radius: 0,
    gradients: { 0: 0 },
    idOfTrackOrSwitchConnectedFromStart: "",
    idOfTrackOrSwitchConnectedFromEnd: "",
    connectedFromStartIsTrack: true,
    connectedFromEndIsTrack: true,
    connectedFromStartIsToEnd: false,
    connectedFromEndIsToEnd: false,
    beginCant: 0,
    endCant: 0,
    trackModels,
  };
}

function createCircularTrack(
  position: Vec2,
  heading: number,
  trackLength: number,
  radius: number,
  trackModels: TrackModel[],
): SerializableTrack {
  return {
    position: [position.x, 0, position.z],
    rotationY: heading,
    length: trackLength,
    radius,
    gradients: { 0: 0 },
    idOfTrackOrSwitchConnectedFromStart: "",
    idOfTrackOrSwitchConnectedFromEnd: "",
    connectedFromStartIsTrack: true,
    connectedFromEndIsTrack: true,
    connectedFromStartIsToEnd: false,
    connectedFromEndIsToEnd: false,
    beginCant: 0,
    endCant: 0,
    trackModels,
  };
}

function roundNumber(value: number, digits: number) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

type EditableTransitionTrack = SerializableTrack & {
  endPosition: [number, number, number];
  endRotationY: number;
  beginCurvature: number;
  endCurvature: number;
  curveDirection: boolean;
  transitionCurves: {
    position: [number, number, number];
    rotationY: number;
    curvature: number;
  }[];
};

function extendTransitionTrack(
  track: EditableTransitionTrack,
  side: 'start' | 'end',
  extraLength: number,
) {
  if (extraLength <= 1e-6 || !track.curveDirection) return;
  const oldLength = track.length;
  const beginCurvature = track.beginCurvature;
  const endCurvature = track.endCurvature;
  const newLength = oldLength + extraLength;
  let newPosition: [number, number, number] = [...track.position];

  if (side === 'start') {
    const direction = new THREE.Vector3(1, 0, 0)
      .applyEuler(new THREE.Euler(0, track.rotationY));
    newPosition = [
      track.position[0] - direction.x * extraLength,
      track.position[1] - direction.y * extraLength,
      track.position[2] - direction.z * extraLength,
    ];
  }

  const count = Math.max(2, Math.round(newLength));
  const segmentLength = newLength / count;
  const position = new THREE.Vector3();
  let rotationY = 0;
  const transitionCurves: EditableTransitionTrack['transitionCurves'] = [];
  const curvatureAt = (distance: number) => {
    if (side === 'start') {
      if (distance <= extraLength) return 0;
      const progress = Math.min(1, (distance - extraLength) / oldLength);
      return beginCurvature + (endCurvature - beginCurvature) * progress;
    }
    if (distance >= oldLength) return 0;
    const progress = Math.max(0, distance / oldLength);
    return beginCurvature + (endCurvature - beginCurvature) * progress;
  };

  for (let index = 0; index < count; index++) {
    const distance = (index + 0.5) * segmentLength;
    const curvature = curvatureAt(distance);
    transitionCurves.push({
      position: [position.x, position.y, position.z],
      rotationY,
      curvature,
    });
    if (Math.abs(curvature) < 1e-12) {
      position.add(
        new THREE.Vector3(1, 0, 0)
          .applyEuler(new THREE.Euler(0, rotationY))
          .multiplyScalar(segmentLength),
      );
    } else {
      const radius = 1 / curvature;
      position.add(
        new THREE.Vector3(0, 0, radius)
          .applyEuler(new THREE.Euler(0, rotationY))
          .add(new THREE.Vector3(0, 0, -radius)
            .applyEuler(new THREE.Euler(0, segmentLength / -radius + rotationY))),
      );
      rotationY += segmentLength / radius;
    }
  }

  track.position = newPosition;
  track.length = newLength;
  track.transitionCurves = transitionCurves;
  track.endPosition = [position.x, position.y, position.z];
  track.endRotationY = rotationY;
}

function roundTrack(track: SerializableTrack): SerializableTrack {
  const result = { ...track } as SerializableTrack & {
    endPosition?: [number, number, number];
    endRotationY?: number;
    beginCurvature?: number;
    endCurvature?: number;
    transitionCurves?: { position: [number, number, number]; rotationY: number; curvature: number }[];
  };

  result.position = result.position.map(value => roundNumber(value, 3)) as [number, number, number];
  result.length = roundNumber(result.length, 3);
  result.radius = roundNumber(result.radius, 3);
  result.rotationY = roundNumber(result.rotationY, 6);

  if (result.endPosition)
    result.endPosition = result.endPosition.map(value => roundNumber(value, 3)) as [number, number, number];
  if (typeof result.endRotationY === "number")
    result.endRotationY = roundNumber(result.endRotationY, 6);
  if (typeof result.beginCurvature === "number")
    result.beginCurvature = roundNumber(result.beginCurvature, 8);
  if (typeof result.endCurvature === "number")
    result.endCurvature = roundNumber(result.endCurvature, 8);
  if (result.transitionCurves)
    result.transitionCurves = result.transitionCurves.map(transition => ({
      position: transition.position.map(value => roundNumber(value, 3)) as [number, number, number],
      rotationY: roundNumber(transition.rotationY, 6),
      curvature: roundNumber(transition.curvature, 8),
    }));

  return result;
}

function getTrackEnd(track: SerializableTrack) {
  const deserialized = deserialize(trackTypeId, track) as Track;
  const position = getPosition(deserialized, deserialized.length);
  return {
    position: { x: position.x, z: position.z },
    heading: getHeadingAt(deserialized, deserialized.length),
  };
}

function getHeadingAt(track: Track, trackLength: number) {
  const transition = track as Track & {
    endPosition?: THREE.Vector3;
    endRotationY?: number;
    curveDirection?: boolean;
  };

  if (transition.endPosition !== undefined && typeof transition.endRotationY === "number")
    return track.rotationY + (transition.curveDirection ? 1 : -1) * transition.endRotationY;

  if (track.radius !== 0)
    return track.rotationY + trackLength / -track.radius;

  return track.rotationY;
}

function createTransitionToCurve(
  position: Vec2,
  heading: number,
  transitionLength: number,
  radius: number,
  isRight: boolean,
  trackModels: TrackModel[],
) {
  return createTransitionCurve(
    [position.x, 0, position.z],
    heading,
    transitionLength,
    radius,
    isRight,
    trackModels,
  );
}

function createCurveToTransition(
  position: Vec2,
  heading: number,
  transitionLength: number,
  radius: number,
  isRight: boolean,
  trackModels: TrackModel[],
) {
  const transitionData = getTransitionCurveData(
    isRight ? -1 / radius : 1 / radius,
    0,
    transitionLength,
  );

  const track: SerializableTrack = {
    position: [position.x, 0, position.z],
    rotationY: heading,
    length: transitionLength,
    radius: 0,
    gradients: { 0: 0 },
    idOfTrackOrSwitchConnectedFromStart: "",
    idOfTrackOrSwitchConnectedFromEnd: "",
    connectedFromStartIsTrack: true,
    connectedFromEndIsTrack: true,
    connectedFromStartIsToEnd: false,
    connectedFromEndIsToEnd: false,
    beginCant: 0,
    endCant: 0,
    trackModels,
  };

  return applyTransitionCurveToSerializableTrack(track, {
    ...transitionData,
    curveDirection: true,
  } as TransitionCurve) as SerializableTrack;
}

type AlignmentEdgeDirections = {
  start?: Vec2;
  end?: Vec2;
};

function fitLines(
  points: Vec2[],
  kinematics: Kinematics,
  intervals: CurveInterval[],
  closed: boolean,
  edgeDirections?: AlignmentEdgeDirections,
) {
  const lines: (Line | null)[] = [];
  const spans: Vec2[][] = [];

  for (let index = 0; index <= intervals.length; index++) {
    const start = index === 0 ? 0 : intervals[index - 1].end;
    const end = index === intervals.length ? points.length - 1 : intervals[index].start;
    const span = points.slice(start, Math.max(start + 1, end + 1));
    spans.push(span);
  }

  if (closed && 1 < spans.length) {
    const combined = [...spans[spans.length - 1], ...spans[0]];
    const line = fitLine(combined);
    if (line) line.point = { ...points[0] };
    lines.push(line);
    for (let index = 1; index < spans.length - 1; index++)
      lines.push(fitLine(spans[index]));
    lines.push(line);
    return lines;
  }

  if (!closed && spans.length === 1) {
    const start = points[0];
    const end = points[points.length - 1];
    const difference = sub(end, start);
    const line = 1e-6 < length(difference)
      ? { point: { ...start }, dir: normalize(difference) }
      : lineFromHeading(start, kinematics.headings[0]);
    lines.push(line);
    return lines;
  }

  spans.forEach((span, index) => {
    if (index === 0 && edgeDirections?.start) {
      lines.push(lineFromHeading(points[0], directionToHeading(edgeDirections.start)));
      return;
    }
    if (index === spans.length - 1 && edgeDirections?.end) {
      lines.push(lineFromHeading(
        points[points.length - 1],
        directionToHeading(edgeDirections.end),
      ));
      return;
    }
    const line = fitLine(span);
    if (line) {
      if (index === 0) line.point = { ...points[0] };
      if (index === spans.length - 1) line.point = { ...points[points.length - 1] };
      lines.push(line);
      return;
    }

    const spanStart = index === 0 ? 0 : intervals[index - 1].end;
    const spanEnd = index === intervals.length ? points.length - 1 : intervals[index].start;
    const midpointIndex = Math.max(0, Math.min(points.length - 1, Math.round((spanStart + spanEnd) / 2)));
    const start = points[spanStart] ?? points[midpointIndex];
    const end = points[spanEnd] ?? start;
    if (index === 0)
      lines.push(lineFromHeading(start, kinematics.headings[spanStart]));
    else if (index === spans.length - 1)
      lines.push(lineFromHeading(end, kinematics.headings[spanEnd]));
    else
      lines.push(lineFromHeading(lerp(start, end, 0.5), kinematics.headings[midpointIndex]));
  });

  return lines;
}

function removeUnusableIntervals(
  points: Vec2[],
  kinematics: Kinematics,
  intervals: CurveInterval[],
  closed: boolean,
  edgeDirections?: AlignmentEdgeDirections,
) {
  const current = [...intervals];

  for (let attempt = 0; attempt < intervals.length + 4; attempt++) {
    const lines = fitLines(points, kinematics, current, closed, edgeDirections);
    let badIndex = -1;

    for (let index = 0; index < current.length; index++) {
      const lineIn = lines[index];
      const lineOut = lines[index + 1];
      if (!lineIn || !lineOut) {
        badIndex = index;
        break;
      }

      const intersection = intersectLines(lineIn, lineOut);
      if (!intersection) {
        badIndex = index;
        break;
      }

      const deflection = Math.atan2(-cross(lineIn.dir, lineOut.dir), dot(lineIn.dir, lineOut.dir));
      if (Math.abs(deflection) < 0.5 * PI / 180) {
        badIndex = index;
        break;
      }
    }

    if (badIndex === -1) return current;
    current.splice(badIndex, 1);
    if (current.length === 0) return current;
  }

  return current;
}

function buildCurvePlans(
  points: Vec2[],
  kinematics: Kinematics,
  intervals: CurveInterval[],
  lines: Line[],
  options: Required<Pick<LineAlignmentOptions, "designSpeedKmh" | "gaugeMm" | "minCurveRadius" | "closed">> & {
    curveRadiusOverrides?: LineAlignmentOptions["curveRadiusOverrides"];
  },
): (CurvePlan | null)[] {
  return intervals.map((interval, index) => {
    const lineIn = lines[index];
    const lineOut = lines[index + 1];
    if (!lineIn || !lineOut) return null;

    const pi = intersectLines(lineIn, lineOut);
    if (!pi) return null;

    const deflection = Math.atan2(-cross(lineIn.dir, lineOut.dir), dot(lineIn.dir, lineOut.dir));
    if (Math.abs(deflection) < 0.5 * PI / 180) return null;

    const circle = fitCircle(points.slice(interval.start, interval.end + 1));
    const averageCurvature = Math.abs(
      kinematics.curvatures
        .slice(interval.start, interval.end + 1)
        .reduce((sum, curvature) => sum + Math.abs(curvature), 0)
        / Math.max(1, interval.end - interval.start + 1),
    );
    const midpointStation = (
      kinematics.distances[interval.start] + kinematics.distances[interval.end]
    ) / 2;
    const radiusOverride = options.curveRadiusOverrides?.find(override =>
      override.fromStation <= midpointStation
      && midpointStation <= override.toStation
    );
    const fittedRadius = radiusOverride?.radius
      ?? circle?.radius
      ?? (averageCurvature > 1e-8 ? 1 / averageCurvature : 1000);

    return {
      interval,
      lineIn,
      lineOut,
      pi,
      deflection,
      isRight: deflection < 0,
      fittedRadius: clamp(fittedRadius, options.minCurveRadius, 20000),
      radius: 0,
      transitionLength: 0,
      tangentLength: 0,
      ts: pi,
      st: pi,
    };
  });
}

function buildPlansForIntervals(
  points: Vec2[],
  kinematics: Kinematics,
  intervals: CurveInterval[],
  closed: boolean,
  minCurveArcLength: number,
  options: Required<Pick<LineAlignmentOptions, "designSpeedKmh" | "gaugeMm" | "minCurveRadius" | "closed">> & {
    curveRadiusOverrides?: LineAlignmentOptions["curveRadiusOverrides"];
  },
  edgeDirections?: AlignmentEdgeDirections,
) {
  let lines = fitLines(points, kinematics, intervals, closed, edgeDirections) as Line[];
  let built = buildCurvePlans(points, kinematics, intervals, lines, options);

  for (let attempt = 0; attempt < intervals.length + 4; attempt++) {
    const badIndex = built.findIndex(plan =>
      plan === null || Math.abs(plan.deflection) * plan.fittedRadius < minCurveArcLength
    );

    if (badIndex === -1) break;

    intervals.splice(badIndex, 1);
    if (!intervals.length)
      return { lines: [] as Line[], plans: [] as CurvePlan[] };

    lines = fitLines(points, kinematics, intervals, closed, edgeDirections) as Line[];
    built = buildCurvePlans(points, kinematics, intervals, lines, options);
  }

  return {
    lines,
    plans: built.filter((plan): plan is CurvePlan => plan !== null),
  };
}

function computeLineDistances(
  plans: CurvePlan[],
  lines: Line[],
  startPoint: Vec2,
  endPoint: Vec2,
  closed: boolean,
) {
  const lineDistances: number[] = [];

  for (let index = 0; index <= plans.length; index++) {
    if (index === 0) {
      const startProjection = projectPointOntoLine(startPoint, lines[0]);
      lineDistances.push(Math.max(0, dot(sub(plans[0].pi, startProjection), lines[0].dir)));
    } else if (index === plans.length) {
      const endProjection = closed ? projectPointOntoLine(startPoint, lines[index]) : projectPointOntoLine(endPoint, lines[index]);
      lineDistances.push(Math.max(0, dot(sub(endProjection, plans[plans.length - 1].pi), lines[index].dir)));
    } else {
      lineDistances.push(Math.max(0, dot(sub(plans[index].pi, plans[index - 1].pi), lines[index].dir)));
    }
  }

  return lineDistances;
}

function refreshPlanTangents(plans: CurvePlan[]) {
  plans.forEach(plan => {
    const actual = actualTangentLength(
      plan.radius,
      plan.transitionLength,
      plan.deflection,
      plan.isRight,
    );
    if (actual !== null) plan.tangentLength = actual;
    plan.ts = sub(plan.pi, mul(plan.lineIn.dir, plan.tangentLength));
    plan.st = add(plan.pi, mul(plan.lineOut.dir, plan.tangentLength));
  });
}

function absorbSmallStraightGaps(
  plans: CurvePlan[],
  lines: Line[],
  startPoint: Vec2,
  endPoint: Vec2,
  closed: boolean,
  options: Required<Pick<LineAlignmentOptions, "designSpeedKmh" | "gaugeMm" | "minCurveRadius">>,
) {
  if (!plans.length || !lines.length) return;

  const getGaps = () => {
    const gaps: number[] = [];
    const startProjection = projectPointOntoLine(startPoint, lines[0]);
    gaps.push(dot(sub(plans[0].ts, startProjection), lines[0].dir));
    for (let index = 1; index < plans.length; index++)
      gaps.push(dot(sub(plans[index].ts, plans[index - 1].st), lines[index].dir));
    const lastLine = lines[Math.min(lines.length - 1, plans.length)];
    const endProjection = closed
      ? projectPointOntoLine(startPoint, lastLine)
      : projectPointOntoLine(endPoint, lastLine);
    gaps.push(dot(
      sub(endProjection, plans[plans.length - 1].st),
      lastLine.dir,
    ));
    return gaps;
  };

  const increaseTangent = (plan: CurvePlan, delta: number) => {
    const solved = fitCurveToActualTangent(
      plan.fittedRadius,
      options.designSpeedKmh,
      options.gaugeMm,
      plan.deflection,
      plan.isRight,
      plan.tangentLength + delta,
      options.minCurveRadius,
    );
    if (!solved) return;
    plan.radius = solved.radius;
    plan.transitionLength = solved.transitionLength;
    plan.tangentLength = solved.tangent;
  };

  for (let iteration = 0; iteration < 200; iteration++) {
    const gaps = getGaps();
    const gapIndex = gaps.findIndex(gap => 1e-4 < gap && gap < 1);
    if (gapIndex === -1) break;
    const gap = gaps[gapIndex];
    const candidates: number[] = [];
    if (gapIndex < plans.length) candidates.push(gapIndex);
    if (0 < gapIndex) candidates.push(gapIndex - 1);

    let selectedPlan = -1;
    let selectedDelta = 0;
    candidates.forEach(planIndex => {
      const otherGapIndex = planIndex === gapIndex ? gapIndex + 1 : gapIndex - 1;
      const otherGap = gaps[otherGapIndex] ?? 0;
      const delta = Math.max(0, Math.min(gap, otherGap));
      if (selectedDelta < delta) {
        selectedDelta = delta;
        selectedPlan = planIndex;
      }
    });
    if (selectedPlan === -1 || selectedDelta < 1e-4) {
      // Consume what we can even when the neighboring gap is small.
      const planIndex = candidates[0];
      const otherGapIndex = planIndex === gapIndex ? gapIndex + 1 : gapIndex - 1;
      const otherGap = gaps[otherGapIndex] ?? 0;
      selectedPlan = planIndex;
      selectedDelta = Math.max(1e-4, Math.min(gap, Math.max(0, otherGap)));
    }
    increaseTangent(plans[selectedPlan], selectedDelta);
    refreshPlanTangents(plans);
  }
}

function applyTangentLimits(
  plans: CurvePlan[],
  lines: Line[],
  startPoint: Vec2,
  endPoint: Vec2,
  closed: boolean,
  options: Required<Pick<LineAlignmentOptions, "designSpeedKmh" | "gaugeMm" | "minCurveRadius">> & {
    minStartStraightLength?: number;
    minEndStraightLength?: number;
  },
) {
  if (plans.length === 0) return;

  const lineDistances = computeLineDistances(plans, lines, startPoint, endPoint, closed);
  const startMargin = options.minStartStraightLength ?? 0;
  const endMargin = options.minEndStraightLength ?? 0;

  plans.forEach((plan, index) => {
    let left = lineDistances[index];
    let right = lineDistances[index + 1];
    if (index === 0 && 0 < startMargin) left = Math.max(0, left - startMargin);
    if (index === plans.length - 1 && 0 < endMargin)
      right = Math.max(0, right - endMargin);
    const edge = index === 0 || index === plans.length - 1;
    const limit = Math.min(left, right) * (edge ? 0.98 : 0.49);
    const solved = solveCurve(
      plan.fittedRadius,
      options.designSpeedKmh,
      options.gaugeMm,
      plan.deflection,
      limit,
      options.minCurveRadius,
    );

    if (solved) {
      plan.radius = solved.radius;
      plan.transitionLength = solved.transitionLength;
      plan.tangentLength = solved.tangent;
    } else {
      plan.radius = plan.fittedRadius;
      plan.transitionLength = 0;
      plan.tangentLength = Math.min(limit, tangentLength(plan.radius, 0, plan.deflection));
    }
  });

  for (let iteration = 0; iteration < 3; iteration++) {
    for (let index = 1; index < plans.length; index++) {
      const available = lineDistances[index];
      const total = plans[index - 1].tangentLength + plans[index].tangentLength;
      if (total <= available * 0.98) continue;

      const target = available * 0.98 / total;
      plans[index - 1].tangentLength *= target;
      plans[index].tangentLength *= target;

      const left = fitCurveToTangent(
        plans[index - 1].fittedRadius,
        options.designSpeedKmh,
        options.gaugeMm,
        plans[index - 1].deflection,
        plans[index - 1].tangentLength,
        options.minCurveRadius,
      );
      const right = fitCurveToTangent(
        plans[index].fittedRadius,
        options.designSpeedKmh,
        options.gaugeMm,
        plans[index].deflection,
        plans[index].tangentLength,
        options.minCurveRadius,
      );

      if (left) {
        plans[index - 1].radius = left.radius;
        plans[index - 1].transitionLength = left.transitionLength;
        plans[index - 1].tangentLength = left.tangent;
      }

      if (right) {
        plans[index].radius = right.radius;
        plans[index].transitionLength = right.transitionLength;
        plans[index].tangentLength = right.tangent;
      }
    }

    if (plans.length > 0) {
      const firstLimit = 0 < startMargin
        ? Math.max(0, lineDistances[0] - startMargin)
        : lineDistances[0] * 0.98;
      if (plans[0].tangentLength > firstLimit) {
        const solved = fitCurveToTangent(
          plans[0].fittedRadius,
          options.designSpeedKmh,
          options.gaugeMm,
          plans[0].deflection,
          firstLimit,
          options.minCurveRadius,
        );
        if (solved) {
          plans[0].radius = solved.radius;
          plans[0].transitionLength = solved.transitionLength;
          plans[0].tangentLength = solved.tangent;
        }
      }

      const lastIndex = plans.length - 1;
      const lastLimit = 0 < endMargin
        ? Math.max(0, lineDistances[lastIndex + 1] - endMargin)
        : lineDistances[lastIndex + 1] * 0.98;
      if (plans[lastIndex].tangentLength > lastLimit) {
        const solved = fitCurveToTangent(
          plans[lastIndex].fittedRadius,
          options.designSpeedKmh,
          options.gaugeMm,
          plans[lastIndex].deflection,
          lastLimit,
          options.minCurveRadius,
        );
        if (solved) {
          plans[lastIndex].radius = solved.radius;
          plans[lastIndex].transitionLength = solved.transitionLength;
          plans[lastIndex].tangentLength = solved.tangent;
        }
      }
    }
  }

  const refreshTangents = () => {
    plans.forEach(plan => {
      const actual = actualTangentLength(
        plan.radius,
        plan.transitionLength,
        plan.deflection,
        plan.isRight,
      );

      if (actual !== null)
        plan.tangentLength = actual;

      plan.ts = sub(plan.pi, mul(plan.lineIn.dir, plan.tangentLength));
      plan.st = add(plan.pi, mul(plan.lineOut.dir, plan.tangentLength));
    });
  };

  refreshTangents();

  for (let iteration = 0; iteration < 5; iteration++) {
    let changed = false;

    for (let index = 1; index < plans.length; index++) {
      const available = lineDistances[index];
      const total = plans[index - 1].tangentLength + plans[index].tangentLength;
      if (total <= available * 0.98) continue;

      const target = available * 0.49;
      const left = fitCurveToActualTangent(
        plans[index - 1].fittedRadius,
        options.designSpeedKmh,
        options.gaugeMm,
        plans[index - 1].deflection,
        plans[index - 1].isRight,
        target,
        options.minCurveRadius,
      );
      const right = fitCurveToActualTangent(
        plans[index].fittedRadius,
        options.designSpeedKmh,
        options.gaugeMm,
        plans[index].deflection,
        plans[index].isRight,
        target,
        options.minCurveRadius,
      );

      if (left) {
        plans[index - 1].radius = left.radius;
        plans[index - 1].transitionLength = left.transitionLength;
        plans[index - 1].tangentLength = left.tangent;
        changed = true;
      }

      if (right) {
        plans[index].radius = right.radius;
        plans[index].transitionLength = right.transitionLength;
        plans[index].tangentLength = right.tangent;
        changed = true;
      }
    }

    if (plans.length > 0) {
      const firstLimit = 0 < startMargin
        ? Math.max(0, lineDistances[0] - startMargin)
        : lineDistances[0] * 0.98;
      if (plans[0].tangentLength > firstLimit) {
        const solved = fitCurveToActualTangent(
          plans[0].fittedRadius,
          options.designSpeedKmh,
          options.gaugeMm,
          plans[0].deflection,
          plans[0].isRight,
          firstLimit,
          options.minCurveRadius,
        );
        if (solved) {
          plans[0].radius = solved.radius;
          plans[0].transitionLength = solved.transitionLength;
          plans[0].tangentLength = solved.tangent;
          changed = true;
        }
      }

      const lastIndex = plans.length - 1;
      const lastLimit = 0 < endMargin
        ? Math.max(0, lineDistances[lastIndex + 1] - endMargin)
        : lineDistances[lastIndex + 1] * 0.98;
      if (plans[lastIndex].tangentLength > lastLimit) {
        const solved = fitCurveToActualTangent(
          plans[lastIndex].fittedRadius,
          options.designSpeedKmh,
          options.gaugeMm,
          plans[lastIndex].deflection,
          plans[lastIndex].isRight,
          lastLimit,
          options.minCurveRadius,
        );
        if (solved) {
          plans[lastIndex].radius = solved.radius;
          plans[lastIndex].transitionLength = solved.transitionLength;
          plans[lastIndex].tangentLength = solved.tangent;
          changed = true;
        }
      }
    }

    refreshTangents();
    if (!changed) break;
  }
}

export function createAlignmentFromExplicitElements(
  coordinates: Position[],
  elements: ExplicitAlignmentElement[],
  options: LineAlignmentOptions,
): LineAlignmentResult {
  const projected = projectPolyline(coordinates, options.originCoordinate);
  if (projected.length < 2 || !elements.length)
    return { tracks: {}, trackIds: [], curveCount: 0 };

  const tracks: { [trackId: string]: SerializableTrack } = {};
  const trackIds: string[] = [];
  let previousId = "";
  const addTrack = (track: SerializableTrack) => {
    const trackId = `${options.idPrefix}-track-${trackIds.length}`;
    const storedTrack = roundTrack(track);
    if (previousId)
      connectTwoTracks(tracks[previousId], previousId, true, storedTrack, trackId, false);
    tracks[trackId] = storedTrack;
    trackIds.push(trackId);
    previousId = trackId;
    return storedTrack;
  };

  let position = { ...projected[0] };
  let heading = directionToHeading(
    normalize(sub(projected[1], projected[0])),
  );
  let curveCount = 0;

  const cantForCurvature = (curvature: number) => {
    if (Math.abs(curvature) < 1e-9) return 0;
    const magnitude = calculateCantAngle(
      options.designSpeedKmh,
      1 / Math.abs(curvature),
      options.gaugeMm,
    );
    return curvature < 0 ? magnitude : -magnitude;
  };

  elements.forEach(element => {
    if (element.type === 'straight') {
      if (element.length <= 0.01) return;
      const direction = headingToDirection(heading);
      addTrack(createStraightTrack(position, direction, element.length, options.trackModels));
      position = add(position, mul(direction, element.length));
      return;
    }

    if (element.type === 'circular') {
      const length = element.angleDegrees !== undefined
        ? Math.abs(element.angleDegrees) * PI / 180 * element.radius
        : element.length ?? 0;
      if (length <= 0.01) return;
      const isRight = element.direction === 'right';
      const radius = isRight ? element.radius : -element.radius;
      const cantMagnitude = calculateCantAngle(
        options.designSpeedKmh,
        element.radius,
        options.gaugeMm,
      );
      const cant = isRight ? cantMagnitude : -cantMagnitude;
      const track = {
        ...createCircularTrack(
          position,
          heading,
          length,
          radius,
          options.trackModels,
        ),
        beginCant: cant,
        endCant: cant,
      };
      addTrack(track);
      const end = getTrackEnd(tracks[trackIds[trackIds.length - 1]]);
      position = end.position;
      heading = end.heading;
      curveCount++;
      return;
    }

    if (element.type === 'transition') {
      if (element.length <= 0.01) return;
      const isRight = element.direction === 'right';
      const sign = isRight ? -1 : 1;
      const beginCurvature = element.beginRadius
        ? sign / element.beginRadius
        : 0;
      const endCurvature = element.endRadius
        ? sign / element.endRadius
        : 0;
      const transitionData = getTransitionCurveData(
        beginCurvature,
        endCurvature,
        element.length,
      );
      const track: SerializableTrack = {
        position: [position.x, 0, position.z],
        rotationY: heading,
        length: element.length,
        radius: 0,
        gradients: { 0: 0 },
        idOfTrackOrSwitchConnectedFromStart: "",
        idOfTrackOrSwitchConnectedFromEnd: "",
        connectedFromStartIsTrack: true,
        connectedFromEndIsTrack: true,
        connectedFromStartIsToEnd: false,
        connectedFromEndIsToEnd: false,
        beginCant: cantForCurvature(beginCurvature),
        endCant: cantForCurvature(endCurvature),
        trackModels: options.trackModels,
      };
      addTrack(applyTransitionCurveToSerializableTrack(track, {
        ...transitionData,
        curveDirection: true,
      } as TransitionCurve) as SerializableTrack);
      const end = getTrackEnd(tracks[trackIds[trackIds.length - 1]]);
      position = end.position;
      heading = end.heading;
      curveCount++;
    }
  });

  const roundedTracks = Object.fromEntries(
    Object.entries(tracks).map(([trackId, track]) => [trackId, roundTrack(track)]),
  );
  return { tracks: roundedTracks, trackIds, curveCount };
}

export function createAlignmentFromLineString(
  coordinates: Position[],
  options: LineAlignmentOptions,
): LineAlignmentResult {
  const interval = options.resampleInterval ?? 2;
  const maxCurveRadius = options.maxCurveRadius ?? 2500;
  const minCurveRadius = options.minCurveRadius ?? 40;
  const minCurveLength = options.minCurveLength ?? 25;
  const maxCurveDeflection = options.maxCurveDeflection ?? 1.0;
  const closed = options.closed ?? false;

  const projected = projectPolyline(coordinates, options.originCoordinate);
  let points = resamplePolyline(projected, interval);
  if (points.length < 2) return { tracks: {}, trackIds: [], curveCount: 0 };

  let kinematics = computeKinematics(points, interval);
  let intervals = splitLongCurveIntervals(
    detectCurveIntervals(kinematics, {
      resampleInterval: interval,
      maxCurveRadius,
      minCurveLength,
    }),
    kinematics,
    maxCurveDeflection,
  );

  if (closed && 2 < points.length) {
    points = rotateClosedPolyline(points, kinematics, intervals);
    kinematics = computeKinematics(points, interval);
    intervals = splitLongCurveIntervals(
      detectCurveIntervals(kinematics, {
        resampleInterval: interval,
        maxCurveRadius,
        minCurveLength,
      }),
      kinematics,
      maxCurveDeflection,
    );
  }

  intervals = intervals.filter(interval => {
    const trackLength = kinematics.distances[interval.end] - kinematics.distances[interval.start];
    const deflection = Math.abs(kinematics.headings[interval.end] - kinematics.headings[interval.start]);
    return minCurveLength <= trackLength && 0.5 * PI / 180 < deflection;
  });

  const trimStart = 0;
  if (0 < trimStart && intervals.length) {
    const minimumDistance = kinematics.distances[0] + trimStart;
    const interval = intervals[0];
    if (kinematics.distances[interval.start] < minimumDistance) {
      let start = interval.start;
      while (start < interval.end && kinematics.distances[start] < minimumDistance)
        start++;
      interval.start = start;
    }
    if (interval.end <= interval.start) intervals.shift();
  }
  const trimEnd = 0;
  if (0 < trimEnd && intervals.length) {
    const last = intervals[intervals.length - 1];
    const endDistance = kinematics.distances[kinematics.distances.length - 1];
    const maximumDistance = endDistance - trimEnd;
    if (maximumDistance < kinematics.distances[last.end]) {
      let end = last.end;
      while (last.start < end && maximumDistance < kinematics.distances[end])
        end--;
      last.end = end;
    }
    if (last.end <= last.start) intervals.pop();
  }

  const edgeDirections: AlignmentEdgeDirections = {};
  if (options.forcedStartDirection) {
    const direction = normalize(options.forcedStartDirection);
    if (1e-6 < length(direction)) edgeDirections.start = direction;
  } else if (!closed && 0 < (options.minStartStraightLength ?? 0)) {
    const margin = options.minStartStraightLength!;
    let index = 0;
    while (index + 1 < points.length && kinematics.distances[index] < margin) index++;
    if (0 < index) {
      const direction = normalize(sub(points[index], points[0]));
      if (1e-6 < length(direction)) edgeDirections.start = direction;
    }
  }
  if (options.forcedEndDirection) {
    const direction = normalize(options.forcedEndDirection);
    if (1e-6 < length(direction)) edgeDirections.end = direction;
  } else if (!closed && 0 < (options.minEndStraightLength ?? 0)) {
    const margin = options.minEndStraightLength!;
    const endDistance = kinematics.distances[kinematics.distances.length - 1];
    let index = points.length - 1;
    while (0 < index && endDistance - kinematics.distances[index] < margin) index--;
    if (index < points.length - 1) {
      const direction = normalize(sub(points[points.length - 1], points[index]));
      if (1e-6 < length(direction)) edgeDirections.end = direction;
    }
  }
  intervals = removeUnusableIntervals(
    points,
    kinematics,
    intervals,
    closed,
    edgeDirections,
  );

  const minCurveArcLength = options.minCurveArcLength ?? 20;
  const startPoint = points[0];
  const endPoint = closed ? startPoint : points[points.length - 1];
  const planOptions = {
    designSpeedKmh: options.designSpeedKmh,
    gaugeMm: options.gaugeMm,
    minCurveRadius,
    closed,
    minStartStraightLength: options.minStartStraightLength,
    minEndStraightLength: options.minEndStraightLength,
    curveRadiusOverrides: options.curveRadiusOverrides,
  };

  let built = buildPlansForIntervals(
    points,
    kinematics,
    intervals,
    closed,
    minCurveArcLength,
    planOptions,
    edgeDirections,
  );

  let lines = built.lines;
  let finalPlans = built.plans;

  for (let attempt = 0; attempt < intervals.length + 4 && finalPlans.length; attempt++) {
    if (closed && lines.length) lines[lines.length - 1] = lines[0];

    applyTangentLimits(finalPlans, lines, startPoint, endPoint, closed, planOptions);

    const lineDistances = computeLineDistances(finalPlans, lines, startPoint, endPoint, closed);
    let removeIndex = -1;

    if (!closed && finalPlans.length) {
      const startProjection = projectPointOntoLine(startPoint, lines[0]);
      const firstOffset = dot(sub(finalPlans[0].ts, startProjection), lines[0].dir);
      if (firstOffset < -0.5) {
        removeIndex = 0;
      } else {
        const lastIndex = finalPlans.length - 1;
        const endProjection = projectPointOntoLine(endPoint, lines[lastIndex + 1]);
        const lastOffset = dot(
          sub(endProjection, finalPlans[lastIndex].st),
          lines[lastIndex + 1].dir,
        );
        if (lastOffset < -0.5) removeIndex = lastIndex;
      }
    }

    for (let index = 1; removeIndex === -1 && index < finalPlans.length; index++) {
      const available = lineDistances[index];
      const total = finalPlans[index - 1].tangentLength + finalPlans[index].tangentLength;

      if (available < 2 || total > available + 0.1) {
        const leftArc = Math.abs(finalPlans[index - 1].deflection) * finalPlans[index - 1].fittedRadius;
        const rightArc = Math.abs(finalPlans[index].deflection) * finalPlans[index].fittedRadius;
        removeIndex = leftArc <= rightArc ? index - 1 : index;
        break;
      }
    }

    if (removeIndex === -1) {
      removeIndex = finalPlans.findIndex(plan =>
        plan.transitionLength === 0
        && Math.abs(plan.deflection) * plan.radius < 1
      );
    }

    if (removeIndex === -1) break;

    intervals.splice(removeIndex, 1);
    if (!intervals.length) {
      finalPlans = [];
      lines = [];
      break;
    }

    built = buildPlansForIntervals(
      points,
      kinematics,
      intervals,
      closed,
      minCurveArcLength,
      planOptions,
      edgeDirections,
    );
    lines = built.lines;
    finalPlans = built.plans;
  }

  absorbSmallStraightGaps(
    finalPlans,
    lines,
    startPoint,
    endPoint,
    closed,
    planOptions,
  );

  const tracks: { [trackId: string]: SerializableTrack } = {};
  const trackIds: string[] = [];
  let previousId = "";

  const addTrack = (track: SerializableTrack) => {
    const trackId = `${options.idPrefix}-track-${trackIds.length}`;
    const storedTrack = roundTrack(track);
    if (previousId)
      connectTwoTracks(tracks[previousId], previousId, true, storedTrack, trackId, false);
    tracks[trackId] = storedTrack;
    trackIds.push(trackId);
    previousId = trackId;
    return storedTrack;
  };

  if (finalPlans.length === 0) {
    const direction = normalize(sub(endPoint, startPoint));
    const trackLength = distance(startPoint, endPoint);
    if (trackLength > 0.01)
      addTrack(createStraightTrack(startPoint, direction, trackLength, options.trackModels));
  } else {
    const startProjection = projectPointOntoLine(startPoint, lines[0]);
    const firstStraightLength = dot(sub(finalPlans[0].ts, startProjection), lines[0].dir);
    if (firstStraightLength > 0.01)
      addTrack(createStraightTrack(
        startProjection,
        lines[0].dir,
        firstStraightLength,
        options.trackModels,
      ));

    let lastTransitionEnd = {
      position: finalPlans[0].st,
      heading: directionToHeading(finalPlans[0].lineIn.dir),
    };

    finalPlans.forEach((plan, index) => {
      const cantMagnitude = calculateCantAngle(
        options.designSpeedKmh,
        plan.radius,
        options.gaugeMm,
      );
      const cant = plan.isRight ? cantMagnitude : -cantMagnitude;

      let curveStart = {
        position: plan.ts,
        heading: directionToHeading(plan.lineIn.dir),
      };

      if (0.01 < plan.transitionLength) {
        const transition1: SerializableTrack = {
          ...createTransitionToCurve(
            plan.ts,
            curveStart.heading,
            plan.transitionLength,
            plan.radius,
            plan.isRight,
            options.trackModels,
          ),
          beginCant: 0,
          endCant: cant,
        };
        addTrack(transition1);
        curveStart = getTrackEnd(tracks[trackIds[trackIds.length - 1]]);
      }

      const circularAngle = Math.abs(plan.deflection) - plan.transitionLength / plan.radius;
      const circularLength = plan.radius * circularAngle;
      if (1 <= circularLength) {
        const circularRadius = plan.isRight ? plan.radius : -plan.radius;
        const circular: SerializableTrack = {
          ...createCircularTrack(
            curveStart.position,
            curveStart.heading,
            circularLength,
            circularRadius,
            options.trackModels,
          ),
          beginCant: cant,
          endCant: cant,
        };
        addTrack(circular);
        curveStart = getTrackEnd(tracks[trackIds[trackIds.length - 1]]);
      }

      if (0.01 < plan.transitionLength) {
        const transition2: SerializableTrack = {
          ...createCurveToTransition(
            curveStart.position,
            curveStart.heading,
            plan.transitionLength,
            plan.radius,
            plan.isRight,
            options.trackModels,
          ),
          beginCant: cant,
          endCant: 0,
        };
        addTrack(transition2);
        curveStart = getTrackEnd(tracks[trackIds[trackIds.length - 1]]);
      }

      lastTransitionEnd = curveStart;

      if (index < finalPlans.length - 1) {
        const next = finalPlans[index + 1];
        const straightLength = dot(sub(next.ts, curveStart.position), lines[index + 1].dir);
        if (straightLength > 0.01) {
          const straight = createStraightTrack(
            curveStart.position,
            lines[index + 1].dir,
            straightLength,
            options.trackModels,
          );
          addTrack(straight);
        }
      }
    });

    const endProjection = closed
      ? projectPointOntoLine(startPoint, lines[lines.length - 1])
      : projectPointOntoLine(endPoint, lines[lines.length - 1]);
    const lastStraightLength = dot(
      sub(endProjection, lastTransitionEnd.position),
      lines[lines.length - 1].dir,
    );
    if (lastStraightLength > 0.01)
      addTrack(createStraightTrack(
        lastTransitionEnd.position,
        lines[lines.length - 1].dir,
        lastStraightLength,
        options.trackModels,
      ));
  }

  for (let index = 0; index < trackIds.length;) {
    const trackId = trackIds[index];
    const track = tracks[trackId];
    const hasTransitionCurves = Boolean(
      (track as SerializableTrack & { transitionCurves?: unknown[] }).transitionCurves?.length
    );
    if (1 <= track.length || track.radius !== 0 || hasTransitionCurves) {
      index++;
      continue;
    }

    const previousId = 0 < index ? trackIds[index - 1] : '';
    const nextId = index + 1 < trackIds.length ? trackIds[index + 1] : '';
    const previous = previousId ? tracks[previousId] : undefined;
    const next = nextId ? tracks[nextId] : undefined;
    const previousHasTransition = Boolean(
      (previous as SerializableTrack & { transitionCurves?: unknown[] } | undefined)
        ?.transitionCurves?.length
    );
    const nextHasTransition = Boolean(
      (next as SerializableTrack & { transitionCurves?: unknown[] } | undefined)
        ?.transitionCurves?.length
    );
    const previousIsSimple = previous && !previousHasTransition;
    const nextIsSimple = next && !nextHasTransition;

    if (next && (nextIsSimple || nextHasTransition)) {
      if (nextHasTransition)
        extendTransitionTrack(next as EditableTransitionTrack, 'start', track.length);
      else {
        next.position = [...track.position];
        next.length += track.length;
      }
      next.idOfTrackOrSwitchConnectedFromStart = track.idOfTrackOrSwitchConnectedFromStart;
      next.connectedFromStartIsTrack = track.connectedFromStartIsTrack;
      next.connectedFromStartIsToEnd = track.connectedFromStartIsToEnd;
      if (previous) {
        if (previous.idOfTrackOrSwitchConnectedFromStart === trackId)
          previous.idOfTrackOrSwitchConnectedFromStart = nextId;
        if (previous.idOfTrackOrSwitchConnectedFromEnd === trackId)
          previous.idOfTrackOrSwitchConnectedFromEnd = nextId;
      }
      delete tracks[trackId];
      trackIds.splice(index, 1);
      continue;
    }

    if (previous && (previousIsSimple || previousHasTransition)) {
      if (previousHasTransition)
        extendTransitionTrack(previous as EditableTransitionTrack, 'end', track.length);
      else
        previous.length += track.length;
      previous.idOfTrackOrSwitchConnectedFromEnd = track.idOfTrackOrSwitchConnectedFromEnd;
      previous.connectedFromEndIsTrack = track.connectedFromEndIsTrack;
      previous.connectedFromEndIsToEnd = track.connectedFromEndIsToEnd;
      if (next) {
        if (next.idOfTrackOrSwitchConnectedFromStart === trackId) {
          next.idOfTrackOrSwitchConnectedFromStart = previousId;
          next.connectedFromStartIsTrack = true;
          next.connectedFromStartIsToEnd = true;
        }
        if (next.idOfTrackOrSwitchConnectedFromEnd === trackId)
          next.idOfTrackOrSwitchConnectedFromEnd = previousId;
      }
      delete tracks[trackId];
      trackIds.splice(index, 1);
      index = Math.max(0, index - 1);
      continue;
    }

    index++;
  }

  if (closed && 1 < trackIds.length)
    connectTwoTracks(
      tracks[trackIds[trackIds.length - 1]],
      trackIds[trackIds.length - 1],
      true,
      tracks[trackIds[0]],
      trackIds[0],
      false,
    );

  const roundedTracks = Object.fromEntries(
    Object.entries(tracks).map(([trackId, track]) => [trackId, roundTrack(track)]),
  );

  return {
    tracks: roundedTracks,
    trackIds,
    curveCount: finalPlans.length,
  };
}
