import { describe, expect, it } from "vitest";
import { deserialize, trackTypeId } from "@/lib/game";
import type { SerializableTrack } from "@/lib/tracks";
import { connectTwoTracks, getPosition } from "@/lib/tracks";
import { createAlignmentFromLineString } from "@/scripts/osmAlignment";
import {
  buildLaneAlignments,
  buildLaneCoordinates,
  createLaneOffsetSampler,
  parseChainage,
  resolveTrackLayoutSections,
  sampleReferenceTrackChain,
  validateTrackChainSeams,
  type TrackLayoutDefinition,
} from "@/scripts/trackLayout";

function createStraightTrack(
  length: number,
  position: [number, number, number] = [0, 0, 0],
  rotationY = 0,
): SerializableTrack {
  return {
    position,
    rotationY,
    length,
    radius: 0,
    idOfTrackOrSwitchConnectedFromStart: "",
    idOfTrackOrSwitchConnectedFromEnd: "",
    connectedFromStartIsTrack: true,
    connectedFromEndIsTrack: true,
    connectedFromStartIsToEnd: false,
    connectedFromEndIsToEnd: false,
    beginCant: 0,
    endCant: 0,
    trackModels: [],
    gradients: { 0: 0 },
  };
}

describe("parseChainage", () => {
  it("resolves station-relative chainages", () => {
    expect(parseChainage("tokyo+120", { tokyo: 1000 })).toBe(1120);
    expect(parseChainage("shin-okubo-80", { "shin-okubo": 500 })).toBe(420);
    expect(parseChainage(42, {})).toBe(42);
    expect(parseChainage("tokyo", { tokyo: 1000 })).toBe(1000);
  });
});

describe("createLaneOffsetSampler", () => {
  const layout: TrackLayoutDefinition = {
    lanes: [{ id: "lane", defaultOffset: 2 }],
    defaultTemplate: "base",
    templates: {
      base: { offsets: { lane: 2 } },
      wide: { offsets: { lane: 5 } },
    },
    sections: [
      { from: 100, to: 200, template: "wide", transitionIn: 20, transitionOut: 20 },
    ],
    transitionLength: 20,
  };

  it("keeps the offset constant inside sections", () => {
    const sections = resolveTrackLayoutSections(layout, {}, 300);
    const offsetAt = createLaneOffsetSampler({
      layout,
      sections,
      laneId: "lane",
      totalLength: 300,
      closed: false,
    });

    expect(offsetAt(50)).toBeCloseTo(2);
    expect(offsetAt(150)).toBeCloseTo(5);
    expect(offsetAt(250)).toBeCloseTo(2);
  });

  it("blends the offset smoothly at section boundaries", () => {
    const sections = resolveTrackLayoutSections(layout, {}, 300);
    const offsetAt = createLaneOffsetSampler({
      layout,
      sections,
      laneId: "lane",
      totalLength: 300,
      closed: false,
    });

    expect(offsetAt(90)).toBeCloseTo(2);
    expect(offsetAt(100)).toBeCloseTo(3.5);
    expect(offsetAt(110)).toBeCloseTo(5);
    expect(offsetAt(190)).toBeCloseTo(5);
    expect(offsetAt(200)).toBeCloseTo(3.5);
    expect(offsetAt(210)).toBeCloseTo(2);
  });
});

