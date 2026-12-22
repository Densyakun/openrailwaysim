// 蝓ｺ貅也ｷ壼ｽ｢縺九ｉ隍・ｷ壹・隍・・ｷ壹・繝ｬ繝ｼ繝ｳ霆碁％繧堤函謌舌☆繧・// 蛹ｺ髢薙ユ繝ｳ繝励Ξ繝ｼ繝医→謇句虚蛻ｶ邏・°繧画ｨｪ繧ｪ繝輔そ繝・ヨ繧呈ｱｺ繧√∫ｶ吶℃逶ｮ繧呈､懆ｨｼ縺吶ｋ
import * as THREE from "three";
import type { Position } from "geojson";
import { deserialize, trackTypeId } from "../lib/game";
import { getCoordinateFromRelativePosition, getRelativePosition } from "../lib/gis";
import { getPosition, type SerializableTrack, type Track } from "../lib/tracks";
import {
  createAlignmentFromLineString,
  type LineAlignmentOptions,
  type LineAlignmentResult,
} from "../lib/osmAlignment";

export type LaneDirection = "forward" | "reverse";

export type LaneOffsetSign = 1 | -1 | "auto";

export type TrackLaneDefinition = {
  id: string;
  /** 霆碁％ID縺ｮ謗･鬆ｭ霎槭ら怐逡･譎ゅ・蝓ｺ貅也ｷ壼ｽ｢縺ｮ謗･鬆ｭ霎・+ 繝ｬ繝ｼ繝ｳID */
  idPrefix?: string;
  /** 蝓ｺ貅也ｷ壼ｽ｢縺ｮ騾ｲ陦梧婿蜷代↓蟇ｾ縺励※縲’orward 縺ｪ繧峨◎縺ｮ縺ｾ縺ｾ縲〉everse 縺ｪ繧蛾・・↓逕滓・縺吶ｋ */
  direction?: LaneDirection;
  /** 繝・Φ繝励Ξ繝ｼ繝医↓繧ｪ繝輔そ繝・ヨ縺後↑縺・ｴ蜷医・譌｢螳壼､ */
  defaultOffset?: number;
  /** 豁｣縺ｮ繧ｪ繝輔そ繝・ヨ縺ｯ蝓ｺ貅也ｷ壼ｽ｢縺ｮ蟾ｦ蛛ｴ縲Ｂuto 縺ｮ蝣ｴ蜷医・ autoSignTargets 縺ｨ豈碑ｼ・＠縺ｦ豎ｺ繧√ｋ */
  offsetSign?: LaneOffsetSign;
  /** auto 縺ｮ縺ｨ縺阪√％縺ｮ繝ｪ繝ｬ繝ｼ繧ｷ繝ｧ繝ｳ縺ｮ蠎ｧ讓吶↓霑代＞蛛ｴ繧帝∈縺ｶ */
  alignToRelationIndex?: number;
};

export type TrackLayoutTemplate = {
  offsets: { [laneId: string]: number };
};

export type TrackLayoutSection = {
  from: number | string;
  to: number | string;
  template: string;
  /** 蛹ｺ髢馴幕蟋句・縺ｮ繧ｪ繝輔そ繝・ヨ螟牙喧髟ｷ */
  transitionIn?: number;
  /** 蛹ｺ髢鍋ｵゆｺ・・縺ｮ繧ｪ繝輔そ繝・ヨ螟牙喧髟ｷ */
  transitionOut?: number;
};

export type TrackLayoutDefinition = {
  /** 蝓ｺ貅悶↓縺吶ｋ alignments 縺ｮ繧､繝ｳ繝・ャ繧ｯ繧ｹ */
  reference?: number;
  lanes: TrackLaneDefinition[];
  defaultTemplate: string;
  templates: { [templateId: string]: TrackLayoutTemplate };
  sections?: TrackLayoutSection[];
  /** 蛹ｺ髢灘｢・阜縺ｮ譌｢螳壹・繧ｪ繝輔そ繝・ヨ螟牙喧髟ｷ */
  transitionLength?: number;
  /** 繝・Φ繝励Ξ繝ｼ繝医↓繧ゅΞ繝ｼ繝ｳ縺ｫ繧ゅが繝輔そ繝・ヨ縺後↑縺・ｴ蜷医・譌｢螳壼､ */
  defaultOffset?: number;
};

