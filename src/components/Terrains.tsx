import React, { Suspense, useEffect, useMemo, useRef, useState } from "react"
import * as THREE from "three"
import { useThree } from "@react-three/fiber"
import { HeightmapType, merc, terrainZoom } from "@/lib/terrain"
import FeatureObject from './FeatureObject'
import SlopeBlendMaterial from './SlopeBlendMaterial'
import distance from "@turf/distance"
import { useSnapshot } from "valtio"
import { terrainsState } from "@/lib/client/terrains"
import { guiState } from "@/lib/client/gui"
import { Html, MeshDiscardMaterial, Plane } from "@react-three/drei"
import { useSceneVisibility } from "@/lib/client/sceneVisibility"
import { getRelativePosition, getRotation } from "@/lib/gis"
import {
  ConstructionTerrainBrush,
  createConstructionTerrainBrushes,
  createTunnelTerrainBrushes,
} from "@/lib/constructionTerrain"
import { ConstructionZone } from "@/lib/construction"
import { Tunnel } from "@/lib/tunnel"
import { constructionState } from "@/lib/client/construction"
import { Track, TransitionCurve } from "@/lib/tracks"
import { buildTerrainGeometry } from "@/lib/terrainMesh"
import {
  publishTerrainCsgBrushes,
  requestTerrainCsg,
  terrainCsgRevisionState,
} from "@/src/workers/terrainCsgManager"
import { Position } from "geojson"
import { measurePerformance } from "@/lib/client/performance"
import { useStoreData } from "@/lib/client/useStoreData";
import { isCameraMoving } from './cameras-and-controls/cameraMotion';

function getTileMatrix(tileX: number, tileY: number, originCoordinate: Position) {
  const coordinate = merc.ll([tileX * 256, tileY * 256], terrainZoom)
  const position = getRelativePosition(coordinate, originCoordinate)
  const rotation = getRotation(coordinate, originCoordinate)
  const matrix = new THREE.Matrix4().makeRotationY(rotation.y)
  matrix.setPosition(position)
  return matrix
}

function getTileBounds(tileX: number, tileY: number, originCoordinate: Position) {
  const corners = [
    merc.ll([tileX * 256, tileY * 256], terrainZoom),
    merc.ll([(tileX + 1) * 256, tileY * 256], terrainZoom),
    merc.ll([tileX * 256, (tileY + 1) * 256], terrainZoom),
    merc.ll([(tileX + 1) * 256, (tileY + 1) * 256], terrainZoom),
  ]
  const points = corners.map(corner => getRelativePosition(corner, originCoordinate))
  const bounds = new THREE.Box3().setFromPoints(points).expandByScalar(20)
  bounds.min.y = -Infinity
  bounds.max.y = Infinity
  return bounds
}

const TERRAIN_MAX_VIEW_DISTANCE = 8000;

function getTerrainLodStep(distance: number, currentStep: number) {
  const resolve = (margin: number) => {
    if (distance < 500 * margin) return 1;
    if (distance < 1500 * margin) return 2;
    if (distance < 3500 * margin) return 4;
    return 8;
  };

  const next = resolve(1);
  if (next === currentStep) return currentStep;
  return next > currentStep
    ? Math.min(next, resolve(1.15))
    : Math.max(next, resolve(0.85));
}

