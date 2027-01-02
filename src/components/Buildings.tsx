import * as THREE from 'three'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Feature, Position } from 'geojson'
import { useFrame, useThree } from '@react-three/fiber'

import { useStoreData } from '@/lib/client/useStoreData'
import { BuildingGeometryData, BuildingSourceEntry, buildBuildingGeometryData } from '@/lib/buildings'
import { useSceneVisibility } from '@/lib/client/sceneVisibility'
import { getBuildingMaterial } from './buildingTextures'
import { measurePerformance } from '@/lib/client/performance'
import { cameraControlsState } from './cameras-and-controls/CameraControls'
import { aerialPhotoState } from '@/lib/client/aerialPhoto'
import { useSnapshot } from 'valtio'

const BUILDING_VISIBLE_DISTANCE = 1500;
const BUILDING_CELL_SIZE = 500;

function getFeatureRepresentativeCoordinate(feature: Feature): Position | undefined {
  const geometry = feature.geometry;

  switch (geometry.type) {
    case "Point":
      return geometry.coordinates;
    case "MultiPoint":
    case "LineString":
      return geometry.coordinates[0];
    case "MultiLineString":
    case "Polygon":
      return geometry.coordinates[0]?.[0];
    case "MultiPolygon":
      return geometry.coordinates[0]?.[0]?.[0];
    default:
      return undefined;
  }
}

function getFeatureLocalPosition(feature: Feature, originCoordinate: Position) {
  const coordinate = getFeatureRepresentativeCoordinate(feature);
  if (!coordinate) return undefined;

  const longitudeScale = 111320 * Math.cos(originCoordinate[1] * Math.PI / 180);
  return {
    x: (coordinate[0] - originCoordinate[0]) * longitudeScale,
    z: -(coordinate[1] - originCoordinate[1]) * 111320,
  };
}

type IndexedBuildingFeature = {
  feature: Feature;
  x: number;
  z: number;
};

type IndexedBuildingEntry = {
  id: string;
  value: BuildingSourceEntry["value"];
  cells: Map<string, IndexedBuildingFeature[]>;
};

function getBuildingCellKey(x: number, z: number) {
  return `${Math.floor(x / BUILDING_CELL_SIZE)}:${Math.floor(z / BUILDING_CELL_SIZE)}`;
}

function createBuildingIndex(entries: BuildingSourceEntry[], originCoordinate: Position): IndexedBuildingEntry[] {
  return entries.map(entry => {
    const cells = new Map<string, IndexedBuildingFeature[]>();
    entry.value.features.forEach(feature => {
      const position = getFeatureLocalPosition(feature, originCoordinate);
      if (!position) return;

      const key = getBuildingCellKey(position.x, position.z);
      let cell = cells.get(key);
      if (!cell) {
        cell = [];
        cells.set(key, cell);
      }
      cell.push({ feature, x: position.x, z: position.z });
    });
    return { id: entry.id, value: entry.value, cells };
  });
}

function concatenateFloat32(arrays: Float32Array[]) {
  const total = arrays.reduce((sum, array) => sum + array.length, 0);
  const result = new Float32Array(total);
  let offset = 0;
  arrays.forEach(array => {
    result.set(array, offset);
    offset += array.length;
  });
  return result;
}

function createMergedBuildingGeometry(data: BuildingGeometryData) {
  const positions = concatenateFloat32([
    data.wallPositions,
    data.roofPositions,
    data.foundationPositions,
  ]);
  if (!positions.length) return undefined;

  const normals = concatenateFloat32([
    data.wallNormals,
    data.roofNormals,
    data.foundationNormals,
  ]);
  const uvs = concatenateFloat32([
    data.wallUvs,
    data.roofUvs,
    data.foundationUvs,
  ]);
  const colors = concatenateFloat32([
    data.wallColors,
    data.roofColors,
    data.foundationColors,
  ]);
  const wallVertexCount = data.wallPositions.length / 3;
  const roofVertexCount = data.roofPositions.length / 3;
  const foundationVertexCount = data.foundationPositions.length / 3;
  const surfaces = new Float32Array(
    wallVertexCount + roofVertexCount + foundationVertexCount,
  );
  surfaces.fill(0, 0, wallVertexCount);
  surfaces.fill(1, wallVertexCount, wallVertexCount + roofVertexCount);
  surfaces.fill(2, wallVertexCount + roofVertexCount);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aSurface', new THREE.BufferAttribute(surfaces, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  return geometry;
}

/**
 * 蟒ｺ迚ｩ Polygon 縺九ｉ逕滓・縺励◆螢√・螻区ｹ繝ｻ蝓ｺ遉弱Γ繝・す繝･縲・ * 蟒ｺ迚ｩ縺斐→縺ｫ繧ｪ繝悶ず繧ｧ繧ｯ繝医ｒ菴懊ｉ縺壹∫ｨｮ鬘槭＃縺ｨ縺ｫ 1 縺､縺ｮ繝｡繝・す繝･縺ｸ邨仙粋縺励※縺・ｋ縲・ */