export type ResolvedTrackLayoutSection = {
  from: number;
  to: number;
  template: string;
  transitionIn: number;
  transitionOut: number;
};

export type ReferenceTrackSample = {
  distance: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  normal: THREE.Vector3;
};

export type LaneAlignmentResult = {
  lane: TrackLaneDefinition;
  coordinates: Position[];
  alignment: LineAlignmentResult;
  offsetSign: 1 | -1;
  offsetAt: (distance: number) => number;
};

export type TrackChainValidationIssue = {
  index: number;
  trackId: string;
  nextTrackId: string;
  positionError: number;
  tangentError: number;
  linked: boolean;
};

export type BuildLaneAlignmentsOptions = {
  referenceTrackIds: string[];
  referenceTracks: { [trackId: string]: SerializableTrack };
  layout: TrackLayoutDefinition;
  stationChainages?: { [stationId: string]: number };
  originCoordinate: Position;
  alignmentOptions: Omit<LineAlignmentOptions, "originCoordinate" | "closed">;
  closed?: boolean;
  sampleInterval?: number;
  /** lane.offsetSign 縺・auto 縺ｮ縺ｨ縺阪↓豈碑ｼ・☆繧句ｺｧ讓・*/
  autoSignTargets?: { [laneId: string]: Position[] };
};

type OffsetRegion = {
  from: number;
  to: number;
  offset: number;
  transitionIn: number;
  transitionOut: number;
};

type OffsetBoundary = {
  at: number;
  fromOffset: number;
  toOffset: number;
  length: number;
  wraps: boolean;
};