function TerrainTile({
  tileX,
  tileY,
  heightmap,
  eastHeightmap,
  southHeightmap,
  southeastHeightmap,
  brushes,
  originCoordinate,
  interactive,
}: {
  tileX: number;
  tileY: number;
  heightmap: HeightmapType;
  eastHeightmap?: HeightmapType;
  southHeightmap?: HeightmapType;
  southeastHeightmap?: HeightmapType;
  brushes?: ConstructionTerrainBrush[];
  originCoordinate: Position;
  interactive: boolean;
}) {
  const { hoveredTileX, hoveredTileY, selectedTileX, selectedTileY, showLodDebug } = useSnapshot(terrainsState);
  const { selectedTab } = useSnapshot(guiState);
  const { revision } = useSnapshot(terrainCsgRevisionState);
  const { isEditingZone, isEditingTunnel } = useSnapshot(constructionState);
  const isEditingConstruction = isEditingZone || isEditingTunnel;
  const camera = useThree(state => state.camera);

  const isHovered = hoveredTileX === tileX && hoveredTileY === tileY;
  const isSelected = selectedTileX === tileX && selectedTileY === tileY;

  // 小さな地形タイルがカメラの近くにある場合、扇形には見えないため、四角形で表示し、大きさのみ合わせる
  const terrainSize = distance(
    merc.ll([0, tileY * 256], terrainZoom),
    merc.ll([0, (tileY + 1) * 256], terrainZoom),
    { units: 'meters' }
  );

  const tileCenter = useMemo(() => getRelativePosition(
    merc.ll([(tileX + 0.5) * 256, (tileY + 0.5) * 256], terrainZoom),
    originCoordinate,
  ), [tileX, tileY, originCoordinate]);

  const [tileLod, setTileLod] = useState<{ step: number; hidden: boolean }>({
    step: 8,
    hidden: false,
  });
  const { step: lodStep, hidden } = tileLod;

  useEffect(() => {
    const update = () => {
      const tileDistance = camera.position.distanceTo(tileCenter);
      const horizontalDistance = Math.hypot(
        camera.position.x - tileCenter.x,
        camera.position.z - tileCenter.z,
      );
      setTileLod(current => {
        const nextStep = getTerrainLodStep(tileDistance, current.step);
        const nextHidden = horizontalDistance > TERRAIN_MAX_VIEW_DISTANCE;
        if (nextStep === current.step && nextHidden === current.hidden) return current;
        return { step: nextStep, hidden: nextHidden };
      });
    };

    update();
    const interval = setInterval(update, 200);
    return () => clearInterval(interval);
  }, [camera, tileCenter]);

  // CSG対象のタイルは高解像度のベース地形を作らず、CSG結果が来るまで粗い地形を表示する
  const baseLodStep = brushes && brushes.length > 0 ? 8 : lodStep;
  const baseGeometry = useMemo(
    () => measurePerformance("Terrain base geometry", () => hidden
      ? null
      : buildTerrainGeometry(heightmap, terrainSize, eastHeightmap, southHeightmap, southeastHeightmap, baseLodStep)),
    [hidden, heightmap, terrainSize, eastHeightmap, southHeightmap, southeastHeightmap, baseLodStep],
  );

  const [csgGeometry, setCsgGeometry] = useState<THREE.BufferGeometry | null>(null);

  const previousBaseGeometry = useRef<THREE.BufferGeometry | null>(null);
  useEffect(() => {
    const previous = previousBaseGeometry.current;
    previousBaseGeometry.current = baseGeometry;
    if (previous && previous !== baseGeometry) previous.dispose();
  }, [baseGeometry]);

  const previousCsgGeometry = useRef<THREE.BufferGeometry | null>(null);
  useEffect(() => {
    const previous = previousCsgGeometry.current;
    previousCsgGeometry.current = csgGeometry;
    if (previous && previous !== csgGeometry) previous.dispose();
  }, [csgGeometry]);

  useEffect(() => {
    if (hidden || revision === 0 || !brushes || brushes.length === 0) {
      setCsgGeometry(null);
      return;
    }

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const request = () => {
      if (cancelled) return;
      if (isCameraMoving()) {
        timeoutId = setTimeout(request, 250);
        return;
      }

      const tileMatrix = getTileMatrix(tileX, tileY, originCoordinate);
      const inverseMatrix = tileMatrix.clone().invert().elements.slice();

      void requestTerrainCsg({
        tileX,
        tileY,
        heightmap,
        eastHeightmap,
        southHeightmap,
        southeastHeightmap,
        terrainSize,
        step: lodStep,
        inverseMatrix,
        brushes: brushes.map(brush => ({ id: brush.zoneId, signature: brush.signature })),
      }).then(result => {
        if (cancelled || !result) return;

        measurePerformance("Terrain CSG geometry", () => {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.BufferAttribute(result.position, 3));
          geometry.setAttribute('uv', new THREE.BufferAttribute(result.uv, 2));
          geometry.setAttribute('normal', new THREE.BufferAttribute(result.normal, 3));
          setCsgGeometry(geometry);
        });
      }).catch(error => {
        console.error('地形CSGの適用に失敗しました', error);
      });
    };

    timeoutId = setTimeout(request, 100);

    return () => {
      cancelled = true;
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    };
  }, [
    hidden,
    revision,
    brushes,
    heightmap,
    eastHeightmap,
    southHeightmap,
    southeastHeightmap,
    terrainSize,
    lodStep,
    tileX,
    tileY,
    originCoordinate,
  ]);

  if (hidden && !showLodDebug) return null;

  const geometry = hidden ? null : csgGeometry ?? baseGeometry;
  const centerHeight = heightmap[Math.floor(heightmap.length / 2)]?.[
    Math.floor((heightmap[0]?.length ?? 0) / 2)
  ] ?? 0;
  const debugColor = hidden
    ? '#9e9e9e'
    : lodStep === 1
      ? '#ff5252'
      : lodStep === 2
        ? '#ffb300'
        : lodStep === 4
          ? '#ffee58'
          : '#69f0ae';

  return <FeatureObject coordinate={merc.ll([tileX * 256, tileY * 256], terrainZoom)}>
    {geometry && <>
    <mesh
      receiveShadow
      geometry={geometry}
    >
      {
        guiState.selectedTab === "terrains" && isHovered
          ? <meshBasicMaterial color="yellow" />
          : guiState.selectedTab === "terrains" && isSelected
            ? <meshBasicMaterial color="red" />
            : <Suspense fallback={<meshStandardMaterial />}>
              <SlopeBlendMaterial />
            </Suspense>
      }
    </mesh>
    {/** 同じメッシュに影を落とすためにメッシュを分ける */}
    <mesh
      castShadow
      geometry={geometry}
    >
      <MeshDiscardMaterial />
    </mesh>
    {/** 複雑なメッシュではonPointer~イベントが重いので簡単なジオメトリに分ける */}
    {selectedTab === "terrains" && !isEditingConstruction && interactive &&
      <Plane
        args={[terrainSize, terrainSize, 1, 1]}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[terrainSize / 2, 0, terrainSize / 2]}
        onPointerMove={e => {
          e.stopPropagation();

          terrainsState.hoveredTileX = tileX;
          terrainsState.hoveredTileY = tileY;
        }}
        onPointerOut={e => {
          e.stopPropagation();

          if (terrainsState.hoveredTileX === tileX && terrainsState.hoveredTileY === tileY) {
            terrainsState.hoveredTileX = -1;
            terrainsState.hoveredTileY = -1;
          }
        }}
        onClick={e => {
          e.stopPropagation();

          if (terrainsState.selectedTileX === tileX && terrainsState.selectedTileY === tileY) {
            terrainsState.selectedTileX = -1;
            terrainsState.selectedTileY = -1;
          } else {
            terrainsState.selectedTileX = tileX;
            terrainsState.selectedTileY = tileY;
          }
        }}
      >
        <meshStandardMaterial />
      </Plane>
    }
    </>}
    {showLodDebug &&
      <Html
        position={[terrainSize / 2, centerHeight + 20, terrainSize / 2]}
        center
        zIndexRange={[10, 0]}
        style={{ pointerEvents: 'none' }}
      >
        <div style={{
          padding: '2px 5px',
          borderRadius: 3,
          border: `1px solid ${debugColor}`,
          background: 'rgba(0,0,0,0.75)',
          color: debugColor,
          font: '11px/1.3 monospace',
          whiteSpace: 'nowrap',
          pointerEvents: 'none',
          userSelect: 'none',
        }}>
          {tileX},{tileY} LOD{lodStep}{geometry ? ' CSG' : ''}{hidden ? ' HIDDEN' : ''}
        </div>
      </Html>
    }
  </FeatureObject>;
}