export const BuildingMeshes = memo(function BuildingMeshes({ entries }: { entries: BuildingSourceEntry[] }) {
  const originCoordinate = useStoreData("originCoordinate");
  const terrains = useStoreData("terrains");
  const invalidate = useThree(state => state.invalidate);
  const {
    followTerrain, foundationDepth, floorHeight, seed, variation,
  } = useStoreData("buildingGenerationSettings");

  const data = useMemo(
    () => measurePerformance("Buildings geometry data", () => entries.length
      ? buildBuildingGeometryData(entries, originCoordinate as Position, {
        followTerrain,
        foundationDepth,
        floorHeight,
        seed,
        variation,
        terrains: terrains as never,
      })
      : undefined),
    [entries, originCoordinate, terrains, followTerrain, foundationDepth, floorHeight, seed, variation],
  );

  const geometry = useMemo(
    () => measurePerformance("Buildings buffers", () => data
      ? createMergedBuildingGeometry(data)
      : undefined),
    [data],
  );

  const material = useMemo(
    () => data?.buildingCount ? getBuildingMaterial() : undefined,
    [data?.buildingCount],
  );

  useEffect(() => {
    invalidate();
  }, [data, geometry, material, invalidate]);

  useEffect(() => () => {
    geometry?.dispose();
  }, [geometry]);

  if (!data?.buildingCount || !geometry || !material) return null;

  return <mesh geometry={geometry} material={material} />;
});

/**
 * 表示中の Feature collection に含まれる建物めE3D 表示する、E */
export default function Buildings() {
  const { showBuildings } = useSceneVisibility();
  const { visible: aerialPhotoVisible } = useSnapshot(aerialPhotoState);
  const featureCollections = useStoreData("featureCollections");
  const originCoordinate = useStoreData("originCoordinate");
  const camera = useThree(state => state.camera);
  const invalidate = useThree(state => state.invalidate);
  const [cameraPosition, setCameraPosition] = useState(() => cameraControlsState.target.clone());
  const lastCameraCheck = useRef(0);

  useEffect(() => {
    setCameraPosition(cameraControlsState.target.clone());
    invalidate();
  }, [camera, featureCollections, invalidate]);

  useFrame(({ clock }) => {
    if (clock.elapsedTime - lastCameraCheck.current < 0.5) return;
    lastCameraCheck.current = clock.elapsedTime;

    const focus = cameraControlsState.target;
    const dx = focus.x - cameraPosition.x;
    const dz = focus.z - cameraPosition.z;
    if (dx * dx + dz * dz < 25 ** 2) return;

    setCameraPosition(focus.clone());
    invalidate();
  });

  const allEntries = useMemo<BuildingSourceEntry[]>(
    () => Object.keys(featureCollections).map(id => ({
      id,
      value: featureCollections[id].value as BuildingSourceEntry["value"],
    })),
    [featureCollections],
  );

  const buildingIndex = useMemo(
    () => createBuildingIndex(allEntries, originCoordinate as Position),
    [allEntries, originCoordinate],
  );

  const previousEntriesRef = useRef<BuildingSourceEntry[]>([]);

  const entries = useMemo<BuildingSourceEntry[]>(() => measurePerformance("Buildings filter", () => {
    if (!showBuildings) return [];

    const minCellX = Math.floor((cameraPosition.x - BUILDING_VISIBLE_DISTANCE) / BUILDING_CELL_SIZE);
    const maxCellX = Math.floor((cameraPosition.x + BUILDING_VISIBLE_DISTANCE) / BUILDING_CELL_SIZE);
    const minCellZ = Math.floor((cameraPosition.z - BUILDING_VISIBLE_DISTANCE) / BUILDING_CELL_SIZE);
    const maxCellZ = Math.floor((cameraPosition.z + BUILDING_VISIBLE_DISTANCE) / BUILDING_CELL_SIZE);
    const distanceSquared = BUILDING_VISIBLE_DISTANCE ** 2;

    const nextEntries = buildingIndex.map(entry => {
      const features: Feature[] = [];
      for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
        for (let cellZ = minCellZ; cellZ <= maxCellZ; cellZ++) {
          const cell = entry.cells.get(`${cellX}:${cellZ}`);
          if (!cell) continue;

          for (const item of cell) {
            const dx = item.x - cameraPosition.x;
            const dz = item.z - cameraPosition.z;
            if (dx * dx + dz * dz <= distanceSquared)
              features.push(item.feature);
          }
        }
      }

      return features.length > 0
        ? { id: entry.id, value: { ...entry.value, features } }
        : undefined;
    }).filter((entry): entry is BuildingSourceEntry => entry !== undefined);

    const previousEntries = previousEntriesRef.current;
    const isSame = previousEntries.length === nextEntries.length
      && previousEntries.every((previousEntry, entryIndex) => {
        const nextEntry = nextEntries[entryIndex];
        if (previousEntry.id !== nextEntry.id) return false;
        const previousFeatures = previousEntry.value.features;
        const nextFeatures = nextEntry.value.features;
        return previousFeatures.length === nextFeatures.length
          && previousFeatures.every((feature, featureIndex) => feature === nextFeatures[featureIndex]);
      });

    if (isSame) return previousEntries;
    previousEntriesRef.current = nextEntries;
    return nextEntries;
  }), [buildingIndex, cameraPosition, showBuildings]);

  useEffect(() => {
    invalidate();
  }, [entries, showBuildings, invalidate]);

  if (!showBuildings || aerialPhotoVisible) return null;

  return <BuildingMeshes entries={entries} />;
}
