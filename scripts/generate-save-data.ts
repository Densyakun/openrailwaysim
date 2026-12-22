// 鬧・・霍ｯ邱壹・霆贋ｸ｡縺ｮ蛻晄悄繧ｻ繝ｼ繝悶ョ繝ｼ繧ｿ繧堤函謌舌☆繧・
// 菴ｿ縺・婿: npm run generate:saves
import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Feature, FeatureCollection, LineString, Point, Polygon, Position } from "geojson";
import * as THREE from "three";
import { deserialize, serialize, trackTypeId, trainFormatTypeId } from "../lib/game";
import { getPosition } from "../lib/tracks";
import { fetchHeightmap, getTerrainHeightAt, merc, terrainZoom } from "../lib/terrain";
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
  shinjuku: station("shinjuku", "譁ｰ螳ｿ鬧・, 139.7006, 35.6896, { railway: "station" }),
  chofu: station("chofu", "隱ｿ蟶・ｧ・, 139.5840, 35.6518, { railway: "station" }),
  hiroshimaEkimae: station("hiroshima-ekimae", "蠎・ｳｶ鬧・●逡吝ｴ", 132.4757, 34.3975, {
    railway: "tram_stop",
    public_transport: "platform",
  }),
};

const yamanoteStations: Station[] = [
  station("tokyo", "譚ｱ莠ｬ鬧・, 139.7671, 35.6812),
  station("kanda", "逾樒伐鬧・, 139.7709, 35.6918),
  station("akihabara", "遘玖痩蜴滄ｧ・, 139.7731, 35.6984),
  station("ueno", "荳企㍽鬧・, 139.7773, 35.7138),
  station("nippori", "譌･證ｮ驥碁ｧ・, 139.7709, 35.7277),
  station("tabata", "逕ｰ遶ｯ鬧・, 139.7609, 35.7382),
  station("komagome", "鬧定ｾｼ鬧・, 139.7470, 35.7365),
  station("sugamo", "蟾｣魘ｨ鬧・, 139.7394, 35.7334),
  station("otsuka", "螟ｧ蝪夐ｧ・, 139.7286, 35.7313),
  station("ikebukuro", "豎陲矩ｧ・, 139.7109, 35.7295),
  station("mejiro", "逶ｮ逋ｽ鬧・, 139.7065, 35.7213),
  station("takadanobaba", "鬮倡伐鬥ｬ蝣ｴ鬧・, 139.7038, 35.7126),
  station("shin-okubo", "譁ｰ螟ｧ荵・ｿ晞ｧ・, 139.7000, 35.7013),
  stations.shinjuku,
  station("yoyogi", "莉｣縲・惠鬧・, 139.7020, 35.6830),
  station("harajuku", "蜴溷ｮｿ鬧・, 139.7027, 35.6702),
  station("shibuya", "貂玖ｰｷ鬧・, 139.7016, 35.6580),
  station("ebisu", "諱ｵ豈泌ｯｿ鬧・, 139.7101, 35.6467),
  station("meguro", "逶ｮ鮟帝ｧ・, 139.7158, 35.6339),
  station("gotanda", "莠泌渚逕ｰ鬧・, 139.7234, 35.6264),
  station("osaki", "螟ｧ蟠朱ｧ・, 139.7286, 35.6197),
  station("shinagawa", "蜩∝ｷ晞ｧ・, 139.7387, 35.6285),
  station("tamachi", "逕ｰ逕ｺ鬧・, 139.7476, 35.6457),
  station("hamamatsucho", "豬懈收逕ｺ鬧・, 139.7568, 35.6556),
  station("shimbashi", "譁ｰ讖矩ｧ・, 139.7586, 35.6663),
  station("yurakucho", "譛画･ｽ逕ｺ鬧・, 139.7634, 35.6751),
  station("tokyo", "譚ｱ莠ｬ鬧・, 139.7671, 35.6812),
];

const keioStations: Station[] = [
  stations.shinjuku,
  station("sasazuka", "隨ｹ蝪夐ｧ・, 139.6672, 35.6738),
  station("meidaimae", "譏主､ｧ蜑埼ｧ・, 139.6505, 35.6686),
  stations.chofu,
  station("fuchu", "蠎應ｸｭ鬧・, 139.4808, 35.6722),
  station("bubaigawara", "蛻・肴ｲｳ蜴滄ｧ・, 139.4685, 35.6688),
  station("seisekisakuragaoka", "閨冶ｹ滓｡懊Ω荳倬ｧ・, 139.4471, 35.6507),
  station("takahatafudo", "鬮伜ｹ｡荳榊虚鬧・, 139.4129, 35.6614),
  station("kitano", "蛹鈴㍽鬧・, 139.3985, 35.6444),
  station("keio-hachioji", "莠ｬ邇句・邇句ｭ宣ｧ・, 139.3448, 35.6584),
];

const chikuhiStations: Station[] = [
  station("meinohama", "蟋ｪ豬憺ｧ・, 130.3220, 33.5830),
  station("kyudai-gakken-toshi", "荵晏､ｧ蟄ｦ遐秘・蟶るｧ・, 130.2680, 33.5680),
  station("shusenji", "蜻ｨ闊ｹ蟇ｺ鬧・, 130.2500, 33.5660),
  station("chikuzen-maebaru", "遲大燕蜑榊次鬧・, 130.1980, 33.5570),
  station("misakigaoka", "鄒主調縺御ｸ倬ｧ・, 130.1830, 33.5430),
  station("kaburi", "蜉蟶・㈹鬧・, 130.1680, 33.5380),
  station("ikisan", "荳雋ｴ螻ｱ鬧・, 130.1530, 33.5320),
  station("chikuzen-fukae", "遲大燕豺ｱ豎滄ｧ・, 130.1370, 33.5260),
  station("dairi", "螟ｧ蜈･鬧・, 130.1210, 33.5140),
  station("fukuyoshi", "遖丞翠鬧・, 130.1050, 33.5010),
  station("shikaka", "鮖ｿ螳ｶ鬧・, 130.0900, 33.4870),
  station("hamasaki", "豬懷ｴ朱ｧ・, 130.0750, 33.4730),
  station("nijinomatsubara", "陌ｹ繝取收蜴滄ｧ・, 130.0600, 33.4590),
  station("higashi-karatsu", "譚ｱ蜚先ｴ･鬧・, 130.0450, 33.4490),
  station("watada", "蜥悟､夂伐鬧・, 130.0350, 33.4420),
  station("karatsu", "蜚先ｴ･鬧・, 129.9680, 33.4460),
  station("nishi-karatsu", "隘ｿ蜚先ｴ･鬧・, 129.9550, 33.4580),
];

const tsukubaExpressStations: Station[] = [
  station("akihabara", "遘玖痩蜴滄ｧ・, 139.7731, 35.6984),
  station("shin-okachimachi", "譁ｰ蠕｡蠕堤伴鬧・, 139.7800, 35.7070),
  station("asakusa", "豬・拷鬧・, 139.7920, 35.7140),
  station("minami-senju", "蜊怜鴻菴城ｧ・, 139.7990, 35.7330),
  station("kita-senju", "蛹怜鴻菴城ｧ・, 139.8050, 35.7490),
  station("aoi", "髱剃ｺ暮ｧ・, 139.8080, 35.7620),
  station("rokucho", "蜈ｭ逕ｺ鬧・, 139.8120, 35.7700),
  station("yashio", "蜈ｫ貎ｮ鬧・, 139.8320, 35.8200),
  station("misato-chuo", "荳蛾・荳ｭ螟ｮ鬧・, 139.8700, 35.8400),
  station("minami-nagareyama", "蜊玲ｵ∝ｱｱ鬧・, 139.9000, 35.8500),
  station("nagareyama-centralpark", "豬∝ｱｱ繧ｻ繝ｳ繝医Λ繝ｫ繝代・繧ｯ鬧・, 139.9200, 35.8600),
  station("nagareyama-otakanomori", "豬∝ｱｱ縺翫♀縺溘°縺ｮ譽ｮ鬧・, 139.9400, 35.8700),
  station("kashiwanoha-campus", "譟上・闡峨く繝｣繝ｳ繝代せ鬧・, 139.9500, 35.8900),
  station("kashiwatanaka", "譟上◆縺ｪ縺矩ｧ・, 139.9600, 35.9100),
  station("moriya", "螳郁ｰｷ鬧・, 139.9800, 35.9500),
  station("miraidaira", "縺ｿ繧峨＞蟷ｳ鬧・, 140.0000, 35.9900),
  station("midorino", "縺ｿ縺ｩ繧翫・鬧・, 140.0200, 36.0200),
  station("banpakukinenkoen", "荳・忽險伜ｿｵ蜈ｬ蝨帝ｧ・, 140.0400, 36.0500),
  station("kenkyugakuen", "遐皮ｩｶ蟄ｦ蝨帝ｧ・, 140.0600, 36.0700),
  station("tsukuba", "縺､縺上・鬧・, 140.1110, 36.0830),
];

const hiroshimaTramStations: Station[] = [
  stations.hiroshimaEkimae,
  station("gingamachi", "驫螻ｱ逕ｺ蛛懃蕗蝣ｴ", 132.4680, 34.3930),
  station("ebisucho", "閭｡逕ｺ蛛懃蕗蝣ｴ", 132.4650, 34.3920),
  station("hatchobori", "蜈ｫ荳∝蛛懃蕗蝣ｴ", 132.4630, 34.3930),
  station("tatemachi", "遶狗伴蛛懃蕗蝣ｴ", 132.4610, 34.3930),
  station("kamiyacho-higashi", "邏吝ｱ狗伴譚ｱ蛛懃蕗蝣ｴ", 132.4590, 34.3940),
  station("kamiyacho-nishi", "邏吝ｱ狗伴隘ｿ蛛懃蕗蝣ｴ", 132.4570, 34.3945),
  station("genbaku-dome-mae", "蜴溽・繝峨・繝蜑榊●逡吝ｴ", 132.4540, 34.3950),
  station("honkawacho", "譛ｬ蟾晉伴蛛懃蕗蝣ｴ", 132.4510, 34.3960),
  station("tokaichimachi", "蜊∵律蟶ら伴蛛懃蕗蝣ｴ", 132.4480, 34.3970),
  station("dobashi", "蝨滓ｩ句●逡吝ｴ", 132.4450, 34.3980),
  station("koamicho", "蟆冗ｶｲ逕ｺ蛛懃蕗蝣ｴ", 132.4420, 34.3990),
  station("tenmacho", "螟ｩ貅逕ｺ蛛懃蕗蝣ｴ", 132.4390, 34.4000),
  station("kanonmachi", "隕ｳ髻ｳ逕ｺ蛛懃蕗蝣ｴ", 132.4360, 34.4010),
  station("nishi-kanonmachi", "隘ｿ隕ｳ髻ｳ逕ｺ蛛懃蕗蝣ｴ", 132.4330, 34.4020),
  station("fukushimacho", "遖丞ｳｶ逕ｺ蛛懃蕗蝣ｴ", 132.4300, 34.4030),
  station("hiroden-nishi-hiroshima", "蠎・崕隘ｿ蠎・ｳｶ蛛懃蕗蝣ｴ", 132.4270, 34.4040),
];

const trainDefinitions: TrainDefinition[] = [
  {
    id: "E217",
    name: "E217邉ｻ",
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
    name: "M250邉ｻ",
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
    name: "EH800蠖｢",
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
    name: "螻ｱ謇狗ｷ・,
    stations: yamanoteStations,
    trainIds: ["E217"],
    gauge: 1067,
    designSpeedKmh: 90,
    loop: true,
    osm: {
      nameRegex: "螻ｱ謇狗ｷ・,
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
    name: "莠ｬ邇狗ｷ夂ｳｻ邨ｱ",
    stations: keioStations,
    trainIds: ["M250"],
    gauge: 1372,
    designSpeedKmh: 110,
    osm: {
      nameRegex: "莠ｬ邇狗ｷ・,
      routeRegex: "train",
      bbox: [35.60, 139.28, 35.75, 139.75],
    },
    maxCurveRadius: 3000,
    minCurveRadius: 100,
  },
  {
    id: "chikuhi",
    name: "遲題ぇ邱・,
    stations: chikuhiStations,
    trainIds: ["EH800"],
    gauge: 1067,
    designSpeedKmh: 85,
    osm: {
      nameRegex: "遲題ぇ邱・,
      routeRegex: "train",
      bbox: [33.35, 129.90, 33.65, 130.40],
    },
    maxCurveRadius: 2000,
    minCurveRadius: 80,
  },
  {
    id: "tsukuba-express",
    name: "縺､縺上・繧ｨ繧ｯ繧ｹ繝励Ξ繧ｹ",
    stations: tsukubaExpressStations,
    trainIds: ["E217"],
    gauge: 1067,
    designSpeedKmh: 130,
    osm: {
      nameRegex: "縺､縺上・繧ｨ繧ｯ繧ｹ繝励Ξ繧ｹ",
      routeRegex: "train",
      bbox: [35.65, 139.70, 36.15, 140.15],
    },
    maxCurveRadius: 5000,
    minCurveRadius: 200,
  },
  {
    id: "hiroshima-tram",
    name: "蠎・ｳｶ髮ｻ驩・ｼ郁ｻ碁％邱夲ｼ・,
    stations: hiroshimaTramStations,
    trainIds: [],
    gauge: 1435,
    designSpeedKmh: 40,
    osm: {
      nameRegex: "蠎・ｳｶ髮ｻ驩・,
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

      // 迺ｰ迥ｶ霍ｯ邱壹・髢牙粋轤ｹ縺ｯ谿九☆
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

      // 霍ｯ邱壹′蜷後§蛹ｺ髢薙ｒ謚倥ｊ霑斐＠縺ｦ縺・ｋ蝣ｴ蜷医・縲∵釜繧願ｿ斐＠轤ｹ繧帝勁蜴ｻ縺吶ｋ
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
    throw new Error(`OSM relation ${relation.id} 縺ｮ邱壼ｽ｢繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆`);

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
      name: `${station.name} 繝帙・繝`,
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

      // OSM繝・・繧ｿ縺ｯ縺昴・縺ｾ縺ｾ蜿悶ｊ霎ｼ縺ｿ縲∫ｰ｡逡･蛹悶↓繧医ｋ邱壼ｽ｢縺ｮ蜉｣蛹悶ｒ驕ｿ縺代ｋ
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
        name: "譚ｱ莠ｬ繧ｹ繧ｫ繧､繝・Μ繝ｼ 蝓ｺ驛ｨ",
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
        name: "譚ｱ莠ｬ繧ｹ繧ｫ繧､繝・Μ繝ｼ 蝪碑ｺｫ",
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
    console.warn(`[yamanote] 蜻ｨ霎ｺ縺ｮ邱夊ｷｯ繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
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
        console.warn(`[yamanote] ${point.id} 蜻ｨ霎ｺ縺ｮ蟒ｺ迚ｩ繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
      }
    }

    try {
      buildingResponses.push(await loadBuildingsAlongLine(yamanoteCoordinates));
    } catch (error) {
      console.warn(`[yamanote] 豐ｿ邱壹・蟒ｺ迚ｩ繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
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
      console.warn(`[yamanote] 蝨ｰ蠖｢繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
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
    name: "荳ｭ螟ｮ邱壼ｿｫ騾・,
    nameRegex: "荳ｭ螟ｮ邱壼ｿｫ騾毫荳ｭ螟ｮ邱・,
    bbox: [35.63, 139.38, 35.73, 139.75],
    start: [139.7006, 35.6896],
    end: [139.4137, 35.6984],
    designSpeedKmh: 100,
    gauge: 1067,
  },
  {
    id: "chuo-sobu",
    name: "荳ｭ螟ｮ繝ｻ邱乗ｭｦ邱・,
    nameRegex: "荳ｭ螟ｮ繝ｻ邱乗ｭｦ邱嘶荳ｭ螟ｮ邱乗ｭｦ邱・,
    bbox: [35.68, 139.64, 35.72, 139.72],
    start: [139.7006, 35.6896],
    end: [139.6657, 35.7057],
    designSpeedKmh: 90,
    gauge: 1067,
  },
  {
    id: "saikyo",
    name: "蝓ｼ莠ｬ邱・,
    nameRegex: "蝓ｼ莠ｬ邱・,
    bbox: [35.60, 139.68, 35.71, 139.74],
    start: [139.7006, 35.6896],
    end: [139.7286, 35.6197],
    designSpeedKmh: 100,
    gauge: 1067,
  },
  {
    id: "keihin-tohoku",
    name: "莠ｬ豬懈擲蛹礼ｷ・,
    nameRegex: "莠ｬ豬懈擲蛹礼ｷ・,
    bbox: [35.61, 139.72, 35.70, 139.79],
    start: [139.7671, 35.6812],
    end: [139.7387, 35.6285],
    designSpeedKmh: 90,
    gauge: 1067,
  },
  {
    id: "tokaido",
    name: "譚ｱ豬ｷ驕鍋ｷ・,
    nameRegex: "譚ｱ豬ｷ驕鍋ｷ嘶譚ｱ豬ｷ驕捺悽邱・,
    bbox: [35.61, 139.72, 35.70, 139.79],
    start: [139.7671, 35.6812],
    end: [139.7387, 35.6285],
    designSpeedKmh: 110,
    gauge: 1067,
  },
  {
    id: "joban",
    name: "蟶ｸ逎千ｷ・,
    nameRegex: "蟶ｸ逎千ｷ・,
    bbox: [35.70, 139.75, 35.74, 139.80],
    start: [139.7773, 35.7138],
    end: [139.7709, 35.7277],
    designSpeedKmh: 90,
    gauge: 1067,
  },
  {
    id: "keisei",
    name: "莠ｬ謌先悽邱・,
    nameRegex: "莠ｬ謌先悽邱・,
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
        console.warn(`[yamanote] 謗･邯夊ｷｯ邱・${definition.name} 縺ｮ繝ｪ繝ｬ繝ｼ繧ｷ繝ｧ繝ｳ縺瑚ｦ九▽縺九ｊ縺ｾ縺帙ｓ`);
        continue;
      }

      const { coordinates } = assembleRelationLineString(relation);
      const clipped = clipLineString(coordinates, definition.start, definition.end);
      if (!clipped || clipped.length < 2) {
        console.warn(`[yamanote] 謗･邯夊ｷｯ邱・${definition.name} 縺ｮ蛹ｺ髢薙ｒ蛻・ｊ蜃ｺ縺帙∪縺帙ｓ縺ｧ縺励◆`);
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
      console.log(`[yamanote] 謗･邯夊ｷｯ邱・${definition.name}: ${alignment.trackIds.length} 譛ｬ`);
    } catch (error) {
      console.warn(`[yamanote] 謗･邯夊ｷｯ邱・${definition.name} 繧定ｿｽ蜉縺ｧ縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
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
      name: `騾謌・${options.constructionPrefix ?? ""} ${index + 1}`,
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
    console.log(`[${line.id}] OSM 繝・・ｽE繧ｿ繧定ｪｭ縺ｿ霎ｼ繧薙〒縺・・ｽ・ｽ縺・..`);

    const osm = await loadOsmLine(line);
    const relations = getTargetRelations(osm, line);
    if (!relations.length)
      throw new Error(`[${line.id}] OSM 縺ｮ霍ｯ邱壹Μ繝ｬ繝ｼ繧ｷ繝ｧ繝ｳ縺瑚ｦ九▽縺九ｊ縺ｾ縺帙ｓ`);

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
        /螟門屓繧掛Outer/i.test(`${relation.tags?.["name:ja"] ?? ""} ${relation.tags?.["name:en"] ?? ""}`)
      ) ?? relations[0];
      const inner = relations.find(relation =>
        relation !== outer
        && /蜀・屓繧掛Inner/i.test(`${relation.tags?.["name:ja"] ?? ""} ${relation.tags?.["name:en"] ?? ""}`)
      ) ?? relations.find(relation => relation !== outer);

      if (outer)
        relationPairs.push({ relation: outer, idPrefix: "yamanote-outer", label: "螟門屓繧・ });
      if (inner)
        relationPairs.push({ relation: inner, idPrefix: "yamanote-inner", label: "蜀・屓繧・ });
    } else {
      relationPairs.push({ relation: relations[0], idPrefix: line.id, label: "" });
    }

    const assembledLines = relationPairs.map(pair => ({
      ...pair,
      ...assembleRelationLineString(pair.relation, { removeLoops: line.loop ?? false }),
    }));

    const originCoordinate = assembledLines[0].coordinates[0];

    console.log(`[${line.id}] 邱壼ｽ｢繧剃ｽ懈・縺励※縺・∪縺・.. (${(polylineLength(assembledLines[0].coordinates) / 1000).toFixed(2)} km)`);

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
          `[${line.id}] 蝓ｺ貅也ｷ壼ｽ｢ ${referenceAlignment.idPrefix} 縺ｮ邯吶℃逶ｮ ${referenceIssues.length} 莉ｶ縺ｫ隱､蟾ｮ縺後≠繧翫∪縺兪
        );
      referenceIssues.slice(0, 5).forEach(issue => {
        console.warn(
          `[${line.id}] 蝓ｺ貅・${issue.index}: `
          + `菴咲ｽｮ ${issue.positionError.toFixed(4)}m, `
          + `謗･邱・${issue.tangentError.toFixed(6)}, `
          + `謗･邯・${issue.linked}`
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
        label: lane.lane.id === "inner" ? "蜀・屓繧・ : lane.lane.id,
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
            `[${line.id}] ${assembledLine.idPrefix} 縺ｮ邯吶℃逶ｮ ${issues.length} 莉ｶ縺ｫ隱､蟾ｮ縺後≠繧翫∪縺兪
          );
          issues.slice(0, 5).forEach(issue => {
            console.warn(
              `[${line.id}] ${assembledLine.idPrefix} ${issue.index}: `
              + `菴咲ｽｮ ${issue.positionError.toFixed(4)}m, `
              + `謗･邱・${issue.tangentError.toFixed(6)}, `
              + `謗･邯・${issue.linked}`
            );
          });
        }
      });
    }

    const tracks = Object.assign({}, ...generatedAlignments.map(assembledLine => assembledLine.alignment.tracks));
    const trackIds = generatedAlignments[0].alignment.trackIds;

    if (!trackIds.length)
      throw new Error(`[${line.id}] 霆碁％繧剃ｽ懈・縺ｧ縺阪∪縺帙ｓ縺ｧ縺励◆`);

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
      const name = index === 0 ? line.name : `${line.name}・・{assembledLine.label}・荏;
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
        console.log(`[yamanote] 蜻ｨ霎ｺ邱夊ｷｯ ${railwayCount} 莉ｶ (${railwayCollections.length} 繧ｨ繝ｪ繧｢)縲∝ｻｺ迚ｩ ${buildingCount} 莉ｶ縲∝慍蠖｢ ${terrainTileCount} 繧ｿ繧､繝ｫ`);
      } catch (error) {
        console.warn(`[yamanote] 蜻ｨ霎ｺ繝・・繧ｿ繧定ｿｽ蜉縺ｧ縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
      }
    } else {
      if (terrainSettings.enabled) {
        try {
          saveData.terrains = await loadTerrainAlongCoordinates(
            assembledLines[0].coordinates,
            terrainSettings.sampleIntervalMeters,
          );
        } catch (error) {
          console.warn(`[${line.id}] 蝨ｰ蠖｢繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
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
          console.warn(`[${line.id}] 豐ｿ邱夲ｿｽE蟒ｺ迚ｩ繧貞叙蠕励〒縺阪∪縺帙ｓ縺ｧ縺励◆: ${error}`);
        }
      }
    }

    // 縺吶∋縺ｦ縺ｮ霍ｯ邱壹・縺吶∋縺ｦ縺ｮ霆碁％縺ｫ騾謌舌ｒ險ｭ螳壹☆繧・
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

    writeJson(
      path.join(savesDirectory, `${outputSaveName || line.id}.json`),
      saveData,
      false,
    );
    const curveCount = generatedAlignments.reduce((total, assembledLine) => total + assembledLine.alignment.curveCount, 0);
    console.log(`[${line.id}] 譖ｲ邱・${curveCount} 蛹ｺ髢薙∬ｻ碁％ ${Object.keys(tracks).length} 譛ｬ`);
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
