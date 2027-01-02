import * as THREE from 'three'
import { useSnapshot } from 'valtio'
import { Detailed, Line } from '@react-three/drei'
import { Track, TransitionCurve, getCant, getLength, getPosition, getRotation, SerializableTransitionCurve } from '@/lib/tracks'
import { tracksSubMenuState } from './gui/TracksSubMenu'
import { socket } from './Client'
import GLTFModel from './GLTFModel';
import { ErrorBoundary, FallbackProps, useErrorBoundary } from 'react-error-boundary';
import { onClickAddingTrack } from './gui/CurveEditMenu';
import { featureCollectionsTabPanelState } from './gui/FeatureCollectionsTabPanel';
import { getNumberOfCurvePoints, getRotationFromTwoPoints } from "@/lib/client/tracks/index"
import { tracksState, offsetTrackState } from "@/lib/client/tracks/store"
import { getTrackShapeColor, type TrackShapeColors } from "@/lib/client/tracks/shapeColor"
import { useSceneVisibility } from "@/lib/client/sceneVisibility"
import { constructionState } from '@/lib/client/construction'
import { guiState } from '@/lib/client/gui';
import { trainsTabPanelState } from '@/lib/client/trains';
import { diagramsTabPanelState } from '@/lib/client/diagrams'
import { editTracksInDiagramState, onUpdateTrackList, getConnectedTracks } from './gui/EditTracksInDiagramPanel'
import { verticalCurveEditState } from '@/lib/client/verticalCurveEdit'
import { ThreeEvent, useFrame, useThree } from '@react-three/fiber'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { gltfState } from '@/lib/client/gltf'
import { MessageCode, send } from '@/lib/ws'
import { curveEditMenuState } from '@/lib/client/curveEditMenu'
import { switchPlacementState } from '@/lib/client/switchPlacement'
import { store } from '@/lib/game'
import { measurePerformance } from '@/lib/client/performance'
import { cameraControlsState } from './cameras-and-controls/CameraControls'
import { isCameraMoving } from './cameras-and-controls/cameraMotion'
import { useStoreData } from "@/lib/client/useStoreData";
import BatchedTrackLines from './BatchedTrackLines';
import BatchedTrackModels, { type BatchedTrackModelInstance } from './BatchedTrackModels';
import {
  collectTrackModelPlacements,
  createTrackModelMatrix,
  type TrackModelPlacement,
} from '@/lib/client/tracks/batching';

const TRACK_MODEL_VISIBLE_DISTANCE = 1000;
const TRACK_LINE_VISIBLE_DISTANCE = 3000;

function getDistanceToTrack(
  cameraPosition: THREE.Vector3,
  track: Track,
  targetPosition?: THREE.Vector3,
) {
  const sampleCount = 2;
  let minimumDistanceSquared = Infinity;

  for (let index = 0; index <= sampleCount; index++) {
    const position = getPosition(track, track.length * index / sampleCount);
    const dx = cameraPosition.x - position.x;
    const dz = cameraPosition.z - position.z;
    let distanceSquared = dx * dx + dz * dz;
    if (targetPosition) {
      const tx = targetPosition.x - position.x;
      const tz = targetPosition.z - position.z;
      distanceSquared = Math.min(distanceSquared, tx * tx + tz * tz);
    }
    minimumDistanceSquared = Math.min(minimumDistanceSquared, distanceSquared);
  }

  return Math.sqrt(minimumDistanceSquared);
}

function ErrorFallback({ }: FallbackProps) {
  const { resetBoundary } = useErrorBoundary();

  useEffect(() => {
    // エラーが発生しても、アプリを再起動せずに他のモデルを読み込めるようにするために、エラーをリセットする関数を保管する
    gltfState.errorBoundaryResetFuncList.push(resetBoundary);
  }, []);

  return null;
}

function TrackModel({
  track,
  from,
  to,
  isInclined,
  tilt,
  modelPath,
  minDistance,
  maxDistance,
  isRail = false,
  color,
  overrideGradients,
}: {
  track: Track;
  from: number;
  to: number;
  isInclined: boolean;
  tilt: number;
  modelPath: string;
  minDistance: number;
  maxDistance: number;
  isRail?: boolean;
  color?: string;
  overrideGradients?: { [key: number]: number };
}) {
  useEffect(() => {
    gltfState.errorBoundaryResetFuncList.forEach(func => func());
    gltfState.errorBoundaryResetFuncList.splice(0);
  }, [modelPath]);

  const model = <GLTFModel
    modelPath={modelPath}
    meshProps={
      color ? { material: new THREE.MeshBasicMaterial({ color }) }
        : undefined
    }
  />;

  const children = maxDistance === 0 && minDistance === 0
    ? <ErrorBoundary FallbackComponent={ErrorFallback}>
      {model}
    </ErrorBoundary>
    : <ErrorBoundary FallbackComponent={ErrorFallback}>
      <Detailed distances={[0, minDistance, maxDistance]}>
        <group />
        <group>
          {model}
        </group>
        <group />
      </Detailed>
    </ErrorBoundary>;

  const fromPos = getPosition(track, from, overrideGradients);
  if (from === to) {
    const rotation = getRotation(track, from);
    rotation.z = -tilt;
    return <group
      position={fromPos}
      rotation={rotation}
      scale={[1, 1, 1]}
    >
      {children}
    </group>;
  }

  const toPos = getPosition(track, to, overrideGradients);
  if (!isInclined) toPos.setY(fromPos.y);
  return <group
    position={fromPos}
    rotation={getRotationFromTwoPoints(fromPos, toPos, tilt)}
    scale={[1, 1, isRail ? fromPos.distanceTo(toPos) : 1]}
  >
    {children}
  </group>;
}

function TrackLine({
  points,
  color,
  onClick,
  onPointerOver,
  onPointerMove,
  onPointerOut,
}: {
  points: THREE.Vector3[];
  color?: THREE.ColorRepresentation;
  onClick?: (event: ThreeEvent<MouseEvent>) => void;
  onPointerOver?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerMove?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut?: (event: ThreeEvent<PointerEvent>) => void;
}) {
  const interactive = Boolean(onClick || onPointerOver || onPointerMove || onPointerOut);
  return <>
    {interactive && <Line
      points={points}
      lineWidth={48}
      transparent
      opacity={0}
      depthWrite={false}
      onClick={onClick}
      onPointerOver={onPointerOver}
      onPointerMove={onPointerMove}
      onPointerOut={onPointerOut}
    />}
    <Line
      points={points}
      color={color}
    />
  </>;
}