const defaultTransitionLength = 40;
const defaultSampleInterval = 2;
const tolerance = 1e-6;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function smoothstep(value: number) {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

function normalizeName(value: string) {
  return value.trim();
}

function getTemplateOffset(
  layout: TrackLayoutDefinition,
  templateId: string,
  laneId: string,
) {
  const templateValue = layout.templates[templateId]?.offsets[laneId];
  if (typeof templateValue === "number") return templateValue;

  const lane = layout.lanes.find(value => value.id === laneId);
  if (lane && typeof lane.defaultOffset === "number") return lane.defaultOffset;

  return layout.defaultOffset ?? 0;
}

/**
 * "tokyo+120" / "shinjuku-80" 縺ｮ繧医≧縺ｪ鬧・渕貅悶・繧ｭ繝ｭ遞九ｒ隗｣豎ｺ縺吶ｋ縲・ */
export function parseChainage(
  value: number | string,
  stationChainages: { [stationId: string]: number },
) {
  if (typeof value === "number") return value;

  const text = normalizeName(value);
  if (Object.prototype.hasOwnProperty.call(stationChainages, text))
    return stationChainages[text];

  const match = /^(.+?)([+-])(\d+(?:\.\d+)?)$/.exec(text);
  if (!match)
    throw new Error(`invalid chainage: ${value}`);

  const stationId = match[1];
  const base = stationChainages[stationId];
  if (typeof base !== "number")
    throw new Error(`unknown station in chainage: ${stationId}`);

  return base + (match[2] === "-" ? -1 : 1) * parseFloat(match[3]);
}

export function getTrackChainLength(
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
) {
  return trackIds.reduce((total, trackId) => total + (tracks[trackId]?.length ?? 0), 0);
}

export function getStationChainages(
  projections: ({ trackIndex: number; length: number } | undefined)[],
  stationIds: string[],
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
) {
  const cumulative: number[] = [];
  let total = 0;
  trackIds.forEach(trackId => {
    cumulative.push(total);
    total += tracks[trackId]?.length ?? 0;
  });

  const result: { [stationId: string]: number } = {};
  projections.forEach((projection, index) => {
    if (!projection) return;
    const stationId = stationIds[index];
    if (!stationId) return;
    result[stationId] = (cumulative[projection.trackIndex] ?? 0) + projection.length;
  });

  return result;
}

export function resolveTrackLayoutSections(
  layout: TrackLayoutDefinition,
  stationChainages: { [stationId: string]: number },
  totalLength: number,
): ResolvedTrackLayoutSection[] {
  const defaultTransition = layout.transitionLength ?? defaultTransitionLength;

  return (layout.sections ?? [])
    .map((section): ResolvedTrackLayoutSection => {
      const from = clamp(parseChainage(section.from, stationChainages), 0, totalLength);
      const to = clamp(parseChainage(section.to, stationChainages), 0, totalLength);

      return {
        from: Math.min(from, to),
        to: Math.max(from, to),
        template: section.template,
        transitionIn: Math.max(0, section.transitionIn ?? defaultTransition),
        transitionOut: Math.max(0, section.transitionOut ?? defaultTransition),
      };
    })
    .filter(section => tolerance < section.to - section.from)
    .sort((a, b) => a.from - b.from);
}

function buildOffsetRegions(
  layout: TrackLayoutDefinition,
  sections: ResolvedTrackLayoutSection[],
  laneId: string,
  totalLength: number,
) {
  const defaultOffset = getTemplateOffset(layout, layout.defaultTemplate, laneId);
  const regions: OffsetRegion[] = [];
  let cursor = 0;

  sections.forEach(section => {
    if (cursor < section.from)
      regions.push({
        from: cursor,
        to: section.from,
        offset: defaultOffset,
        transitionIn: 0,
        transitionOut: 0,
      });

    regions.push({
      from: section.from,
      to: section.to,
      offset: getTemplateOffset(layout, section.template, laneId),
      transitionIn: section.transitionIn,
      transitionOut: section.transitionOut,
    });

    cursor = Math.max(cursor, section.to);
  });

  if (cursor < totalLength)
    regions.push({
      from: cursor,
      to: totalLength,
      offset: defaultOffset,
      transitionIn: 0,
      transitionOut: 0,
    });

  if (!regions.length)
    regions.push({
      from: 0,
      to: totalLength,
      offset: defaultOffset,
      transitionIn: 0,
      transitionOut: 0,
    });

  const merged: OffsetRegion[] = [];
  regions.forEach(region => {
    const previous = merged[merged.length - 1];
    if (
      previous
      && Math.abs(previous.offset - region.offset) < tolerance
      && Math.abs(previous.to - region.from) < tolerance
    ) {
      previous.to = region.to;
      previous.transitionIn = Math.max(previous.transitionIn, region.transitionIn);
      previous.transitionOut = region.transitionOut;
    } else {
      merged.push({ ...region });
    }
  });

  return merged;
}

function buildOffsetBoundaries(regions: OffsetRegion[], totalLength: number, closed: boolean) {
  const boundaries: OffsetBoundary[] = [];

  for (let index = 1; index < regions.length; index++) {
    const previous = regions[index - 1];
    const next = regions[index];
    const length = Math.max(previous.transitionOut, next.transitionIn);

    if (tolerance < length && tolerance < Math.abs(previous.offset - next.offset))
      boundaries.push({
        at: next.from,
        fromOffset: previous.offset,
        toOffset: next.offset,
        length,
        wraps: false,
      });
  }

  if (closed && 1 < regions.length) {
    const first = regions[0];
    const last = regions[regions.length - 1];
    const length = Math.max(last.transitionOut, first.transitionIn);

    if (tolerance < length && tolerance < Math.abs(last.offset - first.offset))
      boundaries.push({
        at: totalLength,
        fromOffset: last.offset,
        toOffset: first.offset,
        length,
        wraps: true,
      });
  }

  return boundaries;
}

/**
 * 繧ｭ繝ｭ遞九°繧峨Ξ繝ｼ繝ｳ縺ｮ讓ｪ繧ｪ繝輔そ繝・ヨ繧定ｿ斐☆髢｢謨ｰ繧剃ｽ懊ｋ縲・ * 蛹ｺ髢灘｢・阜縺ｧ縺ｯ transitionIn / transitionOut 縺ｮ遽・峇縺ｧ貊代ｉ縺九↓陬憺俣縺吶ｋ縲・ */
export function createLaneOffsetSampler(options: {
  layout: TrackLayoutDefinition;
  sections: ResolvedTrackLayoutSection[];
  laneId: string;
  totalLength: number;
  closed: boolean;
}) {
  const { layout, sections, laneId, totalLength, closed } = options;
  const regions = buildOffsetRegions(layout, sections, laneId, totalLength);
  const boundaries = buildOffsetBoundaries(regions, totalLength, closed);

  const regionOffsetAt = (distance: number) => {
    for (const region of regions) {
      if (region.from - tolerance <= distance && distance <= region.to + tolerance)
        return region.offset;
    }
    return regions[regions.length - 1]?.offset ?? 0;
  };

  return (distance: number) => {
    if (totalLength <= tolerance) return regionOffsetAt(0);

    let targetDistance = distance;
    if (closed)
      targetDistance = ((targetDistance % totalLength) + totalLength) % totalLength;

    let bestValue: number | undefined;
    let bestDelta = Infinity;

    boundaries.forEach(boundary => {
      let delta = targetDistance - boundary.at;
      if (closed && boundary.wraps) {
        if (delta < -totalLength / 2) delta += totalLength;
        if (totalLength / 2 < delta) delta -= totalLength;
      }

      const half = boundary.length / 2;
      if (half < Math.abs(delta)) return;

      const t = smoothstep((delta + half) / boundary.length);
      const value = boundary.fromOffset + (boundary.toOffset - boundary.fromOffset) * t;

      if (Math.abs(delta) < bestDelta) {
        bestDelta = Math.abs(delta);
        bestValue = value;
      }
    });

    return bestValue ?? regionOffsetAt(targetDistance);
  };
}

/**
 * 蝓ｺ貅冶ｻ碁％繝√ぉ繝ｼ繝ｳ繧剃ｸ螳夐俣髫斐〒繧ｵ繝ｳ繝励Μ繝ｳ繧ｰ縺吶ｋ縲・ * position 縺ｯ originCoordinate 繧貞渕貅悶↓縺励◆繝ｭ繝ｼ繧ｫ繝ｫ蠎ｧ讓吶・ */
export function sampleReferenceTrackChain(
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
  interval = defaultSampleInterval,
) {
  const samples: ReferenceTrackSample[] = [];
  let accumulatedDistance = 0;

  trackIds.forEach((trackId, trackIndex) => {
    const rawTrack = tracks[trackId];
    if (!rawTrack || rawTrack.length <= 0) return;

    const track = deserialize(trackTypeId, rawTrack) as Track;
    if (!track || track.length <= 0) return;

    const steps = Math.max(1, Math.ceil(track.length / interval));

    for (let index = 0; index <= steps; index++) {
      if (0 < trackIndex && index === 0) continue;

      const length = Math.min(track.length, track.length * index / steps);
      const position = getPosition(track, length);
      const ahead = getPosition(track, Math.min(track.length, length + 0.5));
      const behind = getPosition(track, Math.max(0, length - 0.5));
      const tangent = ahead.sub(behind);

      if (tangent.lengthSq() < 1e-12)
        tangent.set(1, 0, 0).applyEuler(new THREE.Euler(0, track.rotationY));

      tangent.normalize();

      samples.push({
        distance: accumulatedDistance + length,
        position,
        tangent,
        normal: new THREE.Vector3(-tangent.z, 0, tangent.x).normalize(),
      });
    }

    accumulatedDistance += track.length;
  });

  return samples;
}

function chooseOffsetSign(options: {
  samples: ReferenceTrackSample[];
  offsetAt: (distance: number) => number;
  targetCoordinates?: Position[];
  originCoordinate: Position;
}) {
  const { samples, offsetAt, targetCoordinates, originCoordinate } = options;
  if (!targetCoordinates?.length || !samples.length) return 1 as const;

  const targetLocal = targetCoordinates.map(coordinate =>
    getRelativePosition(coordinate, originCoordinate)
  );
  const sampleStep = Math.max(1, Math.floor(samples.length / 32));
  const targetStep = Math.max(1, Math.floor(targetLocal.length / 64));

  let score = 0;

  for (let index = 0; index < samples.length; index += sampleStep) {
    const sample = samples[index];
    const offset = offsetAt(sample.distance);
    if (Math.abs(offset) < tolerance) continue;

    let nearest: THREE.Vector3 | undefined;
    let nearestDistance = Infinity;

    for (let targetIndex = 0; targetIndex < targetLocal.length; targetIndex += targetStep) {
      const target = targetLocal[targetIndex];
      const distance = sample.position.distanceToSquared(target);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = target;
      }
    }

    if (!nearest) continue;

    const delta = nearest.clone().sub(sample.position);
    score += delta.dot(sample.normal) * Math.sign(offset);
  }

  return (0 <= score ? 1 : -1) as 1 | -1;
}

