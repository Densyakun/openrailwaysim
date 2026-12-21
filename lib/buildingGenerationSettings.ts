export type BuildingGenerationSettings = {
  followTerrain: boolean;
  foundationDepth: number;
  floorHeight: number;
  seed: number;
  variation: boolean;
};

export const defaultBuildingGenerationSettings: BuildingGenerationSettings = {
  followTerrain: true,
  foundationDepth: 2,
  floorHeight: 3,
  seed: 1,
  variation: true,
};

function clampNumber(value: unknown, fallback: number, min: number, max: number, integer = false) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = integer ? Math.round(value) : value;
  return Math.min(max, Math.max(min, rounded));
}

/**
 * 建物の手続き生成設定を検証・補完する。
 */
export function normalizeBuildingGenerationSettings(value: unknown): BuildingGenerationSettings {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

  return {
    followTerrain: typeof source.followTerrain === "boolean"
      ? source.followTerrain
      : defaultBuildingGenerationSettings.followTerrain,
    foundationDepth: clampNumber(source.foundationDepth, defaultBuildingGenerationSettings.foundationDepth, 0, 20),
    floorHeight: clampNumber(source.floorHeight, defaultBuildingGenerationSettings.floorHeight, 2, 10),
    seed: clampNumber(source.seed, defaultBuildingGenerationSettings.seed, 0, 999_999_999, true),
    variation: typeof source.variation === "boolean"
      ? source.variation
      : defaultBuildingGenerationSettings.variation,
  };
}