function AddingTracks() {
  const { selectedTab } = useSnapshot(guiState);
  const { isAddingCurve, hoveredAddingTracks } = useSnapshot(tracksSubMenuState);
  const { addingCurves, addingTransitionsAB, addingTransitionsCD } = useSnapshot(curveEditMenuState);
  const { straightTracks } = useSnapshot(featureCollectionsTabPanelState);

  if (!(
    selectedTab === "tracks" && isAddingCurve
    || selectedTab === "featureCollections" && straightTracks.length
  ))
    return null;

  return <>
    {addingCurves.map((curve, trackIndex) => {
      if (!curve) return;

      const lengthOfPoints = getLengthOfPoints(curve as Track).lengthOfPoints;
      const points = lengthOfPoints.map(length => getPosition(curve, length));

      return <TrackLine
        key={trackIndex}
        points={points}
        color={
          hoveredAddingTracks === trackIndex ? "#ff0" :
            "#000"
        }
        onPointerMove={() => {
          tracksSubMenuState.hoveredAddingTracks = trackIndex
        }}
        onPointerOut={() => {
          if (tracksSubMenuState.hoveredAddingTracks === trackIndex)
            tracksSubMenuState.hoveredAddingTracks = -1
        }}
        onClick={() => {
          if (tracksSubMenuState.hoveredAddingTracks === trackIndex)
            onClickAddingTrack(trackIndex)
        }}
      />
    })}
    {addingTransitionsAB.map((curve, trackIndex) => {
      if (!curve) return;

      const lengthOfPoints = getLengthOfPoints(curve as TransitionCurve).lengthOfPoints;
      const points = lengthOfPoints.map(length => getPosition(curve, length));

      return <TrackLine
        key={trackIndex}
        points={points}
        color={
          hoveredAddingTracks === trackIndex ? "#ff0" :
            "#f0f"
        }
        onPointerMove={() => {
          tracksSubMenuState.hoveredAddingTracks = trackIndex
        }}
        onPointerOut={() => {
          if (tracksSubMenuState.hoveredAddingTracks === trackIndex)
            tracksSubMenuState.hoveredAddingTracks = -1
        }}
        onClick={() => {
          if (tracksSubMenuState.hoveredAddingTracks === trackIndex)
            onClickAddingTrack(trackIndex)
        }}
      />
    })}
    {addingTransitionsCD.map((curve, trackIndex) => {
      if (!curve) return;

      const lengthOfPoints = getLengthOfPoints(curve as TransitionCurve).lengthOfPoints;
      const points = lengthOfPoints.map(length => getPosition(curve, length));

      return <TrackLine
        key={trackIndex}
        points={points}
        color={
          hoveredAddingTracks === trackIndex ? "#ff0" :
            "#f0f"
        }
        onPointerMove={() => {
          tracksSubMenuState.hoveredAddingTracks = trackIndex
        }}
        onPointerOut={() => {
          if (tracksSubMenuState.hoveredAddingTracks === trackIndex)
            tracksSubMenuState.hoveredAddingTracks = -1
        }}
        onClick={() => {
          if (tracksSubMenuState.hoveredAddingTracks === trackIndex)
            onClickAddingTrack(trackIndex)
        }}
      />
    })}
  </>;
}

function OffsetTrackPreview() {
  const { isOffsetting } = useSnapshot(tracksSubMenuState);
  const { previewTracks } = useSnapshot(offsetTrackState, { sync: true });

  if (!isOffsetting || previewTracks.length === 0) return null;

  return <>
    {previewTracks.map((track, index) => {
      // SerializableTrackをTrackに変換
      const serTrack = track as SerializableTransitionCurve;
      const isTransition = serTrack.endPosition !== undefined;
      const convertedTrack: Track = {
        ...track,
        ...(isTransition ? {
          endPosition: new THREE.Vector3(...serTrack.endPosition),
          transitionCurves: serTrack.transitionCurves.map(s => ({
            ...s,
            position: new THREE.Vector3(...s.position),
          })),
          curveDirection: serTrack.curveDirection,
        } : {}),
        position: new THREE.Vector3(...track.position),
        trackModels: [...track.trackModels],
        idOfTrackOrSwitchConnectedFromStart: "",
        idOfTrackOrSwitchConnectedFromEnd: "",
        connectedFromStartIsTrack: true,
        connectedFromEndIsTrack: true,
        connectedFromStartIsToEnd: false,
        connectedFromEndIsToEnd: false,
      };

      const { length, trackModels, radius } = track;
      const { lengthOfPoints } = getLengthOfPoints(convertedTrack);
      const points = lengthOfPoints.map(length => getPosition(convertedTrack, length));

      // NaNチェック
      if (points.some(p => isNaN(p.x) || isNaN(p.y) || isNaN(p.z))) {
        return null;
      }

      let cantList: number[] = [];
      for (let i = 1; i < lengthOfPoints.length; i++)
        cantList.push(getCant(convertedTrack, (i - 0.5) * length / (lengthOfPoints.length - 1)));

      return <Fragment key={index}>
        {points.map((_, pointIndex) => {
          if (pointIndex === 0) return null;

          return <Fragment key={pointIndex}>
            {trackModels.map((trackModel, modelIndex) => {
              if (
                trackModel.interval !== 0
                || lengthOfPoints[pointIndex] < trackModel.start
                || trackModel.end !== -1 && trackModel.end < lengthOfPoints[pointIndex - 1]
              ) return;

              return <TrackModel
                key={modelIndex}
                track={convertedTrack}
                from={Math.max(lengthOfPoints[pointIndex - 1], trackModel.start)}
                to={Math.min(lengthOfPoints[pointIndex], trackModel.end === -1 ? track.length : trackModel.end)}
                isInclined={trackModel.isInclined}
                tilt={trackModel.isTilting ? cantList[pointIndex - 1] : 0}
                modelPath={trackModel.modelPath}
                minDistance={trackModel.minDistance}
                maxDistance={trackModel.maxDistance}
                isRail={true}
                color="#00f"
              />;
            })}
          </Fragment>;
        })}
        {trackModels.map((trackModel, modelIndex) => {
          if (trackModel.start === trackModel.end)
            return <TrackModel
              key={modelIndex}
              track={convertedTrack}
              from={trackModel.start}
              to={trackModel.start + trackModel.span}
              isInclined={trackModel.isInclined}
              tilt={trackModel.isTilting ? getCant(convertedTrack, trackModel.start) : 0}
              modelPath={trackModel.modelPath}
              minDistance={trackModel.minDistance}
              maxDistance={trackModel.maxDistance}
              color="#00f"
            />;

          if (trackModel.interval === 0) return;

          const modelLength = (trackModel.end === -1 ? track.length : trackModel.end) - trackModel.start;
          const modelCount = Math.round(modelLength / trackModel.interval);

          return <Fragment key={modelIndex}>
            {[...Array(modelCount)].map((_, index) =>
              <TrackModel
                key={index}
                track={convertedTrack}
                from={trackModel.start + modelLength * index / modelCount}
                to={
                  trackModel.span === 0
                    ? trackModel.start + modelLength * index / modelCount
                    : trackModel.span === -1
                      ? trackModel.start + modelLength * (index + 1) / modelCount
                      : trackModel.start + modelLength * index / modelCount + trackModel.span
                }
                isInclined={trackModel.isInclined}
                tilt={trackModel.isTilting ? getCant(convertedTrack, modelLength * (index - 0.5) / modelCount) : 0}
                modelPath={trackModel.modelPath}
                minDistance={trackModel.minDistance}
                maxDistance={trackModel.maxDistance}
                color="#00f"
              />
            )}
          </Fragment>;
        })}
        <TrackLine
          points={points}
          color="#00f"
        />
      </Fragment>;
    })}
  </>;
}

