import { describe, expect, it } from "vitest";
import {
  defaultBuildingGenerationSettings,
  normalizeBuildingGenerationSettings,
} from "@/lib/buildingGenerationSettings";
import {
  normalizeProceduralGenerationConfig,
  proceduralProcedures,
} from "@/lib/proceduralRegistry";

describe("building generation settings", () => {
  it("fills defaults for missing values", () => {
    expect(normalizeBuildingGenerationSettings(undefined)).toEqual(defaultBuildingGenerationSettings);
  });

  it("clamps and normalizes values", () => {
    expect(normalizeBuildingGenerationSettings({
      followTerrain: false,
      foundationDepth: 999,
      floorHeight: 1,
      seed: 12.6,
      variation: false,
    })).toEqual({
      followTerrain: false,
      foundationDepth: 20,
      floorHeight: 2,
      seed: 13,
      variation: false,
    });
  });
});

describe("procedural procedures", () => {
  it("includes generate-save-data", () => {
    expect(proceduralProcedures.some(procedure => procedure.id === "generate-save-data")).toBe(true);
  });

  it("normalizes OSM relation targets and generation settings", () => {
    const config = normalizeProceduralGenerationConfig({
      procedure: "generate-save-data",
      options: { line: "yamanote" },
      target: {
        type: "osm-relation",
        relationIds: [123, 123, 456, -1],
        bbox: [35.5, 139.6, 35.9, 139.9],
      },
      settings: {
        tracks: { gaugeMm: 1067, designSpeedKmh: 90, maxCurveRadius: 2500 },
        terrain: { enabled: true, sampleIntervalMeters: 150 },
        buildings: { enabled: false },
      },
    });

    expect(config.target).toEqual({
      type: "osm-relation",
      relationIds: [123, 456],
      bbox: [35.5, 139.6, 35.9, 139.9],
    });
    expect(config.settings?.tracks?.gaugeMm).toBe(1067);
    expect(config.settings?.terrain).toEqual({ enabled: true, sampleIntervalMeters: 150 });
    expect(config.settings?.buildings).toEqual({ enabled: false });
  });

  it("drops invalid targets", () => {
    const config = normalizeProceduralGenerationConfig({
      procedure: "generate-save-data",
      target: {
        type: "osm-relation",
        relationIds: [123],
        bbox: [36, 139, 35, 140],
      },
    });
    expect(config.target).toBeUndefined();
  });
});
