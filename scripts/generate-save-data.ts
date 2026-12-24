// 駅・路線・車両の初期セーブデータを生成する
// 使い方: npm run generate:saves
import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Feature, FeatureCollection, LineString, Point, Polygon, Position } from "geojson";
import * as THREE from "three";
import { deserialize, serialize, trackTypeId, trainFormatTypeId } from "../lib/game";
import { getPosition } from "../lib/tracks";
import { fetchHeightmap, getTerrainHeightAt, merc, terrainZoom } from "../lib/terrain";
import { externalizeSaveAssets, makeIncludesRelativeToSaveFile } from "../lib/saveAssets";
import type { SerializableTrack, Track, TrackModel } from "../lib/tracks";
import type { OsmElement, OsmResponse } from "../lib/osm";
import { defaultOverpassEndpointIds, fetchOsm } from "../lib/osm";
import { getRelativePosition } from "../lib/gis";
import { createStandardTrainFormat, createUISotetsu20000SeriesMasterControllerConfig } from "../lib/trainExamples";
import type { StandardCarFormat } from "../lib/trainExamples";
import type { SerializableTrainFormat } from "../lib/trains";
import { createAlignmentFromLineString } from "../lib/osmAlignment";
import {
  normalizeProceduralGenerationConfig,
  type ProceduralGenerationConfig,
} from "../lib/proceduralRegistry";
import {
  buildLaneAlignments,
  getStationChainages,
  validateTrackChainSeams,
  type TrackLayoutDefinition,
} from "./trackLayout";

type Station = {
  id: string;
  name: string;
  coordinate: Position;
  tags: Record<string, string>;
};

type LineDefinition = {
  id: string;
  name: string;
  stations: Station[];
  trainIds: TrainDefinition["id"][];
  gauge: number;
  designSpeedKmh: number;
  loop?: boolean;
  osm: {
    nameRegex: string;
    routeRegex: string;
    bbox: [south: number, west: number, north: number, east: number];
  };
  maxCurveRadius?: number;
  minCurveRadius?: number;
  minCurveLength?: number;
  minCurveArcLength?: number;
  layout?: TrackLayoutDefinition;
};

type TrainDefinition = {
  id: string;
  name: string;
  cars: number;
  carFormat: StandardCarFormat;
};

const savesDirectory = path.resolve(process.env.ORS_SAVES_DIR || "saves");
const sharedDirectory = path.join(savesDirectory, "shared");
const stationDirectory = path.join(sharedDirectory, "stations");
const trainDirectory = path.join(sharedDirectory, "trains");

const nowDate = new Date("2026-01-01T09:00:00+09:00").getTime();
const masterControllerId = "one-handle-standard";
const masterController = createUISotetsu20000SeriesMasterControllerConfig();

function writeJson(filePath: string, value: unknown, pretty = true) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, pretty ? 2 : undefined)}\n`, "utf8");
  console.log(`wrote ${path.relative(process.cwd(), filePath)}`);
}

function station(
  id: string,
  name: string,
  longitude: number,
  latitude: number,
  tags: Record<string, string> = {},
): Station {
  return {
    id,
    name,
    coordinate: [longitude, latitude],
    tags,
  };
}

const stations = {
  shinjuku: station("shinjuku", "新宿駅", 139.7006, 35.6896, { railway: "station" }),
  chofu: station("chofu", "調布駅", 139.5840, 35.6518, { railway: "station" }),
  hiroshimaEkimae: station("hiroshima-ekimae", "広島駅停留場", 132.4757, 34.3975, {
    railway: "tram_stop",
    public_transport: "platform",
  }),
};

const yamanoteStations: Station[] = [
  station("tokyo", "東京駅", 139.7671, 35.6812),
  station("kanda", "神田駅", 139.7709, 35.6918),
  station("akihabara", "秋葉原駅", 139.7731, 35.6984),
  station("ueno", "上野駅", 139.7773, 35.7138),
  station("nippori", "日暮里駅", 139.7709, 35.7277),
  station("tabata", "田端駅", 139.7609, 35.7382),
  station("komagome", "駒込駅", 139.7470, 35.7365),
  station("sugamo", "巣鴨駅", 139.7394, 35.7334),
  station("otsuka", "大塚駅", 139.7286, 35.7313),
  station("ikebukuro", "池袋駅", 139.7109, 35.7295),
  station("mejiro", "目白駅", 139.7065, 35.7213),
  station("takadanobaba", "高田馬場駅", 139.7038, 35.7126),
  station("shin-okubo", "新大久保駅", 139.7000, 35.7013),
  stations.shinjuku,
  station("yoyogi", "代々木駅", 139.7020, 35.6830),
  station("harajuku", "原宿駅", 139.7027, 35.6702),
  station("shibuya", "渋谷駅", 139.7016, 35.6580),
  station("ebisu", "恵比寿駅", 139.7101, 35.6467),
  station("meguro", "目黒駅", 139.7158, 35.6339),
  station("gotanda", "五反田駅", 139.7234, 35.6264),
  station("osaki", "大崎駅", 139.7286, 35.6197),
  station("shinagawa", "品川駅", 139.7387, 35.6285),
  station("tamachi", "田町駅", 139.7476, 35.6457),
  station("hamamatsucho", "浜松町駅", 139.7568, 35.6556),
  station("shimbashi", "新橋駅", 139.7586, 35.6663),
  station("yurakucho", "有楽町駅", 139.7634, 35.6751),
  station("tokyo", "東京駅", 139.7671, 35.6812),
];

const keioStations: Station[] = [
  stations.shinjuku,
  station("sasazuka", "笹塚駅", 139.6672, 35.6738),
  station("meidaimae", "明大前駅", 139.6505, 35.6686),
  stations.chofu,
  station("fuchu", "府中駅", 139.4808, 35.6722),
  station("bubaigawara", "分倍河原駅", 139.4685, 35.6688),
  station("seisekisakuragaoka", "聖蹟桜ヶ丘駅", 139.4471, 35.6507),
  station("takahatafudo", "高幡不動駅", 139.4129, 35.6614),
  station("kitano", "北野駅", 139.3985, 35.6444),
  station("keio-hachioji", "京王八王子駅", 139.3448, 35.6584),
];

const chikuhiStations: Station[] = [
  station("meinohama", "姪浜駅", 130.3220, 33.5830),
  station("kyudai-gakken-toshi", "九大学研都市駅", 130.2680, 33.5680),
  station("shusenji", "周船寺駅", 130.2500, 33.5660),
  station("chikuzen-maebaru", "筑前前原駅", 130.1980, 33.5570),
  station("misakigaoka", "美咲が丘駅", 130.1830, 33.5430),
  station("kaburi", "加布里駅", 130.1680, 33.5380),
  station("ikisan", "一貴山駅", 130.1530, 33.5320),
  station("chikuzen-fukae", "筑前深江駅", 130.1370, 33.5260),
  station("dairi", "大入駅", 130.1210, 33.5140),
  station("fukuyoshi", "福吉駅", 130.1050, 33.5010),
  station("shikaka", "鹿家駅", 130.0900, 33.4870),
  station("hamasaki", "浜崎駅", 130.0750, 33.4730),
  station("nijinomatsubara", "虹ノ松原駅", 130.0600, 33.4590),
  station("higashi-karatsu", "東唐津駅", 130.0450, 33.4490),
  station("watada", "和多田駅", 130.0350, 33.4420),
  station("karatsu", "唐津駅", 129.9680, 33.4460),
  station("nishi-karatsu", "西唐津駅", 129.9550, 33.4580),
];

const tsukubaExpressStations: Station[] = [
  station("akihabara", "秋葉原駅", 139.7731, 35.6984),
  station("shin-okachimachi", "新御徒町駅", 139.7800, 35.7070),
  station("asakusa", "浅草駅", 139.7920, 35.7140),
  station("minami-senju", "南千住駅", 139.7990, 35.7330),
  station("kita-senju", "北千住駅", 139.8050, 35.7490),
  station("aoi", "青井駅", 139.8080, 35.7620),
  station("rokucho", "六町駅", 139.8120, 35.7700),
  station("yashio", "八潮駅", 139.8320, 35.8200),
  station("misato-chuo", "三郷中央駅", 139.8700, 35.8400),
  station("minami-nagareyama", "南流山駅", 139.9000, 35.8500),
  station("nagareyama-centralpark", "流山セントラルパーク駅", 139.9200, 35.8600),
  station("nagareyama-otakanomori", "流山おおたかの森駅", 139.9400, 35.8700),
  station("kashiwanoha-campus", "柏の葉キャンパス駅", 139.9500, 35.8900),
  station("kashiwatanaka", "柏たなか駅", 139.9600, 35.9100),
  station("moriya", "守谷駅", 139.9800, 35.9500),
  station("miraidaira", "みらい平駅", 140.0000, 35.9900),
  station("midorino", "みどりの駅", 140.0200, 36.0200),
  station("banpakukinenkoen", "万博記念公園駅", 140.0400, 36.0500),
  station("kenkyugakuen", "研究学園駅", 140.0600, 36.0700),
  station("tsukuba", "つくば駅", 140.1110, 36.0830),
];

const hiroshimaTramStations: Station[] = [
  stations.hiroshimaEkimae,
  station("gingamachi", "銀山町停留場", 132.4680, 34.3930),
  station("ebisucho", "胡町停留場", 132.4650, 34.3920),
  station("hatchobori", "八丁堀停留場", 132.4630, 34.3930),
  station("tatemachi", "立町停留場", 132.4610, 34.3930),
  station("kamiyacho-higashi", "紙屋町東停留場", 132.4590, 34.3940),
  station("kamiyacho-nishi", "紙屋町西停留場", 132.4570, 34.3945),
  station("genbaku-dome-mae", "原爆ドーム前停留場", 132.4540, 34.3950),
  station("honkawacho", "本川町停留場", 132.4510, 34.3960),
  station("tokaichimachi", "十日市町停留場", 132.4480, 34.3970),
  station("dobashi", "土橋停留場", 132.4450, 34.3980),
  station("koamicho", "小網町停留場", 132.4420, 34.3990),
  station("tenmacho", "天満町停留場", 132.4390, 34.4000),
  station("kanonmachi", "観音町停留場", 132.4360, 34.4010),
  station("nishi-kanonmachi", "西観音町停留場", 132.4330, 34.4020),
  station("fukushimacho", "福島町停留場", 132.4300, 34.4030),
  station("hiroden-nishi-hiroshima", "広電西広島停留場", 132.4270, 34.4040),
];

const trainDefinitions: TrainDefinition[] = [
  {
    id: "E217",
    name: "E217系",
    cars: 11,
    carFormat: {
      carLength: 20,
      bogieDistance: 13.8,
      wheelbase: 2.1,
      axleDiameter: 0.86,
      axleHasMotor: true,
      carWeight: 30,
    },
  },
  {
    id: "M250",
    name: "M250系",
    cars: 16,
    carFormat: {
      carLength: 20,
      bogieDistance: 13.8,
      wheelbase: 2.1,
      axleDiameter: 0.86,
      axleHasMotor: true,
      carWeight: 25,
    },
  },
  {
    id: "EH800",
    name: "EH800形",
    cars: 1,
    carFormat: {
      carLength: 25,
      bogieDistance: 14,
      wheelbase: 3,
      axleDiameter: 1.0,
      axleHasMotor: true,
      carWeight: 100,
    },
  },
];

const lines: LineDefinition[] = [
  {
    id: "yamanote",
    name: "山手線",
    stations: yamanoteStations,
    trainIds: ["E217"],
    gauge: 1067,
    designSpeedKmh: 90,
    loop: true,
    osm: {
      nameRegex: "山手線",
      routeRegex: "train",
      bbox: [35.55, 139.60, 35.85, 139.90],
    },
    maxCurveRadius: 2500,
    minCurveRadius: 100,
    layout: {
      reference: 0,
      lanes: [
        { id: "outer", idPrefix: "yamanote-outer", direction: "forward", offsetSign: 1 },
        {
          id: "inner",
          idPrefix: "yamanote-inner",
          direction: "reverse",
          defaultOffset: 4.1,
          offsetSign: "auto",
          alignToRelationIndex: 1,
        },
      ],
      defaultTemplate: "double",
      templates: {
        double: {
          offsets: {
            outer: 0,
            inner: 4.1,
          },
        },
      },
      transitionLength: 40,
    },
  },
  {
    id: "keio",
    name: "京王線系統",
    stations: keioStations,
    trainIds: ["M250"],
    gauge: 1372,
    designSpeedKmh: 110,
    osm: {
      nameRegex: "京王線",
      routeRegex: "train",
      bbox: [35.60, 139.28, 35.75, 139.75],
    },
    maxCurveRadius: 3000,
    minCurveRadius: 100,
  },
  {
    id: "chikuhi",
    name: "筑肥線",
    stations: chikuhiStations,
    trainIds: ["EH800"],
    gauge: 1067,
    designSpeedKmh: 85,
    osm: {
      nameRegex: "筑肥線",
      routeRegex: "train",
      bbox: [33.35, 129.90, 33.65, 130.40],
    },
    maxCurveRadius: 2000,
    minCurveRadius: 80,
  },
  {
    id: "tsukuba-express",
    name: "つくばエクスプレス",
    stations: tsukubaExpressStations,
    trainIds: ["E217"],
    gauge: 1067,
    designSpeedKmh: 130,
    osm: {
      nameRegex: "つくばエクスプレス",
      routeRegex: "train",
      bbox: [35.65, 139.70, 36.15, 140.15],
    },
    maxCurveRadius: 5000,
    minCurveRadius: 200,
  },
  {
    id: "hiroshima-tram",
    name: "広島電鉄（軌道線）",
    stations: hiroshimaTramStations,
    trainIds: [],
    gauge: 1435,
    designSpeedKmh: 40,
    osm: {
      nameRegex: "広島電鉄",
      routeRegex: "tram|light_rail",
      bbox: [34.30, 132.35, 34.50, 132.55],
    },
    maxCurveRadius: 500,
    minCurveRadius: 25,
    minCurveLength: 15,
    minCurveArcLength: 10,
  },
];

function createTrackModel(gauge: number): TrackModel[] {
  return [{
    modelPath: `https://raw.githubusercontent.com/Densyakun/assets/main/railway/track/rail-50n-${gauge}.gltf`,
    start: 0,
    end: -1,
    isInclined: true,
    isTilting: true,
    span: 0,
    interval: 0,
    minDistance: 0,
    maxDistance: 0,
  }];
}