export function buildLaneCoordinates(options: {
  samples: ReferenceTrackSample[];
  originCoordinate: Position;
  offsetAt: (distance: number) => number;
  offsetSign: 1 | -1;
  direction: LaneDirection;
  closed: boolean;
}) {
  const { samples, originCoordinate, offsetAt, offsetSign, direction, closed } = options;

  const localPositions = samples.map(sample => {
    const offset = offsetAt(sample.distance) * offsetSign;
    return sample.position.clone().add(sample.normal.clone().multiplyScalar(offset));
  });

  if (closed && 1 < localPositions.length) {
    const first = localPositions[0];
    const last = localPositions[localPositions.length - 1];
    const firstTangent = samples[0].tangent;
    const lastTangent = samples[samples.length - 1].tangent;
    const gap = last.distanceTo(first);
    const tangentDot = lastTangent.dot(firstTangent);

    if (0.001 < gap || tangentDot < 0.999) {
      const steps = Math.max(2, Math.ceil(gap / 2));
      const tangentLength = Math.max(gap, 1);
      const startTangent = lastTangent.clone().multiplyScalar(tangentLength);
      const endTangent = firstTangent.clone().multiplyScalar(tangentLength);

      for (let index = 1; index <= steps; index++) {
        const t = index / steps;
        const t2 = t * t;
        const t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1;
        const h10 = t3 - 2 * t2 + t;
        const h01 = -2 * t3 + 3 * t2;
        const h11 = t3 - t2;

        localPositions.push(
          last.clone().multiplyScalar(h00)
            .add(startTangent.clone().multiplyScalar(h10))
            .add(first.clone().multiplyScalar(h01))
            .add(endTangent.clone().multiplyScalar(h11)),
        );
      }
    } else {
      localPositions.push(first.clone());
    }
  }

  const coordinates = localPositions.map(position =>
    getCoordinateFromRelativePosition(position, originCoordinate)
  );

  if (direction === "reverse") coordinates.reverse();

  return coordinates;
}

