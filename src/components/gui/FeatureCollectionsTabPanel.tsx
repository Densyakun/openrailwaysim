import { useState } from 'react';
import * as THREE from 'three';
import { v4 as uuidv4 } from 'uuid';
import { proxy, useSnapshot } from 'valtio';
import { Button, ButtonGroup, IconButton, Paper, Stack, TextField, Tooltip } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ApartmentIcon from '@mui/icons-material/Apartment';
import CheckIcon from '@mui/icons-material/Check';
import CircleOutlinedIcon from '@mui/icons-material/CircleOutlined';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeselectIcon from '@mui/icons-material/Deselect';
import EditIcon from '@mui/icons-material/Edit';
import PlaceIcon from '@mui/icons-material/Place';
import StraightIcon from '@mui/icons-material/Straight';
import TableViewIcon from '@mui/icons-material/TableView';
import { FeatureAt, selectAdjoinedLineStringSegments, getCoordinateText, getRelativePosition, gisState } from '@/lib/gis';
import { Feature, LineString, Point, Position } from 'geojson';
import { lineString } from '@turf/helpers';
import centroid from '@turf/centroid';
import { point as turfPoint } from '@turf/helpers';
import { SerializableTrack, Track, TransitionCurve, createStraightTrackFromLineStrings, getPosition } from '@/lib/tracks';
import { generateTracksFromFeatureCollections } from '@/lib/featureCollectionTracks';
import { clientState } from '@/lib/client/client';
import { tracksState } from '@/lib/client/tracks/store';
import { socket } from '../Client';
import { store, serialize, trackTypeId } from '@/lib/game';
import CurveEditMenu, { connectTwoStraightLinesWithCurve, updateAddingTracks } from './CurveEditMenu';
import booleanEqual from '@turf/boolean-equal';
import FeatureCollectionTable from './FeatureCollectionTable';
import EditOriginCoordinatePanel from './EditOriginCoordinatePanel';
import { setCameraTargetPosition } from '@/lib/client/camera';
import { MessageCode, send } from '@/lib/ws';
import { curveEditMenuState } from '@/lib/client/curveEditMenu';
import { OsmBBox } from '@/lib/osm';
import OsmImportPanel from './OsmImportPanel';
import BuildingSettingsPanel from './BuildingSettingsPanel';
import FeatureCollectionFilterControls from './FeatureCollectionFilterControls';
import DisplayOptionsPanel from './DisplayOptionsPanel';
import AlignmentAnnotationPanel from './AlignmentAnnotationPanel';
import { useStoreData } from "@/lib/client/useStoreData";


export type CurveSegmentRange = {
  startIndex: number;
  endIndex: number;
};

export const featureCollectionsTabPanelState = proxy<{
  isEditingOriginCoordinate: boolean;
  lon: number;
  lat: number;
  isShowTable: boolean;
  isImportingOsm: boolean;
  isEditingBuildings: boolean;
  /** OSM 取り込みで指定中の bbox。3D シーンに範囲を表示するために使う。 */
  osmBBox: OsmBBox | null;
  isOsmBBoxVisible: boolean;
  segmentList: FeatureAt[];
  isStraightList: boolean[];
  nextSegmentList: FeatureAt[];
  focusedNextSegmentIndex: number;
  straightTracks: Track[];
  createCurveRangeIndex: number;
  createCurveIndices: number[];
  S: number[];
  T: number[];
  curves: Track[];
  addingTransitionsAB: (TransitionCurve | undefined)[];
  addingTransitionsCD: (TransitionCurve | undefined)[];
}>({
  isEditingOriginCoordinate: false,
  lon: 0,
  lat: 0,
  isShowTable: false,
  isImportingOsm: false,
  isEditingBuildings: false,
  osmBBox: null,
  isOsmBBoxVisible: false,
  segmentList: [],
  isStraightList: [],
  nextSegmentList: [],
  focusedNextSegmentIndex: -1,
  straightTracks: [],
  createCurveRangeIndex: -1,
  createCurveIndices: [],
  S: [],
  T: [],
  curves: [],
  addingTransitionsAB: [],
  addingTransitionsCD: [],
});