describe("buildLaneAlignments", () => {
  const referenceTrack = createStraightTrack(1000);
  const referenceTracks = { reference: referenceTrack };
  const originCoordinate: [number, number] = [0, 0];

  it("generates a parallel lane at the configured offset", () => {
    const layout: TrackLayoutDefinition = {
      lanes: [{ id: "lane", defaultOffset: 4.1 }],
      defaultTemplate: "double",
      templates: { double: { offsets: { lane: 4.1 } } },
    };

    const [result] = buildLaneAlignments({
      referenceTrackIds: ["reference"],
      referenceTracks,
      layout,
      originCoordinate,
      alignmentOptions: {
        designSpeedKmh: 90,
        gaugeMm: 1067,
        trackModels: [],
        idPrefix: "test",
      },
      closed: false,
      sampleInterval: 10,
    });

    expect(result.alignment.trackIds.length).toBeGreaterThan(0);

    const firstTrack = result.alignment.tracks[result.alignment.trackIds[0]];
    expect(firstTrack.position[2]).toBeCloseTo(4.1, 1);
  });

  it("chooses the offset sign from a target alignment", () => {
    const layout: TrackLayoutDefinition = {
      lanes: [{ id: "lane", defaultOffset: 4.1, offsetSign: "auto" }],
      defaultTemplate: "double",
      templates: { double: { offsets: { lane: 4.1 } } },
    };
    const samples = sampleReferenceTrackChain(["reference"], referenceTracks, 10);
    const offsetAt = () => 4.1;
    const positiveTarget = buildLaneCoordinates({
      samples,
      originCoordinate,
      offsetAt,
      offsetSign: 1,
      direction: "forward",
      closed: false,
    });
    const negativeTarget = buildLaneCoordinates({
      samples,
      originCoordinate,
      offsetAt,
      offsetSign: -1,
      direction: "forward",
      closed: false,
    });

    const [positive] = buildLaneAlignments({
      referenceTrackIds: ["reference"],
      referenceTracks,
      layout,
      originCoordinate,
      alignmentOptions: {
        designSpeedKmh: 90,
        gaugeMm: 1067,
        trackModels: [],
        idPrefix: "test",
      },
      closed: false,
      autoSignTargets: { lane: positiveTarget },
    });
    const [negative] = buildLaneAlignments({
      referenceTrackIds: ["reference"],
      referenceTracks,
      layout,
      originCoordinate,
      alignmentOptions: {
        designSpeedKmh: 90,
        gaugeMm: 1067,
        trackModels: [],
        idPrefix: "test",
      },
      closed: false,
      autoSignTargets: { lane: negativeTarget },
    });

    expect(positive.offsetSign).toBe(1);
    expect(negative.offsetSign).toBe(-1);
  });

  it("keeps a closed lane chain closed", () => {
    const coordinates: [number, number][] = [];
    const segments = 72;
    for (let index = 0; index <= segments; index++) {
      const angle = index / segments * Math.PI * 2;
      coordinates.push([Math.cos(angle) * 0.009, Math.sin(angle) * 0.009]);
    }

    const reference = createAlignmentFromLineString(coordinates, {
      originCoordinate,
      designSpeedKmh: 90,
      gaugeMm: 1067,
      trackModels: [],
      idPrefix: "reference",
      closed: true,
      minCurveRadius: 40,
      minCurveLength: 10,
    });

    const layout: TrackLayoutDefinition = {
      lanes: [{ id: "lane", defaultOffset: 4.1 }],
      defaultTemplate: "double",
      templates: { double: { offsets: { lane: 4.1 } } },
    };

    const [result] = buildLaneAlignments({
      referenceTrackIds: reference.trackIds,
      referenceTracks: reference.tracks,
      layout,
      originCoordinate,
      alignmentOptions: {
        designSpeedKmh: 90,
        gaugeMm: 1067,
        trackModels: [],
        idPrefix: "loop",
      },
      closed: true,
      sampleInterval: 10,
    });

    const firstTrack = deserialize(
      trackTypeId,
      result.alignment.tracks[result.alignment.trackIds[0]],
    );
    const lastTrack = deserialize(
      trackTypeId,
      result.alignment.tracks[result.alignment.trackIds[result.alignment.trackIds.length - 1]],
    );
    const start = getPosition(firstTrack, 0);
    const end = getPosition(lastTrack, lastTrack.length);

    expect(start.distanceTo(end)).toBeLessThan(0.05);

    const issues = validateTrackChainSeams(
      result.alignment.trackIds,
      result.alignment.tracks,
      { closed: true, maxPositionError: 0.05, maxTangentError: 0.01 },
    );
    expect(issues.every(issue => issue.positionError < 0.05)).toBe(true);
    expect(issues.every(issue => issue.linked)).toBe(true);
  });
});

describe("validateTrackChainSeams", () => {
  it("accepts a connected chain", () => {
    const first = createStraightTrack(100);
    const second = createStraightTrack(100, [100, 0, 0]);
    connectTwoTracks(first, "first", true, second, "second", false);

    const issues = validateTrackChainSeams(
      ["first", "second"],
      { first, second },
    );

    expect(issues).toHaveLength(0);
  });

  it("reports position and tangent errors", () => {
    const first = createStraightTrack(100);
    const second = createStraightTrack(100, [105, 0, 0], 0.2);
    connectTwoTracks(first, "first", true, second, "second", false);

    const issues = validateTrackChainSeams(
      ["first", "second"],
      { first, second },
    );

    expect(issues).toHaveLength(1);
    expect(issues[0].positionError).toBeGreaterThan(1);
    expect(issues[0].tangentError).toBeGreaterThan(0);
  });
});