const osmCacheDirectory = path.resolve("scripts/.osm-cache");
const refreshOsm = process.argv.includes("--refresh-osm");
const generationConfigPath = process.argv
  .find(argument => argument.startsWith("--config="))
  ?.slice("--config=".length);
const outputSaveName = process.argv
  .find(argument => argument.startsWith("--save-name="))
  ?.slice("--save-name=".length);
const generationConfig: ProceduralGenerationConfig | undefined = generationConfigPath
  ? normalizeProceduralGenerationConfig(JSON.parse(readFileSync(generationConfigPath, "utf8")))
  : undefined;

function getTerrainGenerationSettings(lineId: string) {
  const settings = generationConfig?.settings?.terrain;
  return {
    enabled: settings?.enabled ?? lineId === "yamanote",
    sampleIntervalMeters: settings?.sampleIntervalMeters ?? 100,
  };
}

function getBuildingGenerationSettings(lineId: string) {
  const settings = generationConfig?.settings?.buildings;
  return {
    enabled: settings?.enabled ?? lineId === "yamanote",
  };
}

function applyTrackGenerationSettings(line: LineDefinition): LineDefinition {
  const tracks = generationConfig?.settings?.tracks;
  return {
    ...line,
    gauge: tracks?.gaugeMm ?? line.gauge,
    designSpeedKmh: tracks?.designSpeedKmh ?? line.designSpeedKmh,
    maxCurveRadius: tracks?.maxCurveRadius ?? line.maxCurveRadius,
    minCurveRadius: tracks?.minCurveRadius ?? line.minCurveRadius,
    minCurveLength: tracks?.minCurveLength ?? line.minCurveLength,
    minCurveArcLength: tracks?.minCurveArcLength ?? line.minCurveArcLength,
  };
}

function coordinateDistanceMeters(a: Position, b: Position) {
  const latitude = (a[1] + b[1]) * Math.PI / 360;
  const dx = (a[0] - b[0]) * 111320 * Math.cos(latitude);
  const dz = (a[1] - b[1]) * 110540;
  return Math.hypot(dx, dz);
}

function polylineLength(points: Position[]) {
  let total = 0;
  for (let index = 1; index < points.length; index++)
    total += coordinateDistanceMeters(points[index - 1], points[index]);
  return total;
}

function pickRelations(osm: OsmResponse, line: LineDefinition) {
  const nameRegex = new RegExp(line.osm.nameRegex);
  const routeRegex = new RegExp(line.osm.routeRegex);

  const relations = osm.elements.filter((element): element is OsmElement =>
    element.type === "relation"
    && element.tags !== undefined
    && nameRegex.test(element.tags.name ?? "")
    && routeRegex.test(element.tags.route ?? "")
  );

  return relations
    .map(relation => ({
      relation,
      points: (relation.members ?? []).reduce((total, member) =>
        total + (member.type === "way" && member.geometry ? member.geometry.length : 0), 0),
    }))
    .sort((a, b) => b.points - a.points)
    .map(value => value.relation);
}

function coordinateKey(coordinate: Position) {
  return `${coordinate[0].toFixed(7)},${coordinate[1].toFixed(7)}`;
}

function removePolylineLoops(coordinates: Position[]) {
  const result = [...coordinates];
  let changed = true;

  while (changed) {
    changed = false;
    const seen = new Map<string, number>();

    for (let index = 0; index < result.length; index++) {
      const key = coordinateKey(result[index]);
      const previousIndex = seen.get(key);

      if (previousIndex === undefined) {
        seen.set(key, index);
        continue;
      }

      // 環状路線の閉合点は残す
      if (index === result.length - 1 && previousIndex === 0) continue;

      result.splice(previousIndex + 1, index - previousIndex);
      changed = true;
      break;
    }
  }

  return result;
}