function onUpdateSegmentList() {
  const featureCollections = store.data.featureCollections;

  // 隣接するセグメントの一覧を取得する
  const lastFeatureAt = featureCollectionsTabPanelState.segmentList[featureCollectionsTabPanelState.segmentList.length - 1];
  if (lastFeatureAt.segmentIndex === undefined) return;

  const featureCollection = featureCollections[lastFeatureAt.featureCollectionId].value;

  const geometry = featureCollection.features[lastFeatureAt.featureIndex].geometry;
  const point = turfPoint((geometry as LineString).coordinates[lastFeatureAt.segmentIndex]);
  const point1 = turfPoint((geometry as LineString).coordinates[lastFeatureAt.segmentIndex + 1]);

  // 両端の点をpointsに代入する
  let points: Feature<Point>[] = [];

  if (featureCollectionsTabPanelState.segmentList.length === 1)
    points = [point, point1];
  else {
    let a = 0;
    let b = 0;

    for (let i = 0; i < featureCollectionsTabPanelState.segmentList.length; i++) {
      const segment = featureCollectionsTabPanelState.segmentList[i];

      if (booleanEqual(point, turfPoint((featureCollections[segment.featureCollectionId].value.features[segment.featureIndex].geometry as LineString).coordinates[segment.segmentIndex!]))
        || booleanEqual(point, turfPoint((featureCollections[segment.featureCollectionId].value.features[segment.featureIndex].geometry as LineString).coordinates[segment.segmentIndex! + 1]))) {
        a++;
        if (a === 2)
          break;
      }

      if (booleanEqual(point1, turfPoint((featureCollections[segment.featureCollectionId].value.features[segment.featureIndex].geometry as LineString).coordinates[segment.segmentIndex!]))
        || booleanEqual(point1, turfPoint((featureCollections[segment.featureCollectionId].value.features[segment.featureIndex].geometry as LineString).coordinates[segment.segmentIndex! + 1]))) {
        b++;
        if (b === 2)
          break;
      }
    }

    if (a !== 2) {
      if (b !== 2)
        points = [point, point1];
      else
        points = [point];
    } else if (b !== 2)
      points = [point1];
  };

  featureCollectionsTabPanelState.nextSegmentList = selectAdjoinedLineStringSegments(
    store.data.featureCollections,
    points,
    lastFeatureAt.featureCollectionId,
    featureCollectionsTabPanelState.segmentList,
  );

  if (featureCollectionsTabPanelState.nextSegmentList.length) {
    if (featureCollectionsTabPanelState.focusedNextSegmentIndex === -1 || featureCollectionsTabPanelState.nextSegmentList.length <= featureCollectionsTabPanelState.focusedNextSegmentIndex)
      featureCollectionsTabPanelState.focusedNextSegmentIndex = 0;
    focusingNextSegmentIndex();
  } else
    startCurveEditing();
}

function onUpdateCurveIndex() {
  const AB = featureCollectionsTabPanelState.straightTracks[featureCollectionsTabPanelState.createCurveRangeIndex];
  const CD = featureCollectionsTabPanelState.straightTracks[featureCollectionsTabPanelState.createCurveRangeIndex + 1];

  setCameraTargetPosition(
    getPosition(AB, AB.length / 2)
      .add(getPosition(CD, CD.length / 2))
      .divideScalar(2)
  );

  curveEditMenuState.AB = AB;
  curveEditMenuState.CD = CD;
  updateAddingTracks();
}