function SwitchPlacementPreview() {
  const { isPlacing, previewTracks } = useSnapshot(switchPlacementState);

  if (!isPlacing || previewTracks.length === 0) return null;

  return <>
    {previewTracks.map((track, index) => {
      const serTrack = track as SerializableTransitionCurve;
      const isTransition = serTrack.endPosition !== undefined;
      const convertedTrack: Track = {
        ...track,
        ...(isTransition ? {
          endPosition: new THREE.Vector3(...serTrack.endPosition),
          transitionCurves: serTrack.transitionCurves.map(s => ({
            ...s,
            position: new THREE.Vector3(...s.position),
          })),
          curveDirection: serTrack.curveDirection,
        } : {}),
        position: new THREE.Vector3(...track.position),
        trackModels: [...track.trackModels],
        idOfTrackOrSwitchConnectedFromStart: "",
        idOfTrackOrSwitchConnectedFromEnd: "",
        connectedFromStartIsTrack: true,
        connectedFromEndIsTrack: true,
        connectedFromStartIsToEnd: false,
        connectedFromEndIsToEnd: false,
      };

      const { length } = track;
      const { lengthOfPoints } = getLengthOfPoints(convertedTrack);
      const points = lengthOfPoints.map(length => getPosition(convertedTrack, length));

      if (points.some(p => isNaN(p.x) || isNaN(p.y) || isNaN(p.z))) {
        return null;
      }

      // 分岐側(index=2)は黄色、本線は水色
      const color = index === 2 ? "#ff0" : "#0ff";

      return <TrackLine
        key={index}
        points={points}
        color={color}
      />;
    })}
  </>;
}

function PointingOnTrack() {
  const { pointingOnTrack } = useSnapshot(tracksState);
  const tracks = useStoreData("tracks");

  if (!pointingOnTrack) return null;

  return <PointingOnTrackMesh position={getPosition(tracks[pointingOnTrack.trackId], pointingOnTrack.length)} />;
}

function PointingOnTrackDiagramSectionRoute() {
  const tracks = useStoreData("tracks");
  const { sections, selectingDiagramSectionIndex, selectingRouteIndex } = useSnapshot(diagramsTabPanelState);

  if (!sections || selectingDiagramSectionIndex < 0 || selectingRouteIndex < 0) return null;

  const trackRoute = sections[selectingDiagramSectionIndex].routes[selectingRouteIndex];
  if (!trackRoute.trackIds.length) return null;

  return <PointingOnTrackMesh position={getPosition(tracks[trackRoute.trackIds[0]], trackRoute.stopOffset)} />;
}

function PointingOnTrackMesh({ position }: { position: THREE.Vector3 }) {
  return <mesh position={position}>
    <sphereGeometry />
    <meshBasicMaterial color={"#f00"} />
  </mesh>;
}

type SwitchConnection = {
  switchId: string;
  isConnectedToEnd: boolean;
  isCurrent: boolean;
};

type TrackLineMeta = {
  trackId: string;
  track: Track;
  isHoverable: boolean;
  isPointableOnTrack: boolean;
  isSelectable: boolean;
  T: boolean;
  D: boolean;
  switchConnection?: SwitchConnection;
};

