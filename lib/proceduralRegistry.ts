export type ProceduralJobStatus = "idle" | "running" | "completed" | "failed";

export type GenerateSaveDataProcedureOptions = {
  line?: string;
  refreshOsm?: boolean;
  /** サーバー内部用: 出力するセーブデータ名 */
  saveName?: string;
};

export type OsmRelationGenerationTarget = {
  type: "osm-relation";
  /** 対象とする OSM relation のID（名前の曖昧さを避けるためIDで指定する） */
  relationIds: number[];
  /** [south, west, north, east] の緯度経度範囲 */
  bbox: [number, number, number, number];
};

export type ProceduralGenerationTarget = OsmRelationGenerationTarget;

export type ProceduralTrackGenerationSettings = {
  gaugeMm?: number;
  designSpeedKmh?: number;
  maxCurveRadius?: number;
  minCurveRadius?: number;
  minCurveLength?: number;
  minCurveArcLength?: number;
};

export type ProceduralTerrainGenerationSettings = {
  enabled?: boolean;
  sampleIntervalMeters?: number;
};

export type ProceduralBuildingSourceGenerationSettings = {
  enabled?: boolean;
};

export type ProceduralGenerationSettings = {
  tracks?: ProceduralTrackGenerationSettings;
  terrain?: ProceduralTerrainGenerationSettings;
  buildings?: ProceduralBuildingSourceGenerationSettings;
};

export type ProceduralGenerationConfig = {
  procedure: string;
  options?: GenerateSaveDataProcedureOptions;
  target?: ProceduralGenerationTarget;
  settings?: ProceduralGenerationSettings;
};

export const defaultProceduralGenerationConfig: ProceduralGenerationConfig = {
  procedure: "",
  options: {},
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function positiveNumber(value: unknown, min = 0) {
  return isFiniteNumber(value) && min <= value ? value : undefined;
}

function normalizeTarget(value: unknown): ProceduralGenerationTarget | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  if (source.type !== "osm-relation") return undefined;

  const relationIds = Array.isArray(source.relationIds)
    ? source.relationIds
      .filter((id): id is number => typeof id === "number" && Number.isInteger(id) && 0 < id)
      .filter((id, index, ids) => ids.indexOf(id) === index)
    : [];
  const bbox = Array.isArray(source.bbox) && source.bbox.length === 4
    && source.bbox.every(isFiniteNumber)
    ? source.bbox as [number, number, number, number]
    : undefined;
  if (!relationIds.length || !bbox) return undefined;
  if (bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) return undefined;

  return { type: "osm-relation", relationIds, bbox };
}

function normalizeSettings(value: unknown): ProceduralGenerationSettings | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const rawTracks = source.tracks && typeof source.tracks === "object" && !Array.isArray(source.tracks)
    ? source.tracks as Record<string, unknown>
    : {};
  const rawTerrain = source.terrain && typeof source.terrain === "object" && !Array.isArray(source.terrain)
    ? source.terrain as Record<string, unknown>
    : {};
  const rawBuildings = source.buildings && typeof source.buildings === "object" && !Array.isArray(source.buildings)
    ? source.buildings as Record<string, unknown>
    : {};

  const tracks: ProceduralTrackGenerationSettings = {
    gaugeMm: positiveNumber(rawTracks.gaugeMm, 1),
    designSpeedKmh: positiveNumber(rawTracks.designSpeedKmh, 1),
    maxCurveRadius: positiveNumber(rawTracks.maxCurveRadius, 0),
    minCurveRadius: positiveNumber(rawTracks.minCurveRadius, 0),
    minCurveLength: positiveNumber(rawTracks.minCurveLength, 0),
    minCurveArcLength: positiveNumber(rawTracks.minCurveArcLength, 0),
  };
  const terrain: ProceduralTerrainGenerationSettings = {
    enabled: typeof rawTerrain.enabled === "boolean" ? rawTerrain.enabled : undefined,
    sampleIntervalMeters: positiveNumber(rawTerrain.sampleIntervalMeters, 1),
  };
  const buildings: ProceduralBuildingSourceGenerationSettings = {
    enabled: typeof rawBuildings.enabled === "boolean" ? rawBuildings.enabled : undefined,
  };

  return { tracks, terrain, buildings };
}

export function normalizeProceduralGenerationConfig(value: unknown): ProceduralGenerationConfig {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { ...defaultProceduralGenerationConfig, options: {} };

  const source = value as Record<string, unknown>;
  const rawOptions = source.options && typeof source.options === "object" && !Array.isArray(source.options)
    ? source.options as Record<string, unknown>
    : {};

  return {
    procedure: typeof source.procedure === "string" ? source.procedure : "",
    options: {
      line: typeof rawOptions.line === "string" && rawOptions.line ? rawOptions.line : undefined,
      refreshOsm: rawOptions.refreshOsm === true ? true : undefined,
    },
    target: normalizeTarget(source.target),
    settings: normalizeSettings(source.settings),
  };
}

export type ProceduralJobState = {
  id: number;
  procedure: string;
  status: ProceduralJobStatus;
  message: string;
  logs: string[];
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  options?: GenerateSaveDataProcedureOptions;
};

export type ProceduralProcedureOption =
  | {
    id: string;
    type: "select";
    label: string;
    choices: { value: string; label: string }[];
    defaultValue: string;
  }
  | {
    id: string;
    type: "boolean";
    label: string;
    defaultValue: boolean;
  };

export type ProceduralProcedureDefinition = {
  id: string;
  title: string;
  description: string;
  options: ProceduralProcedureOption[];
};

export const generateSaveDataLineChoices = [
  { value: "", label: "すべての路線" },
  { value: "yamanote", label: "山手線" },
  { value: "keio", label: "京王線系統" },
  { value: "chikuhi", label: "筑肥線" },
  { value: "tsukuba-express", label: "つくばエクスプレス" },
  { value: "hiroshima-tram", label: "広島電鉄（軌道線）" },
];

export const proceduralProcedures: ProceduralProcedureDefinition[] = [
  {
    id: "generate-save-data",
    title: "セーブデータを生成",
    description: "セーブデータに設定されたOSM対象・範囲と生成設定でデータを生成します。",
    options: [
      {
        id: "refreshOsm",
        type: "boolean",
        label: "OSMキャッシュを無視して再取得",
        defaultValue: false,
      },
    ],
  },
];

export function getProceduralProcedure(id: string) {
  return proceduralProcedures.find(procedure => procedure.id === id);
}

export const initialProceduralJobState: ProceduralJobState = {
  id: 0,
  procedure: "",
  status: "idle",
  message: "",
  logs: [],
};