function focusingNextSegmentIndex() {
  const nextFeatureAt = featureCollectionsTabPanelState.nextSegmentList[featureCollectionsTabPanelState.focusedNextSegmentIndex];
  if (nextFeatureAt.segmentIndex === undefined) return;

  const nextFeatureCollection = store.data.featureCollections[nextFeatureAt.featureCollectionId].value;
  const nextGeometry = nextFeatureCollection.features[nextFeatureAt.featureIndex].geometry;

  const coordinate = (nextGeometry as LineString).coordinates[nextFeatureAt.segmentIndex];
  const coordinate1 = (nextGeometry as LineString).coordinates[nextFeatureAt.segmentIndex + 1];

  setCameraTargetPosition(
    getRelativePosition(
      centroid(lineString([
        coordinate,
        coordinate1
      ])).geometry.coordinates,
      store.data.originCoordinate
    )
  );
}

function startCurveEditing() {
  featureCollectionsTabPanelState.straightTracks.splice(0);

  const coordinatePairs: Position[] = [];
  for (let index = 0; index <= featureCollectionsTabPanelState.segmentList.length; index++) {
    const isStraight = index !== featureCollectionsTabPanelState.segmentList.length
      && featureCollectionsTabPanelState.isStraightList[index];

    if (isStraight) {
      const segment = featureCollectionsTabPanelState.segmentList[index];

      const lineString =
        store.data.featureCollections[segment.featureCollectionId].value
          .features[segment.featureIndex]
          .geometry as LineString;

      coordinatePairs.push(
        lineString.coordinates[segment.segmentIndex!],
        lineString.coordinates[segment.segmentIndex! + 1],
      );
    } else if (coordinatePairs.length) {
      featureCollectionsTabPanelState.straightTracks.push(
        createStraightTrackFromLineStrings(
          store.data.originCoordinate,
          coordinatePairs,
        )
      );

      coordinatePairs.splice(0);
    }
  }

  // TODO straightTracksが平行する場合、結合する

  if (featureCollectionsTabPanelState.straightTracks.length < 2) {
    // TODO 曲線がない場合、直線のみ作成し、終了する

    featureCollectionsTabPanelState.straightTracks.splice(0);
    return;
  }

  featureCollectionsTabPanelState.createCurveIndices = new Array(featureCollectionsTabPanelState.straightTracks.length - 1).fill(-1);
  featureCollectionsTabPanelState.S = new Array(featureCollectionsTabPanelState.straightTracks.length - 1);
  featureCollectionsTabPanelState.T = new Array(featureCollectionsTabPanelState.straightTracks.length - 1);
  featureCollectionsTabPanelState.curves = new Array(featureCollectionsTabPanelState.straightTracks.length - 1);
  featureCollectionsTabPanelState.addingTransitionsAB = new Array(featureCollectionsTabPanelState.straightTracks.length - 1);
  featureCollectionsTabPanelState.addingTransitionsCD = new Array(featureCollectionsTabPanelState.straightTracks.length - 1);
  featureCollectionsTabPanelState.createCurveRangeIndex = 0;

  onUpdateCurveIndex();
}

export function onClickCurve(curveIndex: number, S: number, T: number, curve: Track, transitionCurveAB?: TransitionCurve, transitionCurveCD?: TransitionCurve) {
  featureCollectionsTabPanelState.createCurveIndices[featureCollectionsTabPanelState.createCurveRangeIndex] = curveIndex;
  featureCollectionsTabPanelState.S[featureCollectionsTabPanelState.createCurveRangeIndex] = S;
  featureCollectionsTabPanelState.T[featureCollectionsTabPanelState.createCurveRangeIndex] = T;
  featureCollectionsTabPanelState.curves[featureCollectionsTabPanelState.createCurveRangeIndex] = curve;
  featureCollectionsTabPanelState.addingTransitionsAB[featureCollectionsTabPanelState.createCurveRangeIndex] = transitionCurveAB;
  featureCollectionsTabPanelState.addingTransitionsCD[featureCollectionsTabPanelState.createCurveRangeIndex] = transitionCurveCD;

  if (featureCollectionsTabPanelState.createCurveRangeIndex + 1 < featureCollectionsTabPanelState.straightTracks.length - 1) {
    featureCollectionsTabPanelState.createCurveRangeIndex++;
    onUpdateCurveIndex();
  } else
    finishCreateTracks(); // 最後の曲線を選択した場合、軌道の作成を完了させる
}