export default function Tracks() {
  // サーバ�E接続時にセーブデータを即時反映するために、�E割代入でチE�Eタを参照する
  const tracks = useStoreData("tracks");
  const switches = useStoreData("switches");
  const { selectedTab } = useSnapshot(guiState);
  const {
    isAddingCurve,
    isEditingModels,
    tracksIsEditing,
    editingTrackIds,
    isOffsetting,
    showTrackTypes,
    trackShapeColors,
    showShortTracks,
    shortTrackThreshold,
  } = useSnapshot(tracksSubMenuState);
  const {
    editingTrainFormatId,
    isAddingTrainFormat,
    isAddingTrain,
    pointOnTrack: pointOnTrackOfTrainsTab,
  } = useSnapshot(trainsTabPanelState);
  const {
    editingSectionsInDiagramId,
    selectingDiagramSectionIndex,
    sections,
    selectingRouteIndex,
    tracksIsEditing: diagramTracksIsEditing,
  } = useSnapshot(diagramsTabPanelState);
  const { focusedNextTrackIndex, nextTrackIds } = useSnapshot(editTracksInDiagramState);
  const { isPlacing: isSwitchPlacing, mainTrackId } = useSnapshot(switchPlacementState);
  const {
    isEditingZone: constructionEditing,
    selectedZoneId: constructionEditingZoneId,
    isEditingTunnel: tunnelEditing,
    selectedTunnelId: tunnelEditingId,
  } = useSnapshot(constructionState);
  const {
    gradientPoints: verticalGradientPoints,
    trackIds: verticalCurveTrackIds,
    isEditing: isEditingVerticalCurve,
  } = useSnapshot(verticalCurveEditState, { sync: true });
  const constructionZones = useStoreData("constructionZones");
  const tunnels = useStoreData("tunnels");
  const { showTrackModels } = useSceneVisibility();
  const [cullState, setCullState] = useState<{
    initialized: boolean;
    nearTrackIds: { [trackId: string]: true };
    visibleTrackIds: { [trackId: string]: true };
  }>({ initialized: false, nearTrackIds: {}, visibleTrackIds: {} });
  const cullInitializedRef = useRef(false);
  const cullNearTrackIdsRef = useRef<{ [trackId: string]: true }>({});
  const cullVisibleTrackIdsRef = useRef<{ [trackId: string]: true }>({});
  const lastCullTrackSignatureRef = useRef('');
  const trackCullSignature = useMemo(() => Object.entries(tracks).map(([trackId, rawTrack]) => {
    const track = rawTrack as Track;
    return `${trackId}:${track.position.x.toFixed(1)}:${track.position.z.toFixed(1)}:${track.length.toFixed(1)}:${track.radius.toFixed(1)}`;
  }).join('|'), [tracks]);
  const {
    hoveredTracks,
    pointingOnTrack,
    selectedTrackIds,
  } = useSnapshot(tracksState);

  const hoveredTrackId = hoveredTracks.length === 1 ? hoveredTracks[0] : undefined;
  const hoveredTrack = hoveredTrackId ? tracks[hoveredTrackId] as Track | undefined : undefined;
  const switchMergingTrackIds = useMemo(() => {
    const map = new Map<string, string[]>();
    Object.entries(tracks).forEach(([trackId, rawTrack]) => {
      const track = rawTrack as Track;
      const endpoints: [string, boolean][] = [
        [track.idOfTrackOrSwitchConnectedFromStart, track.connectedFromStartIsTrack],
        [track.idOfTrackOrSwitchConnectedFromEnd, track.connectedFromEndIsTrack],
      ];
      endpoints.forEach(([target, isTrack]) => {
        if (!target || isTrack) return;
        const trackSwitch = switches[target];
        if (!trackSwitch || trackSwitch.connectedTrackIds.includes(trackId)) return;
        const list = map.get(target);
        if (list) {
          if (!list.includes(trackId)) list.push(trackId);
        } else {
          map.set(target, [trackId]);
        }
      });
    });
    return map;
  }, [tracks, switches]);
  const pointingTrackId = pointingOnTrack?.trackId;
  const hoverConnectedTrackIds = useMemo(() => {
    const result = new Set<string>();
    if (!hoveredTrack || !hoveredTrackId) return result;
    const addConnection = (trackOrSwitchId: string | undefined, isTrack: boolean | undefined) => {
      if (!trackOrSwitchId) return;
      if (isTrack) {
        result.add(trackOrSwitchId);
      } else {
        const trackSwitch = switches[trackOrSwitchId];
        if (!trackSwitch) return;
        if (trackSwitch.connectedTrackIds.includes(hoveredTrackId)) {
          switchMergingTrackIds.get(trackOrSwitchId)?.forEach(id => result.add(id));
        } else {
          trackSwitch.connectedTrackIds.forEach(id => result.add(id));
        }
      }
    };
    addConnection(
      hoveredTrack.idOfTrackOrSwitchConnectedFromStart,
      hoveredTrack.connectedFromStartIsTrack,
    );
    addConnection(
      hoveredTrack.idOfTrackOrSwitchConnectedFromEnd,
      hoveredTrack.connectedFromEndIsTrack,
    );
    return result;
  }, [hoveredTrack, hoveredTrackId, switches, switchMergingTrackIds]);
  const hoveredBatchTrackIdsRef = useRef<Set<string>>(new Set());
  const { camera } = useThree();
  const lastDistanceCheck = useRef(-Infinity);
  const lastCullPositions = useRef<{ camera: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const tabMode = selectedTab === "tracks"
    || selectedTab === "switches"
    || selectedTab === "trains"
    || selectedTab === "diagrams"
    ? selectedTab
    : "other";

  // カメラから遠ぁE��道の3DモチE��を非表示にする
  useFrame(({ clock }) => {
    const tracksChanged = lastCullTrackSignatureRef.current !== trackCullSignature;
    // カメラ移動中は可視範囲の再計算とバッチ再構築を遅延し、停止後にまとめて更新する
    if (!tracksChanged && isCameraMoving()) return;
    const checkByTime = clock.elapsedTime - lastDistanceCheck.current >= 0.5;
    if (!tracksChanged && !checkByTime) return;
    if (checkByTime) lastDistanceCheck.current = clock.elapsedTime;

    const focus = cameraControlsState.target;
    const previousPositions = lastCullPositions.current;
    if (
      !tracksChanged
      && cullInitializedRef.current
      && previousPositions
      && Math.hypot(
        camera.position.x - previousPositions.camera.x,
        camera.position.z - previousPositions.camera.z,
      ) < 10
      && Math.hypot(
        focus.x - previousPositions.target.x,
        focus.z - previousPositions.target.z,
      ) < 10
    ) return;
    lastCullTrackSignatureRef.current = trackCullSignature;
    lastCullPositions.current = {
      camera: new THREE.Vector3(camera.position.x, 0, camera.position.z),
      target: new THREE.Vector3(focus.x, 0, focus.z),
    };

    measurePerformance("Track culling", () => {
      const nextNearTrackIds: { [trackId: string]: true } = {};
      const nextVisibleTrackIds: { [trackId: string]: true } = {};
      const trackIds = Object.keys(store.data.tracks);

      for (const trackId of trackIds) {
        const distance = getDistanceToTrack(camera.position, store.data.tracks[trackId], focus);
        if (distance <= TRACK_MODEL_VISIBLE_DISTANCE)
          nextNearTrackIds[trackId] = true;
        if (distance <= TRACK_LINE_VISIBLE_DISTANCE)
          nextVisibleTrackIds[trackId] = true;
      }

      const previousNearTrackIds = cullNearTrackIdsRef.current;
      const previousNearKeys = Object.keys(previousNearTrackIds);
      const nextNearKeys = Object.keys(nextNearTrackIds);
      const previousVisibleTrackIds = cullVisibleTrackIdsRef.current;
      const previousVisibleKeys = Object.keys(previousVisibleTrackIds);
      const nextVisibleKeys = Object.keys(nextVisibleTrackIds);
      const changed = !cullInitializedRef.current
        || previousNearKeys.length !== nextNearKeys.length
        || nextNearKeys.some(trackId => !previousNearTrackIds[trackId])
        || previousVisibleKeys.length !== nextVisibleKeys.length
        || nextVisibleKeys.some(trackId => !previousVisibleTrackIds[trackId]);

      cullInitializedRef.current = true;
      cullNearTrackIdsRef.current = nextNearTrackIds;
      cullVisibleTrackIdsRef.current = nextVisibleTrackIds;
      if (changed) {
        setCullState({
          initialized: true,
          nearTrackIds: nextNearTrackIds,
          visibleTrackIds: nextVisibleTrackIds,
        });
      }
    });
  });

  const forceVisibleTrackIds = useMemo(() => new Set<string>([
    ...selectedTrackIds,
    ...hoveredTracks,
    ...editingTrackIds,
    ...(pointingTrackId ? [pointingTrackId] : []),
  ]), [selectedTrackIds, hoveredTracks, editingTrackIds, pointingTrackId]);

  const switchConnectionsByTrack = useMemo(() => {
    const result = new Map<string, SwitchConnection[]>();
    if (selectedTab === "switches") {
      Object.entries(switches).forEach(([switchId, railroadSwitch]) => {
        railroadSwitch.connectedTrackIds.forEach((trackId, index) => {
          const connection: SwitchConnection = {
            switchId,
            isConnectedToEnd: railroadSwitch.isConnectedToEnd[index],
            isCurrent: index === railroadSwitch.currentConnected,
          };
          const connections = result.get(trackId);
          if (connections) connections.push(connection);
          else result.set(trackId, [connection]);
        });
      });
    }
    return result;
  }, [selectedTab, switches]);

  const renderedTrackIds = useMemo(() => Object.keys(tracks).filter(trackId => {
    if (forceVisibleTrackIds.has(trackId)) return true;
    if (!cullState.initialized) return false;
    if (selectedTab === "switches") {
      return cullState.nearTrackIds[trackId] === true
        && (switchConnectionsByTrack.has(trackId) || showTrackModels);
    }
    return cullState.visibleTrackIds[trackId] === true;
  }), [
    tracks,
    forceVisibleTrackIds,
    cullState,
    selectedTab,
    switchConnectionsByTrack,
    showTrackModels,
  ]);

  const visualBatch = useMemo(() => measurePerformance("Tracks visual batch", () => {
  const trackLinePoints: THREE.Vector3[] = [];
  const trackLineColors: THREE.Color[] = [];
  const trackHighlightPoints: THREE.Vector3[] = [];
  const trackHighlightColors: THREE.Color[] = [];
  const trackLineMetas: TrackLineMeta[] = [];
  const batchedModelInstances: BatchedTrackModelInstance[] = [];
  const lodModelItems: {
    track: Track;
    placement: TrackModelPlacement;
    previewGradients?: { [key: number]: number };
  }[] = [];
  const colorContext: TrackColorContext = {
    isAddingCurve,
    isEditingModels,
    tracksIsEditing,
    editingTrackIds,
    isOffsetting,
    showTrackTypes,
    trackShapeColors,
    showShortTracks,
    shortTrackThreshold,
    sections,
    selectingDiagramSectionIndex,
    selectingRouteIndex,
    diagramTracksIsEditing,
    focusedNextTrackIndex,
    nextTrackIds,
    tracks,
    isSwitchPlacing,
    mainTrackId,
    constructionEditing,
    constructionEditingZoneId,
    constructionZones,
    tunnelEditing,
    tunnelEditingId,
    tunnels,
  };

  const appendLineSegment = (
    start: THREE.Vector3,
    end: THREE.Vector3,
    color: string,
    meta: TrackLineMeta,
  ) => {
    trackLinePoints.push(start, end);
    const lineColor = new THREE.Color(color);
    trackLineColors.push(lineColor, lineColor);
    trackLineMetas.push(meta);
  };

  const appendHighlightSegment = (
    start: THREE.Vector3,
    end: THREE.Vector3,
    color: string,
  ) => {
    trackHighlightPoints.push(start, end);
    const lineColor = new THREE.Color(color);
    trackHighlightColors.push(lineColor, lineColor);
  };

  const appendModelPlacements = (
    track: Track,
    lengthOfPoints: readonly number[],
    cantList: readonly number[],
    previewGradients: { [key: number]: number } | undefined,
    color: string | undefined,
    switchMode = false,
  ) => {
    collectTrackModelPlacements(
      track,
      lengthOfPoints,
      cantList,
      color,
      switchMode,
    ).forEach(placement => {
      if (placement.minDistance === 0 && placement.maxDistance === 0) {
        batchedModelInstances.push({
          modelPath: placement.modelPath,
          matrix: createTrackModelMatrix(track, placement, previewGradients),
          color: placement.color,
        });
      } else {
        lodModelItems.push({ track, placement, previewGradients });
      }
    });
  };

  renderedTrackIds.forEach(trackId => {
    const track = tracks[trackId] as Track | undefined;
    if (!track) return;

    if (selectedTab === "switches") {
      const connections = switchConnectionsByTrack.get(trackId) ?? [];
      const isTrackModelVisible = showTrackModels
        && cullState.initialized
        && cullState.nearTrackIds[trackId] === true;
      if (!connections.length && !isTrackModelVisible) return;

      const { lengthOfPoints, previewGradients } = getLengthOfPoints(track, true);
      const points = lengthOfPoints.map(length =>
        getPosition(track, length, previewGradients)
      );
      if (points.length < 2) return;

      const cantList: number[] = [];
      if (isTrackModelVisible) {
        for (let index = 1; index < lengthOfPoints.length; index++)
          cantList.push(getCant(track, (index - 0.5) * track.length / (lengthOfPoints.length - 1)));
        appendModelPlacements(track, lengthOfPoints, cantList, previewGradients, undefined, true);
      }

      if (!connections.length) return;
      const startConnection = connections.find(connection => !connection.isConnectedToEnd);
      const endConnection = connections.find(connection => connection.isConnectedToEnd);
      const colorStart = startConnection
        ? (startConnection.isCurrent ? "#0f0" : "#f00")
        : undefined;
      const colorEnd = endConnection
        ? (endConnection.isCurrent ? "#0f0" : "#f00")
        : undefined;
      const splitIndex = Math.floor(points.length / 2);
      for (let index = 0; index < points.length - 1; index++) {
        const isStart = index < splitIndex;
        appendLineSegment(
          points[index],
          points[index + 1],
          (isStart ? colorStart : colorEnd) ?? "#000",
          {
            trackId,
            track,
            isHoverable: false,
            isPointableOnTrack: false,
            isSelectable: false,
            T: false,
            D: false,
            switchConnection: isStart ? startConnection : endConnection,
          },
        );
      }
      return;
    }

    const isTrackModelVisible = showTrackModels
      && cullState.initialized
      && cullState.nearTrackIds[trackId] === true;
    const isHoveredTrack = hoveredTracks.includes(trackId);
    const isPointingTrack = pointingTrackId === trackId;
    const isSelectedTrack = selectedTrackIds.includes(trackId);
    const hasSelectedTracks = selectedTrackIds.length > 0;
    const isHoverConnectedTrack = hoverConnectedTrackIds.has(trackId);
    const trackT = tabMode === "trains"
      && Boolean(isAddingTrainFormat || editingTrainFormatId || isAddingTrain)
      && !pointOnTrackOfTrainsTab;
    const trackD = tabMode === "diagrams"
      && Boolean(editingSectionsInDiagramId)
      && 0 <= selectingDiagramSectionIndex;
    const eventIsEnable = tabMode === "tracks"
      || tabMode === "switches"
      || trackT
      || trackD
      || tracksIsEditing
      || isOffsetting
      || constructionEditing
      || tunnelEditing;
    const isSelectable = (tabMode === "tracks"
      && !isAddingCurve
      && !tracksIsEditing
      && !isOffsetting)
      || (tabMode === "switches" && isSwitchPlacing)
      || constructionEditing
      || tunnelEditing;
    let isHoverable = isSelectable;
    let isPointableOnTrack = trackT || (tabMode === "switches" && isSwitchPlacing);

    if (tracksIsEditing) {
      if (!editingTrackIds.length) {
        isHoverable = true;
        isPointableOnTrack = true;
      } else {
        const lastTrackId = editingTrackIds[editingTrackIds.length - 1];
        const connectedTracks = getConnectedTracks(
          store.data.tracks[lastTrackId],
          [...editingTrackIds],
        );
        if (connectedTracks.includes(trackId)) {
          isHoverable = true;
          isPointableOnTrack = true;
        }
      }
    }
    if (isOffsetting) {
      if (!editingTrackIds.length) {
        isHoverable = true;
        isPointableOnTrack = true;
      } else {
        const lastTrackId = editingTrackIds[editingTrackIds.length - 1];
        const connectedTracks = getConnectedTracks(
          store.data.tracks[lastTrackId],
          [...editingTrackIds],
        );
        if (connectedTracks.includes(trackId)) {
          isHoverable = true;
          isPointableOnTrack = true;
        }
      }
    }
    if (trackD && sections && 0 <= selectingRouteIndex) {
      const trackRoute = sections[selectingDiagramSectionIndex]?.routes[selectingRouteIndex];
      if (trackRoute) {
        if (diagramTracksIsEditing) {
          if (!trackRoute.trackIds.length) {
            isHoverable = true;
            isPointableOnTrack = true;
          }
        } else if (trackId === trackRoute.trackIds[trackRoute.trackIds.length - 1])
          isPointableOnTrack = true;
      }
    }

    const needsGeometry = isTrackModelVisible || eventIsEnable;
    if (!needsGeometry) return;
    const geometryData = getLengthOfPoints(
      track,
      false,
      trackId,
      verticalGradientPoints,
      verticalCurveTrackIds,
      isEditingVerticalCurve,
      editingTrackIds,
    );
    const { lengthOfPoints, previewGradients } = geometryData;
    const points = lengthOfPoints.map(length =>
      getPosition(track, length, previewGradients)
    );
    if (points.length < 2) return;
    const cantList: number[] = [];
    for (let index = 1; index < lengthOfPoints.length; index++)
      cantList.push(getCant(track, (index - 0.5) * track.length / (lengthOfPoints.length - 1)));
    const shapeColorMode = selectedTab === "tracks"
      && showTrackTypes
      && !isEditingModels
      && !tracksIsEditing
      && !isOffsetting;
    const shapeColor = shapeColorMode
      ? getTrackShapeColor(track, trackShapeColors)
      : undefined;
    const color = shapeColor ?? getTrackColorOnTrackMode(colorContext, trackId, tabMode, {
      isHoveredTrack,
      isPointingTrack,
      isSelectedTrack,
      hasSelectedTracks,
      isHoverConnectedTrack,
    });
    const highlightColor = shapeColor !== undefined
      ? getTrackColorOnTrackMode(
        { ...colorContext, showTrackTypes: false },
        trackId,
        tabMode,
        {
          isHoveredTrack,
          isPointingTrack,
          isSelectedTrack,
          hasSelectedTracks,
          isHoverConnectedTrack,
        },
      )
      : undefined;

    if (eventIsEnable) {
      for (let index = 0; index < points.length - 1; index++) {
        appendLineSegment(points[index], points[index + 1], color ?? "#000", {
          trackId,
          track,
          isHoverable,
          isPointableOnTrack,
          isSelectable,
          T: trackT,
          D: trackD,
        });
        if (highlightColor && highlightColor !== shapeColor) {
          appendHighlightSegment(
            points[index],
            points[index + 1],
            highlightColor,
          );
        }
      }
    }
    if (isTrackModelVisible) {
      appendModelPlacements(track, lengthOfPoints, cantList, previewGradients, color);
    }
  });
  return {
    trackLinePoints,
    trackLineColors,
    trackHighlightPoints,
    trackHighlightColors,
    trackLineMetas,
    batchedModelInstances,
    lodModelItems,
  };
  }), [
    renderedTrackIds,
    tracks,
    selectedTab,
    cullState,
    showTrackModels,
    tabMode,
    isAddingCurve,
    isEditingModels,
    tracksIsEditing,
    editingTrackIds,
    isOffsetting,
    showTrackTypes,
    trackShapeColors,
    showShortTracks,
    shortTrackThreshold,
    isAddingTrainFormat,
    editingTrainFormatId,
    isAddingTrain,
    pointOnTrackOfTrainsTab,
    editingSectionsInDiagramId,
    selectingDiagramSectionIndex,
    sections,
    selectingRouteIndex,
    diagramTracksIsEditing,
    focusedNextTrackIndex,
    nextTrackIds,
    isSwitchPlacing,
    mainTrackId,
    constructionEditing,
    constructionEditingZoneId,
    constructionZones,
    tunnelEditing,
    tunnelEditingId,
    tunnels,
    verticalGradientPoints,
    verticalCurveTrackIds,
    isEditingVerticalCurve,
    hoveredTracks,
    pointingTrackId,
    selectedTrackIds,
    hoverConnectedTrackIds,
    switchConnectionsByTrack,
  ]);
  const {
    trackLinePoints,
    trackLineColors,
    trackHighlightPoints,
    trackHighlightColors,
    trackLineMetas,
    batchedModelInstances,
    lodModelItems,
  } = visualBatch;

  const removeHoveredTrack = (trackId: string) => {
    const index = tracksState.hoveredTracks.findIndex(value => value === trackId);
    if (0 <= index) tracksState.hoveredTracks.splice(index, 1);
  };

  const findLineHit = (event: {
    intersections: THREE.Intersection[];
    object: THREE.Object3D;
  }) => {
    for (const intersection of event.intersections) {
      if (intersection.object !== event.object) continue;
      if (typeof intersection.faceIndex !== "number") continue;
      const meta = trackLineMetas[intersection.faceIndex];
      if (meta) return { meta, intersection };
    }
    return undefined;
  };

  const updateLinePointer = (event: ThreeEvent<PointerEvent>) => {
    const hit = findLineHit(event);
    if (!hit) return;
    const { meta, intersection } = hit;
    if (selectedTab === "switches") {
      if (meta.switchConnection)
        tracksState.hoveredSwitch = meta.switchConnection.switchId;
      else if (tracksState.hoveredSwitch)
        tracksState.hoveredSwitch = "";
      return;
    }

    const previous = hoveredBatchTrackIdsRef.current;
    previous.forEach(id => {
      if (id !== meta.trackId) removeHoveredTrack(id);
    });
    if (meta.isHoverable) {
      if (!tracksState.hoveredTracks.includes(meta.trackId))
        tracksState.hoveredTracks.push(meta.trackId);
      hoveredBatchTrackIdsRef.current = new Set([meta.trackId]);
    } else {
      if (previous.has(meta.trackId)) removeHoveredTrack(meta.trackId);
      hoveredBatchTrackIdsRef.current = new Set();
    }
    if (meta.isPointableOnTrack) {
      tracksState.pointingOnTrack = {
        trackId: meta.trackId,
        length: Math.min(
          meta.track.length,
          Math.max(0, getLength(intersection.point, meta.track)),
        ),
      };
    } else if (tracksState.pointingOnTrack) {
      tracksState.pointingOnTrack = undefined;
    }
  };

  const handleLinePointerOut = () => {
    hoveredBatchTrackIdsRef.current.forEach(removeHoveredTrack);
    hoveredBatchTrackIdsRef.current.clear();
    if (selectedTab === "switches") {
      tracksState.hoveredSwitch = "";
      return;
    }
    tracksState.pointingOnTrack = undefined;
  };

  const handleSwitchClick = (connection: SwitchConnection | undefined) => {
    if (!connection) return;
    const railroadSwitch = store.data.switches[connection.switchId];
    if (!railroadSwitch) return;
    let newCurrentConnected = railroadSwitch.currentConnected + 1;
    if (railroadSwitch.connectedTrackIds.length <= newCurrentConnected)
      newCurrentConnected = -1;
    send(socket, MessageCode.FROM_CLIENT_SWITCH_TRACK, [
      connection.switchId,
      newCurrentConnected,
    ]);
  };

  const handleTrackClick = (meta: TrackLineMeta) => {
    const trackId = meta.trackId;
    if (constructionEditing && constructionEditingZoneId) {
      const zone = store.data.constructionZones[constructionEditingZoneId];
      if (!zone) return;
      const isFirstAssignment = !zone.trackId;
      const assignedTrack = store.data.tracks[trackId];
      const nextZone = isFirstAssignment && assignedTrack
        ? { ...zone, trackId, startLength: 0, endLength: assignedTrack.length }
        : { ...zone, trackId };
      store.data.constructionZones[constructionEditingZoneId] = nextZone;
      if (socket && socket.readyState === WebSocket.OPEN)
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [
          ["constructionZones", nextZone.id],
          nextZone,
        ]);
      return;
    }

    if (tunnelEditing && tunnelEditingId) {
      const tunnel = store.data.tunnels[tunnelEditingId];
      if (!tunnel) return;
      const isFirstAssignment = !tunnel.trackId;
      const assignedTrack = store.data.tracks[trackId];
      const nextTunnel = isFirstAssignment && assignedTrack
        ? { ...tunnel, trackId, startLength: 0, endLength: assignedTrack.length }
        : { ...tunnel, trackId };
      store.data.tunnels[tunnelEditingId] = nextTunnel;
      if (socket && socket.readyState === WebSocket.OPEN)
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [
          ["tunnels", nextTunnel.id],
          nextTunnel,
        ]);
      return;
    }

    if (meta.isSelectable) {
      const index = tracksState.selectedTrackIds.findIndex(value => value === trackId);
      if (0 <= index) tracksState.selectedTrackIds.splice(index, 1);
      else tracksState.selectedTrackIds.push(trackId);
    }

    if (selectedTab === "switches" && isSwitchPlacing) {
      if (!tracksState.pointingOnTrack || trackId !== tracksState.pointingOnTrack.trackId)
        return;
      switchPlacementState.mainTrackId = trackId;
      switchPlacementState.mainTrackLength = tracksState.pointingOnTrack.length;
      return;
    }

    if (meta.T) {
      if (!tracksState.pointingOnTrack || trackId !== tracksState.pointingOnTrack.trackId)
        return;
      trainsTabPanelState.pointOnTrack = tracksState.pointingOnTrack;
      tracksState.pointingOnTrack = undefined;
    }

    if (tracksIsEditing) {
      if (!tracksState.pointingOnTrack || trackId !== tracksState.pointingOnTrack.trackId)
        return;
      if (!editingTrackIds.length) {
        tracksSubMenuState.editingTrackIds = [trackId];
      } else {
        const lastTrackId = editingTrackIds[editingTrackIds.length - 1];
        const connectedTracks = getConnectedTracks(
          store.data.tracks[lastTrackId],
          [...editingTrackIds],
        );
        if (connectedTracks.includes(trackId))
          tracksSubMenuState.editingTrackIds = [...editingTrackIds, trackId];
      }
      if (editingTrackIds.length) {
        const lastTrackId = editingTrackIds[editingTrackIds.length - 1];
        const track = store.data.tracks[lastTrackId];
        editTracksInDiagramState.nextTrackIds = getConnectedTracks(
          track,
          [...editingTrackIds],
        );
        if (
          editTracksInDiagramState.focusedNextTrackIndex === -1
          || editTracksInDiagramState.nextTrackIds.length
            <= editTracksInDiagramState.focusedNextTrackIndex
        )
          editTracksInDiagramState.focusedNextTrackIndex = 0;
      }
      return;
    }

    if (isOffsetting) {
      if (!tracksState.pointingOnTrack || trackId !== tracksState.pointingOnTrack.trackId)
        return;
      if (!editingTrackIds.length) {
        tracksSubMenuState.editingTrackIds = [trackId];
      } else {
        const lastTrackId = editingTrackIds[editingTrackIds.length - 1];
        const connectedTracks = getConnectedTracks(
          store.data.tracks[lastTrackId],
          [...editingTrackIds],
        );
        if (connectedTracks.includes(trackId))
          tracksSubMenuState.editingTrackIds = [...editingTrackIds, trackId];
      }
      if (editingTrackIds.length) {
        const lastTrackId = editingTrackIds[editingTrackIds.length - 1];
        const track = store.data.tracks[lastTrackId];
        editTracksInDiagramState.nextTrackIds = getConnectedTracks(
          track,
          [...editingTrackIds],
        );
        if (
          editTracksInDiagramState.focusedNextTrackIndex === -1
          || editTracksInDiagramState.nextTrackIds.length
            <= editTracksInDiagramState.focusedNextTrackIndex
        )
          editTracksInDiagramState.focusedNextTrackIndex = 0;
      }
      return;
    }

    if (meta.D) {
      if (!diagramsTabPanelState.sections || diagramsTabPanelState.selectingRouteIndex < 0)
        return;
      const trackRoute = diagramsTabPanelState.sections[
        diagramsTabPanelState.selectingDiagramSectionIndex
      ].routes[diagramsTabPanelState.selectingRouteIndex];
      if (diagramsTabPanelState.tracksIsEditing) {
        if (!tracksState.pointingOnTrack || trackId !== tracksState.pointingOnTrack.trackId)
          return;
        trackRoute.trackIds.push(tracksState.pointingOnTrack.trackId);
        trackRoute.stopOffset = tracksState.pointingOnTrack.length;
        onUpdateTrackList();
        return;
      }
      if (
        !tracksState.pointingOnTrack
        || trackId !== tracksState.pointingOnTrack.trackId
        || trackId !== trackRoute.trackIds[trackRoute.trackIds.length - 1]
      ) return;
      trackRoute.stopOffset = tracksState.pointingOnTrack.length;
    }
  };

  const handleLineClick = (event: ThreeEvent<MouseEvent>) => {
    const hit = findLineHit(event);
    if (!hit) return;
    if (selectedTab === "switches") {
      handleSwitchClick(hit.meta.switchConnection);
      return;
    }
    handleTrackClick(hit.meta);
  };

  return <>
    <BatchedTrackLines
      points={trackLinePoints}
      colors={trackLineColors}
      highlightPoints={trackHighlightPoints}
      highlightColors={trackHighlightColors}
      lineWidth={trackHighlightPoints.length ? 2 : 1}
      onPointerOver={updateLinePointer}
      onPointerMove={updateLinePointer}
      onPointerOut={handleLinePointerOut}
      onClick={handleLineClick}
    />
    <BatchedTrackModels instances={batchedModelInstances} />
    {lodModelItems.map((item, index) =>
      <TrackModel
        key={`${item.placement.modelPath}-${index}`}
        track={item.track}
        from={item.placement.from}
        to={item.placement.to}
        isInclined={item.placement.isInclined}
        tilt={item.placement.tilt}
        modelPath={item.placement.modelPath}
        minDistance={item.placement.minDistance}
        maxDistance={item.placement.maxDistance}
        isRail={item.placement.isRail}
        color={item.placement.color}
        overrideGradients={item.previewGradients}
      />
    )}
    <AddingTracks />
    <OffsetTrackPreview />
    <SwitchPlacementPreview />
    {!tracksIsEditing && <PointingOnTrack />}
    <PointingOnTrackDiagramSectionRoute />
  </>;
}