/**
 * 蝓ｺ貅也ｷ壼ｽ｢縺九ｉ繝ｬ繝ｼ繝ｳ縺斐→縺ｮ霆碁％繧堤函謌舌☆繧九・ */
export function buildLaneAlignments(options: BuildLaneAlignmentsOptions) {
  const totalLength = getTrackChainLength(options.referenceTrackIds, options.referenceTracks);
  const sections = resolveTrackLayoutSections(
    options.layout,
    options.stationChainages ?? {},
    totalLength,
  );
  const samples = sampleReferenceTrackChain(
    options.referenceTrackIds,
    options.referenceTracks,
    options.sampleInterval ?? defaultSampleInterval,
  );

  if (samples.length < 2)
    throw new Error("reference track chain is too short");

  const results: LaneAlignmentResult[] = [];

  options.layout.lanes.forEach(lane => {
    const offsetAt = createLaneOffsetSampler({
      layout: options.layout,
      sections,
      laneId: lane.id,
      totalLength,
      closed: !!options.closed,
    });

    const offsetSign = lane.offsetSign === "auto"
      ? chooseOffsetSign({
        samples,
        offsetAt,
        targetCoordinates: options.autoSignTargets?.[lane.id],
        originCoordinate: options.originCoordinate,
      })
      : (lane.offsetSign ?? 1);

    const coordinates = buildLaneCoordinates({
      samples,
      originCoordinate: options.originCoordinate,
      offsetAt,
      offsetSign,
      direction: lane.direction ?? "forward",
      closed: !!options.closed,
    });

    const alignment = createAlignmentFromLineString(coordinates, {
      ...options.alignmentOptions,
      originCoordinate: options.originCoordinate,
      idPrefix: lane.idPrefix ?? `${options.alignmentOptions.idPrefix}-${lane.id}`,
      closed: !!options.closed,
    });

    if (!options.closed)
      snapTrackChainSeams(alignment.trackIds, alignment.tracks);

    results.push({
      lane,
      coordinates,
      alignment,
      offsetSign,
      offsetAt,
    });
  });

  return results;
}

function getTrackEndHeading(track: Track, length: number) {
  const transition = track as Track & {
    endPosition?: THREE.Vector3;
    endRotationY?: number;
    curveDirection?: boolean;
  };

  if (transition.endPosition !== undefined && typeof transition.endRotationY === "number")
    return track.rotationY + (transition.curveDirection ? 1 : -1) * transition.endRotationY;

  if (track.radius !== 0)
    return track.rotationY + length / -track.radius;

  return track.rotationY;
}