export function finishCreateTracks() {
  let ABId: string = "";

  for (let i = 0; i < featureCollectionsTabPanelState.straightTracks.length; i++) {
    const CD = featureCollectionsTabPanelState.straightTracks[i];

    const CDId = uuidv4();

    send(socket, MessageCode.FROM_CLIENT_SET_PROP, [
      ["tracks", CDId],
      serialize(
        trackTypeId,
        CD
      ) as SerializableTrack
    ]);

    if (i !== 0) {
      const AB = featureCollectionsTabPanelState.straightTracks[i - 1];

      const curve = featureCollectionsTabPanelState.curves[i - 1];
      if (!curve) return;

      const s = featureCollectionsTabPanelState.S[i - 1];
      const t = featureCollectionsTabPanelState.T[i - 1];

      const transitionCurveAB = featureCollectionsTabPanelState.addingTransitionsAB[i - 1];
      const transitionCurveCD = featureCollectionsTabPanelState.addingTransitionsCD[i - 1];

      connectTwoStraightLinesWithCurve(
        AB,
        ABId,
        CD,
        CDId,
        featureCollectionsTabPanelState.createCurveIndices[i - 1],
        s,
        t,
        curve,
        transitionCurveAB,
        transitionCurveCD,
        false
      );
    }

    ABId = CDId;
  }

  resetEditing();
}

export function resetEditing() {
  featureCollectionsTabPanelState.segmentList = [];
  featureCollectionsTabPanelState.isStraightList = [];
  featureCollectionsTabPanelState.nextSegmentList = [];
  featureCollectionsTabPanelState.focusedNextSegmentIndex = -1;
  featureCollectionsTabPanelState.straightTracks = [];
  featureCollectionsTabPanelState.createCurveRangeIndex = -1;
  featureCollectionsTabPanelState.createCurveIndices = [];
  featureCollectionsTabPanelState.S = [];
  featureCollectionsTabPanelState.T = [];
  featureCollectionsTabPanelState.curves = [];
  featureCollectionsTabPanelState.addingTransitionsAB = [];
  featureCollectionsTabPanelState.addingTransitionsCD = [];
  curveEditMenuState.AB = undefined;
  curveEditMenuState.CD = undefined;
  curveEditMenuState.addingCurves.splice(0);
  curveEditMenuState.addingTransitionsAB.splice(0);
  curveEditMenuState.addingTransitionsCD.splice(0);
}

function OriginCoordinateReadOnlyTextField() {
  const originCoordinate = useStoreData("originCoordinate");

  return <TextField
    variant="standard"
    label="Origin coordinate"
    defaultValue={getCoordinateText(originCoordinate as Position)}
    slotProps={{
      input: {
        readOnly: true,
      },
    }}
  />;
}

function getFeatureIdText(feature: Feature | undefined, featureIndex: number) {
  const properties = (feature?.properties ?? {}) as Record<string, unknown>;
  const id = typeof properties['@id'] === 'string' ? properties['@id'] : '';
  const name = typeof properties.name === 'string' ? properties.name : '';
  const idText = id || `feature #${featureIndex}`;
  return name ? `${idText} (${name})` : idText;
}