export default function Terrains() {
  const terrains = useStoreData("terrains");
  const originCoordinate = useStoreData("originCoordinate");
  const constructionZones = useStoreData("constructionZones");
  const tunnels = useStoreData("tunnels");
  const tracks = useStoreData("tracks");
  const { isVisible } = useSnapshot(terrainsState);
  const { selectedTab } = useSnapshot(guiState);
  const { showTerrains } = useSceneVisibility();

  // 地形タブを開いているときだけ「Visible」設定を使い、それ以外では常に表示する
  const effectiveVisible = selectedTab === "terrains" ? isVisible : true;

  return <TerrainsContent
    visible={effectiveVisible && showTerrains}
    terrains={terrains as never}
    originCoordinate={originCoordinate as Position}
    constructionZones={constructionZones as never}
    tunnels={tunnels as never}
    tracks={tracks as never}
  />;
}

function TerrainsContent({
  visible,
  terrains,
  originCoordinate,
  constructionZones,
  tunnels,
  tracks,
}: {
  visible: boolean;
  terrains: { [key: string]: { [key: string]: HeightmapType } };
  originCoordinate: Position;
  constructionZones: { [key: string]: ConstructionZone };
  tunnels: { [key: string]: Tunnel };
  tracks: { [key: string]: Track | TransitionCurve };
}) {
  const { isEditingZone, isEditingTunnel } = useSnapshot(constructionState);
  const isEditing = isEditingZone || isEditingTunnel;
  const stableBrushes = useRef<ConstructionTerrainBrush[]>([]);

  useEffect(() => {
    if (!isEditing) return;
    terrainsState.hoveredTileX = -1;
    terrainsState.hoveredTileY = -1;
    terrainsState.selectedTileX = -1;
    terrainsState.selectedTileY = -1;
  }, [isEditing]);

  const computedBrushes = useMemo(() => measurePerformance("Terrain brush build", () => {
    if (isEditing) return stableBrushes.current;
    return [
      ...createConstructionTerrainBrushes(
        constructionZones,
        tracks,
        originCoordinate,
        terrains,
      ),
      ...createTunnelTerrainBrushes(tunnels, tracks),
    ];
  }), [isEditing, constructionZones, tunnels, tracks, originCoordinate, terrains]);

  useEffect(() => {
    if (!isEditing) stableBrushes.current = computedBrushes;
  }, [computedBrushes, isEditing]);

  const allBrushes = isEditing ? stableBrushes.current : computedBrushes;

  useEffect(() => {
    if (isEditing) return;
    measurePerformance("Terrain CSG publish", () => publishTerrainCsgBrushes(allBrushes));
  }, [allBrushes, isEditing]);

  const brushesByTile = useMemo(() => measurePerformance("Terrain brush tiles", () => {
    const result = new Map<string, ConstructionTerrainBrush[]>();
    if (allBrushes.length === 0) return result;

    for (const tileY_ of Object.keys(terrains)) {
      for (const tileX_ of Object.keys(terrains[tileY_])) {
        const tileX = parseInt(tileX_);
        const tileY = parseInt(tileY_);
        const bounds = getTileBounds(tileX, tileY, originCoordinate);
        const brushes = allBrushes.filter(brush => brush.bounds.intersectsBox(bounds));
        if (brushes.length > 0) result.set(`${tileX}/${tileY}`, brushes);
      }
    }

    return result;
  }), [allBrushes, terrains, originCoordinate]);

  return <>
    <group visible={visible}>
      {Object.keys(terrains).map(tileY_ =>
        <React.Fragment key={tileY_}>
          {Object.keys(terrains[tileY_]).map(tileX_ => {
            const tileX = parseInt(tileX_);
            const tileY = parseInt(tileY_);

            return <TerrainTile
              key={tileX_}
              tileX={tileX}
              tileY={tileY}
              heightmap={terrains[tileY_][tileX_] as HeightmapType}
              eastHeightmap={terrains[tileY_]?.[tileX + 1] as HeightmapType}
              southHeightmap={terrains[tileY + 1]?.[tileX_] as HeightmapType}
              southeastHeightmap={terrains[tileY + 1]?.[tileX + 1] as HeightmapType}
              brushes={brushesByTile.get(`${tileX}/${tileY}`)}
              originCoordinate={originCoordinate}
              interactive={visible}
            />;
          })}
        </React.Fragment>
      )}
    </group>
  </>;
}