function removePolylineSpikes(coordinates: Position[]) {
  const result = [...coordinates];
  let changed = true;

  while (changed) {
    changed = false;

    for (let index = 1; index < result.length - 1; index++) {
      const previous = result[index - 1];
      const current = result[index];
      const next = result[index + 1];
      const incoming = [current[0] - previous[0], current[1] - previous[1]];
      const outgoing = [next[0] - current[0], next[1] - current[1]];
      const incomingLength = Math.hypot(incoming[0], incoming[1]);
      const outgoingLength = Math.hypot(outgoing[0], outgoing[1]);

      if (incomingLength < 1e-12 || outgoingLength < 1e-12) continue;

      const dot = (
        incoming[0] * outgoing[0] + incoming[1] * outgoing[1]
      ) / (incomingLength * outgoingLength);

      // 路線が同じ区間を折り返している場合は、折り返し点を除去する
      if (dot < -0.9) {
        result.splice(index, 1);
        changed = true;
        break;
      }
    }
  }

  return result;
}

function assembleRelationLineString(
  relation: OsmElement,
  options: { removeLoops?: boolean } = {},
): { coordinates: Position[]; closed: boolean } {
  const segments: Position[][] = [];
  let current: Position[] = [];

  const appendWay = (way: Position[]) => {
    if (!current.length) {
      current = way;
      return;
    }

    const last = current[current.length - 1];
    const startDistance = coordinateDistanceMeters(last, way[0]);
    const endDistance = coordinateDistanceMeters(last, way[way.length - 1]);

    if (Math.min(startDistance, endDistance) > 300) {
      segments.push(current);
      current = way;
      return;
    }

    if (startDistance <= endDistance) {
      current.push(...(startDistance < 0.5 ? way.slice(1) : way));
    } else {
      way.reverse();
      current.push(...(endDistance < 0.5 ? way.slice(1) : way));
    }
  };

  (relation.members ?? []).forEach(member => {
    if (member.type !== "way" || !member.geometry || member.geometry.length < 2) return;

    const way = member.geometry.map(geometry => [geometry.lon, geometry.lat] as Position);
    if (member.role === "backward") way.reverse();
    appendWay(way);
  });

  if (current.length) segments.push(current);

  const best = segments
    .filter(segment => 1 < segment.length)
    .sort((a, b) => polylineLength(b) - polylineLength(a))[0];

  if (!best)
    throw new Error(`OSM relation ${relation.id} の線形を取得できませんでした`);

  const rawCoordinates = best.filter((coordinate, index) =>
    index === 0
    || 0.01 < coordinateDistanceMeters(best[index - 1], coordinate)
  );
  const coordinates = options.removeLoops
    ? removePolylineSpikes(removePolylineLoops(rawCoordinates))
    : rawCoordinates;

  return {
    coordinates,
    closed: coordinateDistanceMeters(coordinates[0], coordinates[coordinates.length - 1]) < 30,
  };
}