function MainMenu() {
  const [copiedFeatureKey, setCopiedFeatureKey] = useState<string | null>(null);
  const selectedEntries: {
    featureAt: FeatureAt;
    feature: Feature | undefined;
    segmentCount: number;
  }[] = [];
  const selectedIndexes = new Map<string, number>();
  gisState.selectedFeatures.forEach(featureAt => {
    const key = `${featureAt.featureCollectionId}\0${featureAt.featureIndex}`;
    const existingIndex = selectedIndexes.get(key);
    if (existingIndex !== undefined) {
      selectedEntries[existingIndex].segmentCount++;
      return;
    }
    const feature = store.data.featureCollections[featureAt.featureCollectionId]
      ?.value.features[featureAt.featureIndex];
    selectedIndexes.set(key, selectedEntries.length);
    selectedEntries.push({ featureAt, feature, segmentCount: 1 });
  });

  return <Paper sx={{
    p: 1,
    pointerEvents: 'auto',
    userSelect: 'none',
    maxWidth: 'min(420px,90vw)',
    maxHeight: 'calc(100dvh - 140px)',
    overflowY: 'auto',
    overflowX: 'hidden',
    boxSizing: 'border-box',
  }}>
    <Stack direction={'column'} spacing={1}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Tooltip title="Show table" disableInteractive>
          <IconButton size="small" color="primary" onClick={() => featureCollectionsTabPanelState.isShowTable = true}>
            <TableViewIcon />
          </IconButton>
        </Tooltip>
        <div>Selected: {gisState.selectedFeatures.length}</div>
      </Stack>
      {selectedEntries.length > 0 && <Stack spacing={0.5} sx={{ pl: 1 }}>
        {selectedEntries.map(({ featureAt, feature, segmentCount }) => {
          const featureId = getFeatureIdText(feature, featureAt.featureIndex);
          const properties = (feature?.properties ?? {}) as Record<string, unknown>;
          const osmId = typeof properties['@id'] === 'string' ? properties['@id'] : '';
          const featureKey = `${featureAt.featureCollectionId}\0${featureAt.featureIndex}`;
          const copied = copiedFeatureKey === featureKey;
          return <Stack
            key={featureKey}
            direction="row"
            spacing={1}
            alignItems="center"
          >
            <div>{featureId}</div>
            {osmId && <Tooltip title={copied ? 'Copied' : 'Copy way ID'} disableInteractive>
              <IconButton
                size="small"
                color={copied ? 'success' : 'default'}
                onClick={() => {
                  const clipboard = navigator.clipboard;
                  if (!clipboard) return;
                  void clipboard.writeText(osmId).then(() => {
                    setCopiedFeatureKey(featureKey);
                    window.setTimeout(() => {
                      setCopiedFeatureKey(current => current === featureKey ? null : current);
                    }, 1500);
                  }).catch(() => undefined);
                }}
              >
                {copied ? <CheckIcon fontSize="small" /> : <ContentCopyIcon fontSize="small" />}
              </IconButton>
            </Tooltip>}
            <div>{featureAt.featureCollectionId}</div>
            {1 < segmentCount && <div>segments: {segmentCount}</div>}
            <Tooltip title="Move camera to this feature" disableInteractive>
              <IconButton size="small" onClick={() => {
                if (!feature) return;
                const target = centroid(feature);
                setCameraTargetPosition(
                  getRelativePosition(target.geometry.coordinates, store.data.originCoordinate),
                );
              }}>
                <PlaceIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>;
        })}
      </Stack>}
      <DisplayOptionsPanel showTrackModels>
        <FeatureCollectionFilterControls />
      </DisplayOptionsPanel>
      <AlignmentAnnotationPanel />
      <Button variant='contained' startIcon={<DeselectIcon />} disabled={!gisState.selectedFeatures.length} onClick={() => {
        gisState.selectedFeatures.splice(0, gisState.selectedFeatures.length);
      }}>
        Deselect
      </Button>
      <Button variant='contained' startIcon={<CloudDownloadIcon />} onClick={() => {
        featureCollectionsTabPanelState.isImportingOsm = true;
      }}>
        OSM データを取り込む (Overpass API)
      </Button>
      <Button variant='contained' startIcon={<ApartmentIcon />} onClick={() => {
        featureCollectionsTabPanelState.isEditingBuildings = true;
      }}>
        建物の設定
      </Button>
      <Button variant='contained' disabled={gisState.selectedFeatures.length !== 1} onClick={() => {
        const startFeatureAt = gisState.selectedFeatures[0];
        const featureCollection = store.data.featureCollections[startFeatureAt.featureCollectionId].value;
        const geometry = featureCollection.features[startFeatureAt.featureIndex].geometry;
        if (geometry.type !== 'LineString') return;

        featureCollectionsTabPanelState.segmentList = [startFeatureAt];
        featureCollectionsTabPanelState.isStraightList = [true];

        onUpdateSegmentList();
      }}>
        Create continuous tracks （選択された軌道を直線として平面曲線を作成する）
      </Button>
      <Button variant='contained' onClick={() => {
        if (!socket || socket.readyState !== 1) return;
        const visibleIds = clientState.visibleFeatureCollections;
        const featureCollectionIds = visibleIds.length
          ? [...visibleIds]
          : Object.keys(store.data.featureCollections);
        if (!window.confirm(
          '既存の軌道・スイッチ・ホーム・ダイヤ・列車・造成・トンネルを削除し、表示中のFeature collectionsから軌道を自動生成します。よろしいですか？'
        )) return;

        const result = generateTracksFromFeatureCollections(store.data.featureCollections, {
          originCoordinate: store.data.originCoordinate,
          featureCollectionIds,
          terrains: store.data.terrains,
        });

        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["tracks"], result.tracks]);
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["switches"], result.switches]);
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["platforms"], {}]);
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["diagrams"], {}]);
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["trains"], {}]);
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["trainGroups"], {}]);
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["constructionZones"], {}]);
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["tunnels"], {}]);
        tracksState.selectedTrackIds.splice(0);

        window.alert(
          `軌道を生成しました。features: ${result.featureCount}, chains: ${result.chainCount}, tracks: ${result.trackIds.length}, switches: ${result.switchCount}`
        );
      }}>
        Feature collectionsから軌道を自動生成
      </Button>
      <Button variant='contained' disabled={!gisState.selectedFeatures.length} onClick={() => {
        const coordinatePairs: Position[] = [];

        gisState.selectedFeatures
          .forEach(featureAt => {
            if (featureAt.segmentIndex === undefined) return

            const geometry =
              store.data.featureCollections[featureAt.featureCollectionId].value
                .features[featureAt.featureIndex]
                .geometry
            if (geometry.type === 'LineString') {
              coordinatePairs.push((geometry as LineString).coordinates[featureAt.segmentIndex])
              coordinatePairs.push((geometry as LineString).coordinates[featureAt.segmentIndex + 1])
            }
          });

        const trackId = uuidv4();
        const track: SerializableTrack = serialize(
          trackTypeId,
          createStraightTrackFromLineStrings(
            store.data.originCoordinate,
            coordinatePairs,
          )
        );

        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [
          ["tracks", trackId],
          track
        ]);
      }}>
        Create new straight track
      </Button>
      <Stack direction="row" spacing={1} alignItems="center">
        <PlaceIcon />
        <OriginCoordinateReadOnlyTextField />
        <Button variant='contained' startIcon={<EditIcon />} onClick={() => {
          featureCollectionsTabPanelState.isEditingOriginCoordinate = true;
          featureCollectionsTabPanelState.lon = store.data.originCoordinate[0];
          featureCollectionsTabPanelState.lat = store.data.originCoordinate[1];
        }}>
          Edit
        </Button>
        <Button variant='contained' onClick={() => {
          setCameraTargetPosition(new THREE.Vector3())
        }}>
          Move to origin
        </Button>
      </Stack>
    </Stack>
  </Paper>;
}