function headingToDirection(heading: number) {
  return new THREE.Vector3(Math.cos(heading), 0, -Math.sin(heading));
}

/**
 * 荳ｸ繧∬ｪ､蟾ｮ縺ｪ縺ｩ縺ｧ逕溘§縺溯ｻ碁％繝√ぉ繝ｼ繝ｳ縺ｮ邯吶℃逶ｮ繧偵∝燕縺ｮ霆碁％縺ｮ邨らせ縺ｫ谺｡縺ｮ霆碁％縺ｮ蟋狗せ繧・ * 蜷医ｏ縺帙ｋ縺薙→縺ｧ菫ｮ豁｣縺吶ｋ縲よ峇邱壹・邱ｩ蜥梧峇邱壹・蜑帑ｽ鍋ｧｻ蜍輔☆繧九□縺代↑縺ｮ縺ｧ蠖｢迥ｶ縺ｯ菫昴◆繧後ｋ縲・ * 髢牙粋繝ｫ繝ｼ繝励〒縺ｯ菴咲ｽｮ陬懈ｭ｣縺御ｸ蜻ｨ蛻・塘遨阪☆繧九◆繧√√％縺ｮ髢｢謨ｰ縺ｯ菴ｿ繧上↑縺・・ */
export function snapTrackChainSeams(
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
) {
  for (let index = 1; index < trackIds.length; index++) {
    const previousRaw = tracks[trackIds[index - 1]];
    const nextRaw = tracks[trackIds[index]];
    if (!previousRaw || !nextRaw) continue;

    const previous = deserialize(trackTypeId, previousRaw) as Track;
    if (!previous) continue;

    const endPosition = getPosition(previous, previous.length);
    const endHeading = getTrackEndHeading(previous, previous.length);

    nextRaw.position = [endPosition.x, endPosition.y, endPosition.z];
    nextRaw.rotationY = endHeading;
  }
}

/**
 * 霆碁％繝√ぉ繝ｼ繝ｳ縺ｮ邯吶℃逶ｮ繧呈､懆ｨｼ縺吶ｋ縲・ * 菴咲ｽｮ繝ｻ謗･邱壹′縺壹ｌ縺ｦ縺・ｋ蝣ｴ蜷医ｄ縲∬ｫ也炊謗･邯壹′險ｭ螳壹＆繧後※縺・↑縺・ｴ蜷医ｒ霑斐☆縲・ */
export function validateTrackChainSeams(
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
  options: {
    closed?: boolean;
    maxPositionError?: number;
    maxTangentError?: number;
  } = {},
) {
  const closed = options.closed ?? false;
  const maxPositionError = options.maxPositionError ?? 1e-3;
  const maxTangentError = options.maxTangentError ?? 1e-3;
  const issues: TrackChainValidationIssue[] = [];

  const validatePair = (trackId: string, nextTrackId: string, index: number) => {
    const rawTrack = tracks[trackId];
    const rawNextTrack = tracks[nextTrackId];
    if (!rawTrack || !rawNextTrack) return;

    const track = deserialize(trackTypeId, rawTrack) as Track;
    const nextTrack = deserialize(trackTypeId, rawNextTrack) as Track;
    if (!track || !nextTrack) return;

    const endPosition = getPosition(track, track.length);
    const startPosition = getPosition(nextTrack, 0);
    const endDirection = headingToDirection(getTrackEndHeading(track, track.length));
    const startDirection = headingToDirection(nextTrack.rotationY);
    const positionError = endPosition.distanceTo(startPosition);
    const tangentError = 1 - clamp(endDirection.dot(startDirection), -1, 1);
    const linked = track.idOfTrackOrSwitchConnectedFromEnd === nextTrackId;

    if (maxPositionError < positionError || maxTangentError < tangentError || !linked)
      issues.push({
        index,
        trackId,
        nextTrackId,
        positionError,
        tangentError,
        linked,
      });
  };

  for (let index = 0; index < trackIds.length - 1; index++)
    validatePair(trackIds[index], trackIds[index + 1], index);

  if (closed && 1 < trackIds.length)
    validatePair(trackIds[trackIds.length - 1], trackIds[0], trackIds.length - 1);

  return issues;
}