function getLengthOfPoints(track: Track, isSwitchMode = false, trackId?: string, previewGradientPoints?: readonly { position: string; gradient: string }[], verticalCurveTrackIds?: readonly string[], isEditingVerticalCurve?: boolean, editingTrackIds?: readonly string[]): { lengthOfPoints: number[], previewGradients: { [key: number]: number } } {
  const { length, radius, beginCant, endCant, gradients } = track;
  
  // If editing vertical curve, use gradientPoints from state for preview
  let previewGradients = gradients;
  if (trackId && previewGradientPoints && verticalCurveTrackIds && isEditingVerticalCurve && editingTrackIds) {
    if (isEditingVerticalCurve && editingTrackIds.includes(trackId) && verticalCurveTrackIds.includes(trackId)) {
      // Sort gradient points by position
      const sortedPoints = previewGradientPoints
        .map(p => ({ position: parseFloat(p.position), gradient: parseFloat(p.gradient) }))
        .filter(p => !isNaN(p.position) && !isNaN(p.gradient))
        .sort((a, b) => a.position - b.position);
      
      // Calculate total length and track lengths
      let totalLength = 0;
      const trackLengths: number[] = [];
      for (const tid of verticalCurveTrackIds) {
        const t = store.data.tracks[tid];
        if (t) {
          trackLengths.push(t.length);
          totalLength += t.length;
        }
      }
      
      // Find the index of current track
      const trackIndex = verticalCurveTrackIds.indexOf(trackId);
      if (trackIndex !== -1) {
        const trackLength = trackLengths[trackIndex];
        let currentLength = 0;
        for (let i = 0; i < trackIndex; i++) {
          currentLength += trackLengths[i];
        }
        const trackStart = currentLength;
        const trackEnd = currentLength + trackLength;
        
        // Find gradient points that fall within this track
        previewGradients = {};
        for (const point of sortedPoints) {
          if (point.position >= trackStart && point.position <= trackEnd) {
            const relativePosition = point.position - trackStart;
            previewGradients[relativePosition] = point.gradient;
          }
        }
        
        // Ensure we have at least the start and end points
        if (Object.keys(previewGradients).length === 0) {
          // Use the gradient from the nearest point
          const startGradient = getGradientAtPosition(sortedPoints, trackStart);
          previewGradients[0] = startGradient;
          previewGradients[trackLength] = startGradient;
        } else {
          // Ensure start point exists
          if (!previewGradients[0]) {
            previewGradients[0] = getGradientAtPosition(sortedPoints, trackStart);
          }
          // Ensure end point exists
          if (!previewGradients[trackLength]) {
            previewGradients[trackLength] = getGradientAtPosition(sortedPoints, trackEnd);
          }
        }
      }
    }
  }

  let lengthOfPoints: number[] = [];
  if ((track as TransitionCurve).endPosition === undefined) {
    if (radius === 0) {
      const g = Object.keys(previewGradients).length;
      if (1 < g) {
        const numberOfPoints = Math.ceil(length / 5); // TODO
        for (let i = 0; i <= numberOfPoints; i++)
          lengthOfPoints.push(length * i / numberOfPoints);
      } else if (beginCant === endCant)
        lengthOfPoints = isSwitchMode ? [0, length / 2, length] : [0, length];
      else {
        // 直線でカントが変化する場合
        const numberOfPoints = isSwitchMode ? 3 : 2;
        for (let i = 0; i <= numberOfPoints; i++)
          lengthOfPoints.push(length * i / numberOfPoints);
      }
    } else {
      const numberOfPointsA = getNumberOfCurvePoints(length, radius);
      for (let i = 0; i <= numberOfPointsA; i++)
        lengthOfPoints.push(length * i / numberOfPointsA);
    }
  } else {
    const { transitionCurves } = track as TransitionCurve;

    let maxCurvature = 0;
    transitionCurves.forEach(transition => {
      const curvature = Math.abs(transition.curvature);
      if (maxCurvature < curvature) maxCurvature = curvature;
    });

    const numberOfPoints = 0 < maxCurvature
      ? Math.min(transitionCurves.length, getNumberOfCurvePoints(length, 1 / maxCurvature))
      : transitionCurves.length;

    for (let i = 0; i < numberOfPoints; i++)
      lengthOfPoints.push(length * i / numberOfPoints);
    lengthOfPoints.push(length);
  }

  return { lengthOfPoints, previewGradients };
}