function CreateTrackMenu() {
  let { curves, createCurveRangeIndex, straightTracks, focusedNextSegmentIndex, nextSegmentList } = useSnapshot(featureCollectionsTabPanelState);

  curves = featureCollectionsTabPanelState.curves;
  createCurveRangeIndex = featureCollectionsTabPanelState.createCurveRangeIndex;
  straightTracks = featureCollectionsTabPanelState.straightTracks;
  focusedNextSegmentIndex = featureCollectionsTabPanelState.focusedNextSegmentIndex;
  nextSegmentList = featureCollectionsTabPanelState.nextSegmentList;

  return <Paper sx={{
    p: 1,
    pointerEvents: 'auto',
    userSelect: 'none',
    maxWidth: 'min(420px,90vw)',
    maxHeight: 'calc(100dvh - 140px)',
    overflowY: 'auto',
    overflowX: 'hidden',
    boxSizing: 'border-box',
  }}>
    <Stack direction={'column'} spacing={1}>
      <Stack direction="row" spacing={1} alignItems="center">
        <div>Create track</div>
        <Button variant='outlined' onClick={() => resetEditing()}>
          Cancel
        </Button>
      </Stack>
      {curves.length ?
        <Paper>
          <Stack spacing={1}>
            <div>Curve: {createCurveRangeIndex + 1} / {straightTracks.length - 1}</div>
            <CurveEditMenu />
          </Stack>
        </Paper>
        : <>
          <Paper>
            Segments
            <Paper sx={{ m: 1 }}>
              <Stack spacing={1}>
                <Stack direction="row" spacing={1} alignItems="center">
                  <div>Next segment: {focusedNextSegmentIndex + 1} / {nextSegmentList.length}</div>
                  <ButtonGroup variant="contained">
                    <Button variant='contained' disabled={!nextSegmentList.length} onClick={() => {
                      featureCollectionsTabPanelState.focusedNextSegmentIndex--;
                      if (featureCollectionsTabPanelState.focusedNextSegmentIndex < 0)
                        featureCollectionsTabPanelState.focusedNextSegmentIndex = featureCollectionsTabPanelState.nextSegmentList.length - 1;
                      focusingNextSegmentIndex();
                    }}>
                      {"<"}
                    </Button>
                    <Button variant='contained' disabled={!nextSegmentList.length} onClick={() => {
                      featureCollectionsTabPanelState.focusedNextSegmentIndex++;
                      if (featureCollectionsTabPanelState.nextSegmentList.length <= featureCollectionsTabPanelState.focusedNextSegmentIndex)
                        featureCollectionsTabPanelState.focusedNextSegmentIndex = 0;
                      focusingNextSegmentIndex();
                    }}>
                      {">"}
                    </Button>
                  </ButtonGroup>
                </Stack>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Stack direction="row" spacing={1} alignItems="center">
                    <AddIcon />
                    Add segment
                  </Stack>
                  <ButtonGroup variant="contained">
                    <Button variant='contained' startIcon={<StraightIcon />} onClick={() => {
                      featureCollectionsTabPanelState.segmentList.push(featureCollectionsTabPanelState.nextSegmentList[featureCollectionsTabPanelState.focusedNextSegmentIndex]);
                      featureCollectionsTabPanelState.isStraightList.push(true);
                      onUpdateSegmentList();
                    }}>
                      Straight
                    </Button>
                    <Button variant='contained' startIcon={<CircleOutlinedIcon />} onClick={() => {
                      featureCollectionsTabPanelState.segmentList.push(featureCollectionsTabPanelState.nextSegmentList[featureCollectionsTabPanelState.focusedNextSegmentIndex]);
                      featureCollectionsTabPanelState.isStraightList.push(false);
                      onUpdateSegmentList();
                    }}>
                      Curve
                    </Button>
                  </ButtonGroup>
                </Stack>
              </Stack>
            </Paper>
          </Paper>
          <Button variant='contained' onClick={() => startCurveEditing()}>
            Create curves
          </Button>
        </>
      }
    </Stack>
  </Paper>;
}

export default function FeatureCollectionsTabPanel() {
  useSnapshot(gisState);
  const { isEditingOriginCoordinate, isShowTable, isImportingOsm, isEditingBuildings, segmentList } = useSnapshot(featureCollectionsTabPanelState);

  return isEditingOriginCoordinate
    ? <EditOriginCoordinatePanel />
    : isShowTable
      ? <FeatureCollectionTable />
      : isImportingOsm
        ? <OsmImportPanel />
        : isEditingBuildings
          ? <BuildingSettingsPanel />
          : segmentList.length
            ? <CreateTrackMenu />
            : <MainMenu />;
}