async function loadOsmLine(line: LineDefinition) {
  const relationIds = generationConfig?.target?.relationIds ?? [];
  const configuredBbox = generationConfig?.target?.bbox;
  const hasCustomBbox = !!configuredBbox
    && configuredBbox.some((value, index) => value !== line.osm.bbox[index]);
  const cacheSuffix = relationIds.length
    ? `.relations.${relationIds.join("-")}`
    : hasCustomBbox
      ? `.bbox.${(configuredBbox ?? line.osm.bbox).join("_")}`
      : "";
  const cacheFile = path.join(osmCacheDirectory, `${line.id}${cacheSuffix}.json`);

  if (!refreshOsm && existsSync(cacheFile))
    return JSON.parse(readFileSync(cacheFile, "utf8")) as OsmResponse;

  const [south, west, north, east] = generationConfig?.target?.bbox ?? line.osm.bbox;
  const query = relationIds.length
    ? `[out:json][timeout:180];
relation(id:${relationIds.join(",")});
out geom;`
    : `[out:json][timeout:180];
relation["route"~"${line.osm.routeRegex}"]["name"~"${line.osm.nameRegex}"](${south},${west},${north},${east});
out geom;`;

  const result = await fetchOsm(query, defaultOverpassEndpointIds, message =>
    console.log(`[${line.id}] ${message}`)
  );

  mkdirSync(osmCacheDirectory, { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(result.osm), "utf8");
  return result.osm;
}

function getTargetRelations(osm: OsmResponse, line: LineDefinition) {
  const relationIds = generationConfig?.target?.relationIds ?? [];
  if (!relationIds.length)
    return pickRelations(osm, line);

  const byId = new Map(
    osm.elements
      .filter((element): element is OsmElement => element.type === "relation")
      .map(relation => [relation.id, relation]),
  );
  return relationIds
    .map(id => byId.get(id))
    .filter((relation): relation is OsmElement => relation !== undefined);
}

function createFeatureCollection(line: LineDefinition, coordinates: Position[], relation: OsmElement) {
  return {
    type: "FeatureCollection" as const,
    features: [{
      type: "Feature" as const,
      id: `line/${line.id}`,
      properties: {
        name: line.name,
        route: relation.tags?.route ?? "train",
        "@id": `relation/${relation.id}`,
        osmRelationId: String(relation.id),
      },
      geometry: {
        type: "LineString" as const,
        coordinates,
      },
    }],
  };
}

type StationProjection = {
  station: Station;
  trackId: string;
  trackIndex: number;
  length: number;
};

function projectStationToTracks(
  station: Station,
  originCoordinate: Position,
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
): StationProjection | undefined {
  const target = getRelativePosition(station.coordinate, originCoordinate);
  let best: { trackId: string; trackIndex: number; length: number; distanceSquared: number } | undefined;

  trackIds.forEach((trackId, trackIndex) => {
    const track = deserialize(trackTypeId, tracks[trackId]) as Track;
    if (!track || track.length <= 0) return;

    const step = Math.max(1, Math.min(5, track.length / 1000));
    const steps = Math.max(1, Math.ceil(track.length / step));

    for (let index = 0; index <= steps; index++) {
      const length = Math.min(track.length, index * step);
      const position = getPosition(track, length);
      const distanceSquared = (position.x - target.x) ** 2 + (position.z - target.z) ** 2;
      if (!best || distanceSquared < best.distanceSquared)
        best = { trackId, trackIndex, length, distanceSquared };
    }
  });

  if (!best || 2000 ** 2 < best.distanceSquared) return undefined;

  const track = deserialize(trackTypeId, tracks[best.trackId]) as Track;
  for (let offset = -2; offset <= 2; offset += 0.25) {
    const length = Math.max(0, Math.min(track.length, best.length + offset));
    const position = getPosition(track, length);
    const distanceSquared = (position.x - target.x) ** 2 + (position.z - target.z) ** 2;
    if (distanceSquared < best.distanceSquared)
      best = { ...best, length, distanceSquared };
  }

  return {
    station,
    trackId: best.trackId,
    trackIndex: best.trackIndex,
    length: best.length,
  };
}

function createPlatforms(
  line: LineDefinition,
  projections: StationProjection[],
  tracks: { [trackId: string]: SerializableTrack },
  platformPrefix = `platform-${line.id}`,
) {
  const platforms: Record<string, unknown> = {};

  projections.forEach(({ station, trackId, length }) => {
    const platformId = `${platformPrefix}-${station.id}`;
    if (platforms[platformId]) return;

    const track = deserialize(trackTypeId, tracks[trackId]) as Track;
    const halfLength = Math.min(80, Math.max(0, (track.length - 2) / 2));
    if (halfLength < 5) return;

    const startLength = Math.max(0, Math.min(track.length - halfLength * 2, length - halfLength));
    const endLength = Math.min(track.length, startLength + halfLength * 2);

    platforms[platformId] = {
      id: platformId,
      name: `${station.name} ホーム`,
      startLength,
      endLength,
      offset: 2.5,
      height: 1.1,
      isAbsoluteHeight: false,
      vehicleOverhang: 0,
      trackIds: [trackId],
      boundaryVertices: [],
      color: "#8a8a8a",
      booleanIslandIds: [],
    };
  });

  return platforms;
}

function createDiagram(
  line: LineDefinition,
  trackIds: string[],
  projections: (StationProjection | undefined)[],
) {
  const baseTime = 8 * 60 * 60 * 1000;

  const sections = line.stations.slice(0, -1).map((station, index) => {
    const from = projections[index];
    const to = projections[index + 1];
    const fromIndex = from ? trackIds.indexOf(from.trackId) : 0;
    const toIndex = to ? trackIds.indexOf(to.trackId) : fromIndex;

    let routeTrackIds: string[];

    if (toIndex < fromIndex)
      routeTrackIds = trackIds.slice(fromIndex);
    else
      routeTrackIds = trackIds.slice(fromIndex, toIndex + 1);

    if (!routeTrackIds.length)
      routeTrackIds = [trackIds[Math.max(0, Math.min(trackIds.length - 1, fromIndex))]];

    return {
      routes: [{
        trackIds: [...new Set(routeTrackIds.filter(Boolean))],
        stopOffset: 0,
        fromPlatformName: "",
        toPlatformName: "",
      }],
      fromDisplayName: station.name,
      toDisplayName: line.stations[index + 1].name,
      fromTimezone: "Asia/Tokyo",
      toTimezone: "Asia/Tokyo",
    };
  });

  return {
    sections,
    trainGroups: [`group-${line.id}`],
    diagramCurves: [{
      scheduledRouteIndexes: sections.map(() => 0),
      passTime: sections.map((_, index) => baseTime + index * 120_000),
      stopTime: sections.map((_, index) => baseTime + index * 120_000 + 60_000),
      isPasses: sections.map(() => false),
    }],
    country: "JP",
    state: "",
    region: "",
  };
}

function createSavedTrain(
  train: TrainDefinition,
  trainFormat: SerializableTrainFormat,
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
) {
  const trainLength = train.carFormat.carLength * train.cars;
  const trackId = trackIds.find(id => tracks[id] && trainLength + 40 < tracks[id].length) ?? trackIds[0];
  const trackLength = trackId ? tracks[trackId].length : 100;
  const pointLength = Math.min(Math.max(20, trackLength - 20), trainLength / 2 + 20);

  return {
    trainFormatId: train.id,
    cabStates: trainFormat.cabFormats.map(cabFormat => cabFormat
      ? { reverser: 0, masterControllerValue: masterController.maxValue }
      : null),
    speed: 0,
    currentDiagramId: "",
    currentDiagramCurveIndex: -1,
    currentDiagramSectionIndex: -1,
    currentRouteIndex: -1,
    isStopping: true,
    pointOnTrack: { trackId, length: pointLength },
    directionIsReversed: false,
  };
}

const surroundingRailwayDistanceMeters = 1000;
const surroundingRailwayCacheName = "yamanote-surrounding-railways-1km";

const buildingPoints: { id: string; coordinate: [lon: number, lat: number] }[] = [
  { id: "shinjuku", coordinate: [139.7006, 35.6896] },
  { id: "tokyo", coordinate: [139.7671, 35.6812] },
  { id: "shinagawa", coordinate: [139.7387, 35.6285] },
  { id: "osaki", coordinate: [139.7286, 35.6197] },
  { id: "ikebukuro", coordinate: [139.7109, 35.7295] },
  { id: "ueno", coordinate: [139.7773, 35.7138] },
];

const terrainCacheDirectory = path.resolve("scripts/.terrain-cache");

async function loadCachedOsm(name: string, query: string) {
  const cacheFile = path.join(osmCacheDirectory, `${name}.json`);

  if (!refreshOsm && existsSync(cacheFile))
    return JSON.parse(readFileSync(cacheFile, "utf8")) as OsmResponse;

  const result = await fetchOsm(query, defaultOverpassEndpointIds, message =>
    console.log(`[${name}] ${message}`)
  );

  mkdirSync(osmCacheDirectory, { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(result.osm), "utf8");
  return result.osm;
}

function osmElementToFeature(element: OsmElement, kind: "railway" | "building" | "station"): Feature | undefined {
  const properties = {
    ...(element.tags ?? {}),
    "@id": `${element.type}/${element.id}`,
  };

  if (kind === "station") {
    if (element.type !== "node" || typeof element.lat !== "number" || typeof element.lon !== "number")
      return undefined;

    return {
      type: "Feature",
      id: `${element.type}/${element.id}`,
      properties,
      geometry: {
        type: "Point",
        coordinates: [element.lon, element.lat],
      } as Point,
    };
  }

  if (element.type !== "way" || !element.geometry || element.geometry.length < 2)
    return undefined;

  const coordinates = element.geometry
    .filter(geometry => typeof geometry.lat === "number" && typeof geometry.lon === "number")
    .map(geometry => [geometry.lon, geometry.lat] as Position);

  if (coordinates.length < 2) return undefined;

  if (kind === "building") {
    const isClosed = 4 <= coordinates.length
      && coordinates[0][0] === coordinates[coordinates.length - 1][0]
      && coordinates[0][1] === coordinates[coordinates.length - 1][1];

    if (isClosed) {
      return {
        type: "Feature",
        id: `${element.type}/${element.id}`,
        properties,
        geometry: {
          type: "Polygon",
          coordinates: [coordinates],
        } as Polygon,
      };
    }
  }

  return {
    type: "Feature",
    id: `${element.type}/${element.id}`,
    properties,
    geometry: {
      type: "LineString",
      coordinates,
    } as LineString,
  };
}

function mergeOsmFeatures(osmResponses: OsmResponse[], kind: "railway" | "building" | "station") {
  const features = new Map<string, Feature>();

  osmResponses.forEach(osm => {
    osm.elements.forEach(element => {
      const feature = osmElementToFeature(element, kind);
      if (feature?.id === undefined) return;

      // OSMデータはそのまま取り込み、簡略化による線形の劣化を避ける
      features.set(String(feature.id), feature);
    });
  });

  return [...features.values()];
}

function createOsmFeatureCollection(features: Feature[]): FeatureCollection {
  return {
    type: "FeatureCollection",
    features,
  };
}

async function loadTerrainAlongCoordinates(coordinates: Position[], interval = 100) {
  const terrains: { [tileY: string]: { [tileX: string]: unknown } } = {};
  const tiles = new Map<string, { x: number; y: number }>();
  let accumulatedDistance = 0;

  for (let index = 0; index < coordinates.length; index++) {
    if (index === 0 || interval <= accumulatedDistance || index === coordinates.length - 1) {
      const [px, py] = merc.px(coordinates[index] as [number, number], terrainZoom) as [number, number];
      const x = Math.floor(px / 256);
      const y = Math.floor(py / 256);
      tiles.set(`${x}_${y}`, { x, y });
      accumulatedDistance = 0;
    }

    if (0 < index)
      accumulatedDistance += coordinateDistanceMeters(coordinates[index - 1], coordinates[index]);
  }

  for (const { x, y } of tiles.values()) {
    const cacheFile = path.join(terrainCacheDirectory, `${x}_${y}.json`);
    let heightmap: unknown;

    if (!refreshOsm && existsSync(cacheFile)) {
      heightmap = JSON.parse(readFileSync(cacheFile, "utf8"));
    } else {
      heightmap = await fetchHeightmap(x, y);
      if (heightmap) {
        mkdirSync(terrainCacheDirectory, { recursive: true });
        writeFileSync(cacheFile, JSON.stringify(heightmap), "utf8");
      }
    }

    if (!heightmap) continue;
    if (!terrains[y]) terrains[y] = {};
    terrains[y][x] = heightmap;
  }

  return terrains;
}

function sampleCoordinates(coordinates: Position[], interval: number) {
  if (coordinates.length < 2) return [...coordinates];

  const samples: Position[] = [coordinates[0]];
  let distanceSinceSample = 0;

  for (let index = 1; index < coordinates.length; index++) {
    const a = coordinates[index - 1];
    const b = coordinates[index];
    const distance = coordinateDistanceMeters(a, b);

    if (interval <= distanceSinceSample + distance) {
      samples.push(b);
      distanceSinceSample = 0;
    } else {
      distanceSinceSample += distance;
    }
  }

  samples.push(coordinates[coordinates.length - 1]);
  return samples;
}

function getFeatureCoordinates(feature: Feature): Position[] {
  switch (feature.geometry.type) {
    case "Point":
      return [feature.geometry.coordinates];
    case "MultiPoint":
    case "LineString":
      return feature.geometry.coordinates;
    case "MultiLineString":
    case "Polygon":
      return feature.geometry.coordinates.flat();
    case "MultiPolygon":
      return feature.geometry.coordinates.flat(2);
    default:
      return [];
  }
}

function isFeatureNear(feature: Feature, samples: Position[], maxDistance: number) {
  return getFeatureCoordinates(feature).some(coordinate =>
    samples.some(sample => coordinateDistanceMeters(coordinate, sample) <= maxDistance)
  );
}

async function loadBuildingsAlongLine(
  coordinates: Position[],
  cacheName = "yamanote-line-buildings-200m",
) {
  const samples = sampleCoordinates(coordinates, 1000);
  const clauses = samples
    .map(coordinate => `way["building"](around:800,${coordinate[1]},${coordinate[0]});`)
    .join("\n");
  const query = `[out:json][timeout:300];
(
${clauses}
);
out geom;`;

  return loadCachedOsm(cacheName, query);
}

function createSquarePolygon(longitude: number, latitude: number, halfSizeMeters: number): Polygon {
  const latitudeDelta = halfSizeMeters / 111320;
  const longitudeDelta = halfSizeMeters / (111320 * Math.cos(latitude * Math.PI / 180));

  const coordinates: Position[] = [
    [longitude - longitudeDelta, latitude - latitudeDelta],
    [longitude + longitudeDelta, latitude - latitudeDelta],
    [longitude + longitudeDelta, latitude + latitudeDelta],
    [longitude - longitudeDelta, latitude + latitudeDelta],
    [longitude - longitudeDelta, latitude - latitudeDelta],
  ];

  return {
    type: "Polygon",
    coordinates: [coordinates],
  };
}

function createSkytreeFeatures(): Feature[] {
  const longitude = 139.8107;
  const latitude = 35.7101;

  return [
    {
      type: "Feature",
      id: "tokyo-skytree-base",
      properties: {
        name: "東京スカイツリー 基部",
        building: "yes",
        "building:part": "yes",
        height: "350",
        "min_height": "0",
        "@id": "tokyo-skytree-base",
      },
      geometry: createSquarePolygon(longitude, latitude, 60),
    },
    {
      type: "Feature",
      id: "tokyo-skytree-shaft",
      properties: {
        name: "東京スカイツリー 塔身",
        building: "yes",
        "building:part": "yes",
        height: "634",
        "min_height": "350",
        "@id": "tokyo-skytree-shaft",
      },
      geometry: createSquarePolygon(longitude, latitude, 25),
    },
  ];
}

function expandCoordinateBbox(
  coordinates: Position[],
  marginMeters: number,
): [south: number, west: number, north: number, east: number] {
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;

  coordinates.forEach(coordinate => {
    south = Math.min(south, coordinate[1]);
    west = Math.min(west, coordinate[0]);
    north = Math.max(north, coordinate[1]);
    east = Math.max(east, coordinate[0]);
  });

  const latitudeMargin = marginMeters / 110540;
  const longitudeMargin = marginMeters / (111320 * Math.cos((south + north) * Math.PI / 360));
  return [south - latitudeMargin, west - longitudeMargin, north + latitudeMargin, east + longitudeMargin];
}

function createLineProximity(lines: Position[][]) {
  let totalLongitude = 0;
  let totalLatitude = 0;
  let count = 0;

  lines.forEach(line => {
    line.forEach(coordinate => {
      totalLongitude += coordinate[0];
      totalLatitude += coordinate[1];
      count++;
    });
  });

  const originLongitude = count ? totalLongitude / count : 0;
  const originLatitude = count ? totalLatitude / count : 0;
  const metersPerLongitude = 111320 * Math.cos(originLatitude * Math.PI / 180);
  const metersPerLatitude = 110540;
  const project = (coordinate: Position): [number, number] => [
    (coordinate[0] - originLongitude) * metersPerLongitude,
    (coordinate[1] - originLatitude) * metersPerLatitude,
  ];

  const segments: [number, number, number, number][] = [];
  lines.forEach(line => {
    for (let index = 1; index < line.length; index++) {
      const a = project(line[index - 1]);
      const b = project(line[index]);
      segments.push([a[0], a[1], b[0], b[1]]);
    }
  });

  const cellSize = 500;
  const grid = new Map<string, number[]>();

  segments.forEach(([ax, az, bx, bz], index) => {
    const minCellX = Math.floor(Math.min(ax, bx) / cellSize);
    const maxCellX = Math.floor(Math.max(ax, bx) / cellSize);
    const minCellZ = Math.floor(Math.min(az, bz) / cellSize);
    const maxCellZ = Math.floor(Math.max(az, bz) / cellSize);

    for (let x = minCellX; x <= maxCellX; x++) {
      for (let z = minCellZ; z <= maxCellZ; z++) {
        const key = `${x}:${z}`;
        const indices = grid.get(key);
        if (indices) indices.push(index);
        else grid.set(key, [index]);
      }
    }
  });

  const isNear = (coordinate: Position, maxDistance: number) => {
    if (!segments.length) return false;

    const [px, pz] = project(coordinate);
    const cellX = Math.floor(px / cellSize);
    const cellZ = Math.floor(pz / cellSize);
    const searchRadius = Math.ceil(maxDistance / cellSize) + 1;
    const maxDistanceSquared = maxDistance * maxDistance;

    for (let x = cellX - searchRadius; x <= cellX + searchRadius; x++) {
      for (let z = cellZ - searchRadius; z <= cellZ + searchRadius; z++) {
        const indices = grid.get(`${x}:${z}`);
        if (!indices) continue;

        for (const index of indices) {
          const [ax, az, bx, bz] = segments[index];
          const abx = bx - ax;
          const abz = bz - az;
          const apx = px - ax;
          const apz = pz - az;
          const lengthSquared = abx * abx + abz * abz;
          let t = lengthSquared > 0 ? (apx * abx + apz * abz) / lengthSquared : 0;
          t = Math.max(0, Math.min(1, t));
          const dx = apx - abx * t;
          const dz = apz - abz * t;
          if (dx * dx + dz * dz <= maxDistanceSquared) return true;
        }
      }
    }

    return false;
  };

  return { isNear };
}

function isFeatureNearLine(
  feature: Feature,
  proximity: ReturnType<typeof createLineProximity>,
  maxDistance: number,
) {
  return getFeatureCoordinates(feature).some(coordinate => proximity.isNear(coordinate, maxDistance));
}

function isFeatureCoveredByLine(
  feature: Feature,
  proximity: ReturnType<typeof createLineProximity>,
  tolerance: number,
) {
  const coordinates = getFeatureCoordinates(feature);
  if (!coordinates.length) return false;
  return coordinates.every(coordinate => proximity.isNear(coordinate, tolerance));
}

function getOsmWayId(feature: Feature) {
  const rawId = typeof feature.id === "string"
    ? feature.id
    : String(feature.properties?.["@id"] ?? "");
  const match = /^way\/(\d+)$/.exec(rawId);
  return match ? Number(match[1]) : undefined;
}

function findNearestStation(feature: Feature, stations: Station[]) {
  const coordinates = getFeatureCoordinates(feature);
  let bestStation: Station | undefined;
  let bestDistance = Infinity;

  coordinates.forEach(coordinate => {
    stations.forEach(station => {
      const distance = coordinateDistanceMeters(coordinate, station.coordinate);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestStation = station;
      }
    });
  });

  return bestStation;
}

async function createYamanoteSurroundings(
  yamanoteCoordinates: Position[],
  mainLineCoordinates: Position[][],
  stations: Station[],
  mainLineWayIds: Set<number>,
  options: {
    terrainEnabled: boolean;
    terrainInterval: number;
    buildingsEnabled: boolean;
  },
) {
  const railwayResponses: OsmResponse[] = [];
  const [south, west, north, east] = expandCoordinateBbox(
    yamanoteCoordinates,
    surroundingRailwayDistanceMeters,
  );
  const railwayQuery = `[out:json][timeout:300];
(
  way["railway"~"^(rail|light_rail|subway|tram|monorail)$"](${south},${west},${north},${east});
  way["railway"="platform"](${south},${west},${north},${east});
  node["railway"="station"](${south},${west},${north},${east});
);
out geom;`;

  try {
    railwayResponses.push(await loadCachedOsm(surroundingRailwayCacheName, railwayQuery));
  } catch (error) {
    console.warn(`[yamanote] 周辺の線路を取得できませんでした: ${error}`);
  }

  const buildingResponses: OsmResponse[] = [];

  if (options.buildingsEnabled) {
    for (const point of buildingPoints) {
      const [lon, lat] = point.coordinate;
      const query = `[out:json][timeout:180];
way["building"](around:250,${lat},${lon});
out geom;`;

      try {
        buildingResponses.push(await loadCachedOsm(`yamanote-${point.id}-buildings`, query));
      } catch (error) {
        console.warn(`[yamanote] ${point.id} 周辺の建物を取得できませんでした: ${error}`);
      }
    }

    try {
      buildingResponses.push(await loadBuildingsAlongLine(yamanoteCoordinates));
    } catch (error) {
      console.warn(`[yamanote] 沿線の建物を取得できませんでした: ${error}`);
    }
  }

  const yamanoteSamples = sampleCoordinates(yamanoteCoordinates, 100);
  const mainLineProximity = createLineProximity(mainLineCoordinates);
  const stationFeatures = mergeOsmFeatures(railwayResponses, "station")
    .filter(feature => isFeatureNearLine(
      feature,
      mainLineProximity,
      surroundingRailwayDistanceMeters,
    ));
  const railwayFeatures = mergeOsmFeatures(railwayResponses, "railway")
    .filter(feature => {
      if (!isFeatureNearLine(feature, mainLineProximity, surroundingRailwayDistanceMeters))
        return false;

      const wayId = getOsmWayId(feature);
      if (wayId !== undefined && mainLineWayIds.has(wayId)) return false;

      const properties = feature.properties ?? {};
      if (properties.railway === "platform") return true;

      const service = String(properties.service ?? "");
      if (/yard|siding|spur|crossover/.test(service)) return true;
      if (isFeatureCoveredByLine(feature, mainLineProximity, 1.5)) return false;

      return true;
    });

  const buildingFeatures = options.buildingsEnabled
    ? mergeOsmFeatures(buildingResponses, "building")
      .filter(feature => isFeatureNear(feature, yamanoteSamples, 200))
    : [];
  if (options.buildingsEnabled)
    buildingFeatures.push(...createSkytreeFeatures());

  const featureCollections: { [key: string]: { value: FeatureCollection } } = {};

  const railwayFeaturesByArea = new Map<string, Feature[]>();
  railwayFeatures.forEach(feature => {
    const areaId = findNearestStation(feature, stations)?.id ?? "other";
    const areaFeatures = railwayFeaturesByArea.get(areaId);
    if (areaFeatures) areaFeatures.push(feature);
    else railwayFeaturesByArea.set(areaId, [feature]);
  });

  for (const [areaId, areaFeatures] of railwayFeaturesByArea) {
    featureCollections[`yamanote-surrounding-railways-${areaId}`] = {
      value: createOsmFeatureCollection(areaFeatures),
    };
  }

  if (stationFeatures.length)
    featureCollections["yamanote-surrounding-stations"] = {
      value: createOsmFeatureCollection(stationFeatures),
    };

  if (buildingFeatures.length)
    featureCollections["yamanote-buildings"] = {
      value: createOsmFeatureCollection(buildingFeatures),
    };

  let terrains = {};
  if (options.terrainEnabled) {
    try {
      terrains = await loadTerrainAlongCoordinates(
        yamanoteCoordinates,
        options.terrainInterval,
      );
    } catch (error) {
      console.warn(`[yamanote] 地形を取得できませんでした: ${error}`);
    }
  }

  return { featureCollections, terrains };
}

type ConnectingLineDefinition = {
  id: string;
  name: string;
  nameRegex: string;
  bbox: [south: number, west: number, north: number, east: number];
  start: [lon: number, lat: number];
  end: [lon: number, lat: number];
  designSpeedKmh: number;
  gauge: number;
};

const connectingLines: ConnectingLineDefinition[] = [
  {
    id: "chuo-rapid",
    name: "中央線快速",
    nameRegex: "中央線快速|中央線",
    bbox: [35.63, 139.38, 35.73, 139.75],
    start: [139.7006, 35.6896],
    end: [139.4137, 35.6984],
    designSpeedKmh: 100,
    gauge: 1067,
  },
  {
    id: "chuo-sobu",
    name: "中央・総武線",
    nameRegex: "中央・総武線|中央総武線",
    bbox: [35.68, 139.64, 35.72, 139.72],
    start: [139.7006, 35.6896],
    end: [139.6657, 35.7057],
    designSpeedKmh: 90,
    gauge: 1067,
  },
  {
    id: "saikyo",
    name: "埼京線",
    nameRegex: "埼京線",
    bbox: [35.60, 139.68, 35.71, 139.74],
    start: [139.7006, 35.6896],
    end: [139.7286, 35.6197],
    designSpeedKmh: 100,
    gauge: 1067,
  },
  {
    id: "keihin-tohoku",
    name: "京浜東北線",
    nameRegex: "京浜東北線",
    bbox: [35.61, 139.72, 35.70, 139.79],
    start: [139.7671, 35.6812],
    end: [139.7387, 35.6285],
    designSpeedKmh: 90,
    gauge: 1067,
  },
  {
    id: "tokaido",
    name: "東海道線",
    nameRegex: "東海道線|東海道本線",
    bbox: [35.61, 139.72, 35.70, 139.79],
    start: [139.7671, 35.6812],
    end: [139.7387, 35.6285],
    designSpeedKmh: 110,
    gauge: 1067,
  },
  {
    id: "joban",
    name: "常磐線",
    nameRegex: "常磐線",
    bbox: [35.70, 139.75, 35.74, 139.80],
    start: [139.7773, 35.7138],
    end: [139.7709, 35.7277],
    designSpeedKmh: 90,
    gauge: 1067,
  },
  {
    id: "keisei",
    name: "京成本線",
    nameRegex: "京成本線",
    bbox: [35.70, 139.75, 35.74, 139.80],
    start: [139.7709, 35.7277],
    end: [139.7773, 35.7138],
    designSpeedKmh: 90,
    gauge: 1435,
  },
];

function findNearestCoordinateIndex(coordinates: Position[], target: [lon: number, lat: number]) {
  let bestIndex = -1;
  let bestDistance = Infinity;

  coordinates.forEach((coordinate, index) => {
    const distance = coordinateDistanceMeters(coordinate, target);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });

  return { index: bestIndex, distance: bestDistance };
}

function clipLineString(
  coordinates: Position[],
  start: [lon: number, lat: number],
  end: [lon: number, lat: number],
) {
  const startMatch = findNearestCoordinateIndex(coordinates, start);
  const endMatch = findNearestCoordinateIndex(coordinates, end);

  if (startMatch.index < 0 || endMatch.index < 0) return undefined;
  if (2000 < startMatch.distance || 2000 < endMatch.distance) return undefined;

  if (startMatch.index === endMatch.index) return undefined;

  return startMatch.index < endMatch.index
    ? coordinates.slice(startMatch.index, endMatch.index + 1)
    : coordinates.slice(endMatch.index, startMatch.index + 1).reverse();
}

async function createConnectingLineTracks(originCoordinate: Position) {
  const tracks: { [trackId: string]: SerializableTrack } = {};
  const trackIds: string[] = [];

  for (const definition of connectingLines) {
    const [south, west, north, east] = definition.bbox;
    const query = `[out:json][timeout:180];
relation["route"="train"]["name"~"${definition.nameRegex}"](${south},${west},${north},${east});
out geom;`;

    try {
      const osm = await loadCachedOsm(`connecting-${definition.id}`, query);
      const relations = pickRelations(osm, {
        osm: {
          nameRegex: definition.nameRegex,
          routeRegex: "train",
          bbox: definition.bbox,
        },
      } as LineDefinition);

      const relation = relations[0];
      if (!relation) {
        console.warn(`[yamanote] 接続路線 ${definition.name} のリレーションが見つかりません`);
        continue;
      }

      const { coordinates } = assembleRelationLineString(relation);
      const clipped = clipLineString(coordinates, definition.start, definition.end);
      if (!clipped || clipped.length < 2) {
        console.warn(`[yamanote] 接続路線 ${definition.name} の区間を切り出せませんでした`);
        continue;
      }

      const alignment = createAlignmentFromLineString(clipped, {
        originCoordinate,
        designSpeedKmh: definition.designSpeedKmh,
        gaugeMm: definition.gauge,
        trackModels: createTrackModel(definition.gauge),
        idPrefix: `connecting-${definition.id}`,
        closed: false,
      });

      Object.assign(tracks, alignment.tracks);
      trackIds.push(...alignment.trackIds);
      console.log(`[yamanote] 接続路線 ${definition.name}: ${alignment.trackIds.length} 本`);
    } catch (error) {
      console.warn(`[yamanote] 接続路線 ${definition.name} を追加できませんでした: ${error}`);
    }
  }

  return { tracks, trackIds };
}

function applyVerticalProfileToChain(
  trackIds: string[],
  tracks: { [trackId: string]: SerializableTrack },
  originCoordinate: Position,
  terrains: { [tileY: string]: { [tileX: string]: unknown } },
  constructionZones: Record<string, unknown>,
  options: {
    closed?: boolean;
    constructionPrefix?: string;
    maxConstructionZones?: number;
  } = {},
) {
  if (!trackIds.length) return;

  const heights: number[] = [];
  let previousHeight = 0;

  trackIds.forEach((trackId, index) => {
    const rawTrack = tracks[trackId];
    if (!rawTrack) return;

    const track = deserialize(trackTypeId, rawTrack) as Track;
    const start = track.position;
    const end = getPosition(track, track.length);
    const startHeight = getTerrainHeightAt(
      new THREE.Vector3(start.x, 0, start.z),
      originCoordinate,
      terrains as never,
    );
    const endHeight = getTerrainHeightAt(
      new THREE.Vector3(end.x, 0, end.z),
      originCoordinate,
      terrains as never,
    );

    if (index === 0)
      heights.push(startHeight ?? 0);

    const height = endHeight ?? heights[heights.length - 1] ?? previousHeight;
    heights.push(height);
    previousHeight = height;
  });

  if (heights.length !== trackIds.length + 1) return;

  const smoothedHeights = [...heights];
  for (let index = 1; index < heights.length - 1; index++)
    smoothedHeights[index] = (heights[index - 1] + heights[index] * 2 + heights[index + 1]) / 4;

  if (options.closed) {
    const closure = smoothedHeights[0] - smoothedHeights[smoothedHeights.length - 1];
    for (let index = 0; index < smoothedHeights.length; index++)
      smoothedHeights[index] += closure * index / (smoothedHeights.length - 1);
  }

  const lengths = trackIds.map(trackId => tracks[trackId]?.length ?? 0);
  const grades = trackIds.map((_, index) =>
    lengths[index] > 0
      ? (smoothedHeights[index + 1] - smoothedHeights[index]) / lengths[index] * 1000
      : 0
  );

  const boundaryGrades: number[] = [];
  for (let index = 0; index <= trackIds.length; index++) {
    if (index === 0)
      boundaryGrades.push(grades[0]);
    else if (index === trackIds.length)
      boundaryGrades.push(grades[grades.length - 1]);
    else
      boundaryGrades.push((grades[index - 1] + grades[index]) / 2);
  }

  const totalLength = lengths.reduce((total, length) => total + length, 0);
  let gain = 0;
  for (let index = 0; index < trackIds.length; index++)
    gain += (boundaryGrades[index] + boundaryGrades[index + 1]) / 2 * lengths[index] / 1000;

  const desiredGain = smoothedHeights[smoothedHeights.length - 1] - smoothedHeights[0];
  const gradeCorrection = totalLength > 0
    ? (desiredGain - gain) / totalLength * 1000
    : 0;

  for (let index = 0; index < boundaryGrades.length; index++)
    boundaryGrades[index] += gradeCorrection;

  let runningHeight = smoothedHeights[0];

  trackIds.forEach((trackId, index) => {
    const rawTrack = tracks[trackId];
    if (!rawTrack) return;

    rawTrack.position = [rawTrack.position[0], runningHeight, rawTrack.position[2]];
    rawTrack.gradients = {
      0: boundaryGrades[index],
      [rawTrack.length]: boundaryGrades[index + 1],
    };

    const zoneId = `construction-${options.constructionPrefix ?? "profile"}-${index}-${trackId}`;
    constructionZones[zoneId] = {
      id: zoneId,
      name: `造成 ${options.constructionPrefix ?? ""} ${index + 1}`,
      trackId,
      offsetLeft: 3.5,
      offsetRight: 3.5,
      startLength: 0,
      endLength: rawTrack.length,
      ground: {
        height: 0,
        isAbsolute: false,
      },
      slope: {
        gradient: 1.5,
        topWidth: 0,
      },
      crossSection: {
        divisions: Math.max(2, Math.ceil(rawTrack.length / 50)),
        height: 3,
      },
    };

    runningHeight += (boundaryGrades[index] + boundaryGrades[index + 1]) / 2 * rawTrack.length / 1000;
  });
}

function includePath(filePath: string) {
  return `./${path.relative(savesDirectory, filePath).split(path.sep).join("/")}`;
}

async function main() {
  const masterControllerPath = path.join(sharedDirectory, "master-controller.json");
  writeJson(masterControllerPath, {
    oneHandleMasterControllerUIConfigs: {
      [masterControllerId]: masterController,
    },
  });

  const stationPaths: Record<string, string> = {};
  Object.values(stations).forEach(value => {
    const filePath = path.join(stationDirectory, `${value.id}.json`);
    writeJson(filePath, {
      featureCollections: {
        [`station-${value.id}`]: {
          value: {
            type: "FeatureCollection",
            features: [{
              type: "Feature",
              id: `node/station-${value.id}`,
              properties: {
                name: value.name,
                ...value.tags,
                "@id": `node/station-${value.id}`,
              },
              geometry: {
                type: "Point",
                coordinates: value.coordinate,
              },
            }],
          },
        },
      },
    });
    stationPaths[value.id] = filePath;
  });

  const trainFormatPaths: Record<string, string> = {};
  trainDefinitions.forEach(train => {
    const trainFormat = serialize(
      trainFormatTypeId,
      createStandardTrainFormat(
        [train.carFormat],
        new Array(train.cars).fill(0),
        masterControllerId,
      ),
    ) as SerializableTrainFormat;

    const filePath = path.join(trainDirectory, `${train.id}.json`);
    writeJson(filePath, {
      trainFormats: {
        [train.id]: trainFormat,
      },
    });
    trainFormatPaths[train.id] = filePath;
  });

  const lineFilter = process.argv.find(argument => argument.startsWith("--line="))?.split("=")[1];
  const linesToGenerate = lineFilter
    ? lines.filter(line => line.id === lineFilter)
    : lines;

  if (!linesToGenerate.length)
    throw new Error(`line not found: ${lineFilter}`);

  for (const lineDefinition of linesToGenerate) {
    const line = applyTrackGenerationSettings(lineDefinition);
    console.log(`[${line.id}] OSM チE�Eタを読み込んでぁE��ぁE..`);

    const osm = await loadOsmLine(line);
    const relations = getTargetRelations(osm, line);
    if (!relations.length)
      throw new Error(`[${line.id}] OSM の路線リレーションが見つかりません`);

    const isYamanote = line.id === "yamanote";
    const relationPairs: { relation: OsmElement; idPrefix: string; label: string }[] = [];
    const targetRelationIds = generationConfig?.target?.relationIds ?? [];

    if (isYamanote && targetRelationIds.length) {
      if (relations[0])
        relationPairs.push({ relation: relations[0], idPrefix: "yamanote-outer", label: "\u5916\u56de\u308a" });
      if (relations[1])
        relationPairs.push({ relation: relations[1], idPrefix: "yamanote-inner", label: "\u5185\u56de\u308a" });
    } else if (isYamanote) {
      const outer = relations.find(relation =>
        /外回り|Outer/i.test(`${relation.tags?.["name:ja"] ?? ""} ${relation.tags?.["name:en"] ?? ""}`)
      ) ?? relations[0];
      const inner = relations.find(relation =>
        relation !== outer
        && /内回り|Inner/i.test(`${relation.tags?.["name:ja"] ?? ""} ${relation.tags?.["name:en"] ?? ""}`)
      ) ?? relations.find(relation => relation !== outer);

      if (outer)
        relationPairs.push({ relation: outer, idPrefix: "yamanote-outer", label: "外回り" });
      if (inner)
        relationPairs.push({ relation: inner, idPrefix: "yamanote-inner", label: "内回り" });
    } else {
      relationPairs.push({ relation: relations[0], idPrefix: line.id, label: "" });
    }

    const assembledLines = relationPairs.map(pair => ({
      ...pair,
      ...assembleRelationLineString(pair.relation, { removeLoops: line.loop ?? false }),
    }));

    const originCoordinate = assembledLines[0].coordinates[0];

    console.log(`[${line.id}] 線形を作成しています... (${(polylineLength(assembledLines[0].coordinates) / 1000).toFixed(2)} km)`);

    const alignmentOptions = {
      originCoordinate,
      designSpeedKmh: line.designSpeedKmh,
      gaugeMm: line.gauge,
      trackModels: createTrackModel(line.gauge),
      maxCurveRadius: line.maxCurveRadius,
      minCurveRadius: line.minCurveRadius,
      minCurveLength: line.minCurveLength,
      minCurveArcLength: line.minCurveArcLength,
    };

    const alignments = assembledLines.map(assembledLine => ({
      ...assembledLine,
      alignment: createAlignmentFromLineString(assembledLine.coordinates, {
        ...alignmentOptions,
        idPrefix: assembledLine.idPrefix,
        closed: line.loop ?? assembledLine.closed,
      }),
    }));

    let generatedAlignments = alignments;

    if (line.layout) {
      const layoutReferenceIndex = line.layout.reference ?? 0;
      const referenceAlignment = alignments[layoutReferenceIndex];

      if (!referenceAlignment)
        throw new Error(`[${line.id}] layout reference not found: ${layoutReferenceIndex}`);

      const referenceIssues = validateTrackChainSeams(
        referenceAlignment.alignment.trackIds,
        referenceAlignment.alignment.tracks,
        { closed: line.loop ?? referenceAlignment.closed, maxPositionError: 0.05, maxTangentError: 0.01 },
      );
      if (referenceIssues.length)
        console.warn(
          `[${line.id}] 基準線形 ${referenceAlignment.idPrefix} の継ぎ目 ${referenceIssues.length} 件に誤差があります`
        );
      referenceIssues.slice(0, 5).forEach(issue => {
        console.warn(
          `[${line.id}] 基準 ${issue.index}: `
          + `位置 ${issue.positionError.toFixed(4)}m, `
          + `接線 ${issue.tangentError.toFixed(6)}, `
          + `接続 ${issue.linked}`
        );
      });

      const referenceStationProjections = line.stations.map(station =>
        projectStationToTracks(
          station,
          originCoordinate,
          referenceAlignment.alignment.trackIds,
          referenceAlignment.alignment.tracks,
        )
      );
      const stationChainages = getStationChainages(
        referenceStationProjections,
        line.stations.map(station => station.id),
        referenceAlignment.alignment.trackIds,
        referenceAlignment.alignment.tracks,
      );

      const autoSignTargets: { [laneId: string]: Position[] } = {};
      line.layout.lanes.forEach(lane => {
        if (typeof lane.alignToRelationIndex !== "number") return;
        const target = assembledLines[lane.alignToRelationIndex];
        if (target) autoSignTargets[lane.id] = target.coordinates;
      });

      const laneAlignments = buildLaneAlignments({
        referenceTrackIds: referenceAlignment.alignment.trackIds,
        referenceTracks: referenceAlignment.alignment.tracks,
        layout: line.layout,
        stationChainages,
        originCoordinate,
        alignmentOptions: {
          ...alignmentOptions,
          idPrefix: referenceAlignment.idPrefix,
        },
        closed: line.loop ?? referenceAlignment.closed,
        autoSignTargets,
      });

      generatedAlignments = laneAlignments.map(lane => ({
        relation: referenceAlignment.relation,
        idPrefix: lane.lane.id,
        label: lane.lane.id === "inner" ? "内回り" : lane.lane.id,
        coordinates: lane.coordinates,
        closed: line.loop ?? referenceAlignment.closed,
        alignment: lane.alignment,
      }));

      generatedAlignments.forEach(assembledLine => {
        const issues = validateTrackChainSeams(
          assembledLine.alignment.trackIds,
          assembledLine.alignment.tracks,
          {
            closed: line.loop ?? referenceAlignment.closed,
            maxPositionError: 0.15,
            maxTangentError: 0.01,
          },
        );
        if (issues.length) {
          console.warn(
            `[${line.id}] ${assembledLine.idPrefix} の継ぎ目 ${issues.length} 件に誤差があります`
          );
          issues.slice(0, 5).forEach(issue => {
            console.warn(
              `[${line.id}] ${assembledLine.idPrefix} ${issue.index}: `
              + `位置 ${issue.positionError.toFixed(4)}m, `
              + `接線 ${issue.tangentError.toFixed(6)}, `
              + `接続 ${issue.linked}`
            );
          });
        }
      });
    }

    const tracks = Object.assign({}, ...generatedAlignments.map(assembledLine => assembledLine.alignment.tracks));
    const trackIds = generatedAlignments[0].alignment.trackIds;

    if (!trackIds.length)
      throw new Error(`[${line.id}] 軌道を作成できませんでした`);

    const stationProjections = line.stations.map(station =>
      projectStationToTracks(station, originCoordinate, trackIds, tracks)
    );

    const platforms: Record<string, unknown> = {};
    generatedAlignments.forEach((assembledLine, index) => {
      const projections = line.stations.map(station =>
        projectStationToTracks(
          station,
          originCoordinate,
          assembledLine.alignment.trackIds,
          assembledLine.alignment.tracks,
        )
      );

      Object.assign(platforms, createPlatforms(
        line,
        projections.filter((projection): projection is StationProjection => projection !== undefined),
        assembledLine.alignment.tracks,
        index === 0 ? `platform-${line.id}` : `platform-${line.id}-${assembledLine.idPrefix}`,
      ));
    });

    const lineFeatureCollections: { [key: string]: { value: FeatureCollection } } = {};
    generatedAlignments.forEach((assembledLine, index) => {
      const id = index === 0 ? `line-${line.id}` : `line-${line.id}-${assembledLine.idPrefix}`;
      const name = index === 0 ? line.name : `${line.name}（${assembledLine.label}）`;
      lineFeatureCollections[id] = {
        value: createFeatureCollection(
          { ...line, id, name },
          assembledLine.coordinates,
          assembledLine.relation,
        ),
      };
    });

    if (line.id === "yamanote") {
      const connecting = await createConnectingLineTracks(originCoordinate);
      Object.assign(tracks, connecting.tracks);
    }

    const trainFormats: { [id: string]: SerializableTrainFormat } = {};
    line.trainIds.forEach(trainId => {
      const train = trainDefinitions.find(value => value.id === trainId)!;
      trainFormats[trainId] = serialize(
        trainFormatTypeId,
        createStandardTrainFormat(
          [train.carFormat],
          new Array(train.cars).fill(0),
          masterControllerId,
        ),
      ) as SerializableTrainFormat;
    });

    const trains: Record<string, unknown> = {};
    line.trainIds.forEach(trainId => {
      const train = trainDefinitions.find(value => value.id === trainId)!;
      trains[`${trainId}-${line.id}`] = createSavedTrain(
        train,
        trainFormats[trainId],
        trackIds,
        tracks,
      );
    });

    const includes = [
      ...(line.stations.some(value => value.id === "shinjuku") ? [stationPaths.shinjuku] : []),
      ...(line.stations.some(value => value.id === "chofu") ? [stationPaths.chofu] : []),
      ...(line.stations.some(value => value.id === "hiroshima-ekimae") ? [stationPaths["hiroshima-ekimae"]] : []),
      masterControllerPath,
      ...line.trainIds.map(trainId => trainFormatPaths[trainId]),
    ].map(includePath);

    const terrainSettings = getTerrainGenerationSettings(line.id);
    const buildingSettings = getBuildingGenerationSettings(line.id);
    const saveData = {
      includes,
      originCoordinate,
      terrains: {},
      featureCollections: lineFeatureCollections,
      tracks,
      switches: {},
      trainFormats: {},
      trains,
      trainGroups: {
        [`group-${line.id}`]: Object.keys(trains),
      },
      oneHandleMasterControllerUIConfigs: {},
      nowDate,
      diagrams: {
        [`diagram-${line.id}`]: createDiagram(line, trackIds, stationProjections),
      },
      constructionZones: {},
      tunnels: {},
      platforms,
      worldModels: {},
      proceduralGeneration: {
        procedure: "generate-save-data",
        options: {
          line: line.id,
        },
        target: {
          type: "osm-relation",
          relationIds: relationPairs.map(pair => pair.relation.id),
          bbox: generationConfig?.target?.bbox ?? line.osm.bbox,
        },
        settings: {
          tracks: {
            gaugeMm: line.gauge,
            designSpeedKmh: line.designSpeedKmh,
            maxCurveRadius: line.maxCurveRadius,
            minCurveRadius: line.minCurveRadius,
            minCurveLength: line.minCurveLength,
            minCurveArcLength: line.minCurveArcLength,
          },
          terrain: terrainSettings,
          buildings: buildingSettings,
        },
      },
    };

    if (line.id === "yamanote") {
      try {
        const mainLineWayIds = new Set<number>();
        relationPairs.forEach(pair => {
          (pair.relation.members ?? []).forEach(member => {
            if (member.type === "way") mainLineWayIds.add(member.ref);
          });
        });
        const surroundings = await createYamanoteSurroundings(
          generatedAlignments[0].coordinates,
          generatedAlignments.map(assembledLine => assembledLine.coordinates),
          line.stations,
          mainLineWayIds,
          {
            terrainEnabled: terrainSettings.enabled,
            terrainInterval: terrainSettings.sampleIntervalMeters,
            buildingsEnabled: buildingSettings.enabled,
          },
        );
        Object.assign(saveData.featureCollections, surroundings.featureCollections);
        Object.assign(saveData.terrains, surroundings.terrains);

        const railwayCollections = Object.entries(surroundings.featureCollections)
          .filter(([id]) => id.startsWith("yamanote-surrounding-railways-"));
        const railwayCount = railwayCollections
          .reduce((total, [, collection]) => total + collection.value.features.length, 0);
        const buildingCount = surroundings.featureCollections["yamanote-buildings"]?.value.features.length ?? 0;
        const terrainTileCount = Object.values(
          surroundings.terrains as { [tileY: string]: { [tileX: string]: unknown } },
        ).reduce((total, tiles) => total + Object.keys(tiles).length, 0);
        console.log(`[yamanote] 周辺線路 ${railwayCount} 件 (${railwayCollections.length} エリア)、建物 ${buildingCount} 件、地形 ${terrainTileCount} タイル`);
      } catch (error) {
        console.warn(`[yamanote] 周辺データを追加できませんでした: ${error}`);
      }
    } else {
      if (terrainSettings.enabled) {
        try {
          saveData.terrains = await loadTerrainAlongCoordinates(
            assembledLines[0].coordinates,
            terrainSettings.sampleIntervalMeters,
          );
        } catch (error) {
          console.warn(`[${line.id}] 地形を取得できませんでした: ${error}`);
        }
      }
      if (buildingSettings.enabled) {
        try {
          const buildingOsm = await loadBuildingsAlongLine(
            assembledLines[0].coordinates,
            `${line.id}-line-buildings-200m`,
          );
          const lineSamples = sampleCoordinates(assembledLines[0].coordinates, 100);
          const buildingFeatures = mergeOsmFeatures([buildingOsm], "building")
            .filter(feature => isFeatureNear(feature, lineSamples, 200));
          if (buildingFeatures.length) {
            saveData.featureCollections[`${line.id}-buildings`] = {
              value: createOsmFeatureCollection(buildingFeatures),
            };
          }
        } catch (error) {
          console.warn(`[${line.id}] 沿線�E建物を取得できませんでした: ${error}`);
        }
      }
    }

    // すべての路線・すべての軌道に造成を設定する
    const profileTerrains = saveData.terrains as { [tileY: string]: { [tileX: string]: unknown } };
    const profiledTrackIds = new Set<string>();
    generatedAlignments.forEach(assembledLine => {
      applyVerticalProfileToChain(
        assembledLine.alignment.trackIds,
        tracks,
        originCoordinate,
        profileTerrains,
        saveData.constructionZones,
        {
          closed: line.loop ?? assembledLine.closed,
          constructionPrefix: `${line.id}-${assembledLine.idPrefix}`,
        },
      );
      assembledLine.alignment.trackIds.forEach(trackId => profiledTrackIds.add(trackId));
    });
    for (const trackId of Object.keys(tracks)) {
      if (profiledTrackIds.has(trackId)) continue;
      applyVerticalProfileToChain(
        [trackId],
        tracks,
        originCoordinate,
        profileTerrains,
        saveData.constructionZones,
        {
          constructionPrefix: `${line.id}-extra-${trackId}`,
        },
      );
    }

    const savePath = path.join(savesDirectory, `${outputSaveName || line.id}.json`);
    const assetWrites = externalizeSaveAssets(saveData, savePath);
    assetWrites.forEach(asset => writeJson(asset.filePath, asset.data, false));
    makeIncludesRelativeToSaveFile(saveData, savePath);
    writeJson(savePath, saveData, false);
    const curveCount = generatedAlignments.reduce((total, assembledLine) => total + assembledLine.alignment.curveCount, 0);
    console.log(`[${line.id}] 曲線 ${curveCount} 区間、軌道 ${Object.keys(tracks).length} 本`);
  }

  writeJson(path.join(savesDirectory, "shared-example.json"), {
    includes: [
      includePath(stationPaths.shinjuku),
      includePath(stationPaths.chofu),
      includePath(stationPaths["hiroshima-ekimae"]),
      includePath(masterControllerPath),
      ...Object.values(trainFormatPaths).map(includePath),
    ],
    originCoordinate: stations.shinjuku.coordinate,
    nowDate,
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