function getGradientAtPosition(points: { position: number; gradient: number }[], position: number): number {
  if (points.length === 0) return 0;
  
  // Find the point at or before the position
  let beforePoint = points[0];
  let afterPoint = points[points.length - 1];
  
  for (const point of points) {
    if (point.position <= position) {
      beforePoint = point;
    }
    if (point.position >= position) {
      afterPoint = point;
      break;
    }
  }
  
  // If position is before the first point
  if (position < points[0].position) {
    return points[0].gradient;
  }
  
  // If position is after the last point
  if (position > points[points.length - 1].position) {
    return points[points.length - 1].gradient;
  }
  
  // Interpolate between before and after points
  if (beforePoint.position === afterPoint.position) {
    return beforePoint.gradient;
  }
  
  const t = (position - beforePoint.position) / (afterPoint.position - beforePoint.position);
  return beforePoint.gradient + t * (afterPoint.gradient - beforePoint.gradient);
}

type TrackColorContext = {
  isAddingCurve: boolean;
  isEditingModels: boolean;
  tracksIsEditing: boolean;
  editingTrackIds: readonly string[];
  isOffsetting: boolean;
  showTrackTypes: boolean;
  trackShapeColors: TrackShapeColors;
  showShortTracks: boolean;
  shortTrackThreshold: number;
  sections: readonly { routes: readonly { trackIds: readonly string[] }[] }[];
  selectingDiagramSectionIndex: number;
  selectingRouteIndex: number;
  diagramTracksIsEditing: boolean;
  focusedNextTrackIndex: number;
  nextTrackIds: readonly string[];
  tracks: { [trackId: string]: unknown };
  isSwitchPlacing: boolean;
  mainTrackId: string;
  constructionEditing: boolean;
  constructionEditingZoneId: string;
  constructionZones: { [id: string]: { trackId?: string } };
  tunnelEditing: boolean;
  tunnelEditingId: string;
  tunnels: { [id: string]: { trackId?: string } };
};

function getTrackColorOnTrackMode(
  context: TrackColorContext,
  trackId: string,
  selectedTab: string,
  hoverState: {
    isHoveredTrack: boolean;
    isPointingTrack: boolean;
    isSelectedTrack: boolean;
    hasSelectedTracks: boolean;
    isHoverConnectedTrack: boolean;
  },
) {
  const {
    isHoveredTrack,
    isPointingTrack,
    isSelectedTrack,
    hasSelectedTracks,
    isHoverConnectedTrack,
  } = hoverState;
  const {
    isAddingCurve,
    isEditingModels,
    tracksIsEditing,
    editingTrackIds,
    isOffsetting,
    showTrackTypes,
    trackShapeColors,
    showShortTracks,
    shortTrackThreshold,
    sections,
    selectingDiagramSectionIndex,
    selectingRouteIndex,
    diagramTracksIsEditing,
    focusedNextTrackIndex,
    nextTrackIds,
    tracks,
    isSwitchPlacing,
    mainTrackId,
    constructionEditing,
    constructionEditingZoneId,
    constructionZones,
    tunnelEditing,
    tunnelEditingId,
    tunnels,
  } = context;

  if (isAddingCurve) return "#888";

  if (constructionEditing) {
    const editingZone = constructionEditingZoneId
      ? constructionZones[constructionEditingZoneId]
      : undefined;
    if (editingZone && trackId === editingZone.trackId) return "#0ff";
    if (isHoveredTrack || isPointingTrack) return "#ff0";
    return undefined;
  }

  if (tunnelEditing) {
    const editingTunnel = tunnelEditingId ? tunnels[tunnelEditingId] : undefined;
    if (editingTunnel && trackId === editingTunnel.trackId) return "#f90";
    if (isHoveredTrack || isPointingTrack) return "#ff0";
    return undefined;
  }

  if (selectedTab === "switches" && isSwitchPlacing) {
    if (trackId === mainTrackId) return "#f00";
    if (isHoveredTrack || isPointingTrack) return "#ff0";
    return;
  }

  if (tracksIsEditing || isOffsetting) {
    if (editingTrackIds.includes(trackId)) return "#f0f";
    if (nextTrackIds.length) {
      if (0 <= focusedNextTrackIndex
        && trackId === nextTrackIds[focusedNextTrackIndex])
        return "#f00";
      else if (nextTrackIds.includes(trackId))
        return "#ff0";
    }
  }

  if (isHoveredTrack || isPointingTrack) return "#ff0";

  if (selectedTab === "tracks") {
    if (isEditingModels) return;
    if (tracksIsEditing) return;
    if (isSelectedTrack) return "#f00";
    if (isHoverConnectedTrack) return "#00f";
    if (showTrackTypes && !tracksIsEditing && !isOffsetting && !hasSelectedTracks) {
      const track = tracks[trackId];
      if (track) return getTrackShapeColor(track as Track, trackShapeColors);
    }
    if (showShortTracks) {
      const track = tracks[trackId] as Track | undefined;
      if (track && track.length < shortTrackThreshold) return "#f0f";
    }
  } else if (sections.length) {
    const routes = sections[selectingDiagramSectionIndex]?.routes ?? [];
    for (let i = 0; i < routes.length; i++) {
      if (selectingRouteIndex < 0 || i === selectingRouteIndex) {
        const trackRoute = routes[i];
        if (trackRoute.trackIds.includes(trackId)) return "#f0f";
        if (diagramTracksIsEditing) {
          if (nextTrackIds.length) {
            if (0 <= focusedNextTrackIndex
              && trackId === nextTrackIds[focusedNextTrackIndex])
              return "#f00";
            else if (nextTrackIds.includes(trackId))
              return "#ff0";
          }
        } else if (trackId === trackRoute.trackIds[trackRoute.trackIds.length - 1])
          return "#f00";
      }
    }
  }
}
