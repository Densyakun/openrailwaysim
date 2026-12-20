import { useSnapshot } from 'valtio';
import { CabFormatType, getDistanceToNextStop, Train } from '@/lib/trains';
import MasterController from './MasterController';
import Speed from './Speed';
import AnalogSpeedometer from './AnalogSpeedometer';
import { Box, Button, Paper, Stack, SxProps, ToggleButton, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { socket } from '../Client';
import { store } from '@/lib/game';
import Reverser from './Reverser';
import { trainsState } from '@/lib/client/trains';
import { DEFAULT_STOP_RANGE, DiagramTrackRoute, getTimeText, ROUTE_NOT_VIA, TIME_IS_NOT_SET } from '@/lib/diagram';
import { MessageCode, send } from '@/lib/ws';
import { useStoreData } from "@/lib/client/useStoreData";

const Box_ = Box as (props: {
  children?: React.ReactNode;
  component?: React.ElementType;
  ref?: React.Ref<unknown>;
  sx?: SxProps;
}) => JSX.Element;

// 停止位置までの距離を、判定結果に応じて色付けする (#34)
function StopDistanceText({ distance, train, cabFormat }: { distance: number; train: Train; cabFormat?: CabFormatType }) {
  const signedDistance = distance
    * (train.bogies[0].axles[0].rotationIsReversed ? -1 : 1)
    * (cabFormat?.directionIsReversed ? -1 : 1);
  const absolute = Math.abs(signedDistance);

  // 許容範囲内なら緑、やや離れていると黄、大きく離れていると赤
  const color = absolute <= DEFAULT_STOP_RANGE
    ? '#4caf50'
    : absolute <= DEFAULT_STOP_RANGE * 10
      ? '#ffb300'
      : '#f44336';

  const rounded = (Math.ceil(signedDistance * 10) / 10).toFixed(1);

  return <Typography component="span" sx={{ color, fontWeight: 'bold' }}>
    {`あと ${rounded} m`}
  </Typography>;
}

function TrainDiagramCurve({ train, cabFormat }: { train: Train, cabFormat?: CabFormatType }) {
  const diagrams = useStoreData("diagrams");

  if (!train.currentDiagramId)
    return <Paper>列車ダイヤ未設定</Paper>;

  const diagram = diagrams[train.currentDiagramId];
  const section = diagram.sections[train.currentDiagramSectionIndex];
  const trackRoute = section.routes[train.currentRouteIndex];
  const diagramCurve = diagram.diagramCurves[train.currentDiagramCurveIndex];

  const distance = getDistanceToNextStop(train, trackRoute as DiagramTrackRoute);

  // TODO 夏時間に対応するため、getTimeTextに渡すDateに日付を追加する
  if (train.isStopping) {
    // 停車中は到着時刻と発車時刻を区別して表示する (#35)
    const stopTime = diagramCurve.stopTime[train.currentDiagramSectionIndex];
    const passTime = diagramCurve.passTime[train.currentDiagramSectionIndex];
    return <Paper>
      <Typography component="span">
        {`"${section.fromDisplayName}" ${trackRoute.fromPlatformName} 停車中`}
        {stopTime !== TIME_IS_NOT_SET && stopTime !== ROUTE_NOT_VIA ? ` 着 ${getTimeText(new Date(stopTime), section.fromTimezone)}` : ""}
        {passTime !== TIME_IS_NOT_SET && passTime !== ROUTE_NOT_VIA ? ` 発 ${getTimeText(new Date(passTime), section.fromTimezone)}` : ""}
      </Typography>
      {distance !== undefined && <>{" "}<StopDistanceText distance={distance} train={train} cabFormat={cabFormat} /></>}
    </Paper>;
  }

  // 通過の場合、次のルートから通過時刻を求める
  let nextSectionIndex = -1;
  if (diagramCurve.isPasses[train.currentDiagramSectionIndex])
    for (let i = train.currentDiagramSectionIndex; i < diagramCurve.passTime.length; i++)
      if (diagramCurve.passTime[i] !== ROUTE_NOT_VIA) {
        nextSectionIndex = i;
        break;
      }

  return <Paper>
    <Typography component="span">
      {`次 "${section.toDisplayName}" ${trackRoute.toPlatformName}`}
      {` ${diagramCurve.isPasses[train.currentDiagramSectionIndex]
        ? `通過${diagramCurve.passTime[nextSectionIndex] !== TIME_IS_NOT_SET ? ` ${getTimeText(new Date(diagramCurve.passTime[nextSectionIndex]), section.toTimezone)}` : ""}`
        : `停車${diagramCurve.stopTime[train.currentDiagramSectionIndex] !== TIME_IS_NOT_SET ? ` ${getTimeText(new Date(diagramCurve.stopTime[train.currentDiagramSectionIndex]), section.toTimezone)}` : ""}`
      }`}
    </Typography>
    {distance !== undefined && <>{" "}<StopDistanceText distance={distance} train={train} cabFormat={cabFormat} /></>}
  </Paper>;
}

export default function ControlStand() {
  const trains = useStoreData("trains");
  const trainFormats = useStoreData("trainFormats");
  useSnapshot(trainsState);

  if (!trainsState.activeTrainId) return null;

  const train = trains[trainsState.activeTrainId];
  if (!train) return null;
  const trainFormat = trainFormats[train.trainFormatId];
  if (!trainFormat) return null;

  const cabFormat = trainsState.activeBodyIndex < train.bogies.length
    ? null
    : trainFormat.cabFormats[trainsState.activeBodyIndex - train.bogies.length];
  const cabState = trainsState.activeBodyIndex < train.bogies.length
    ? null
    : train.cabStates[trainsState.activeBodyIndex - train.bogies.length];

  return <Stack
    direction="row"
    alignItems="flex-end"
    spacing={1}
    sx={{
      width: "100%",
      height: "100%",
    }}
  >
    <Box_ sx={{
      width: "100%",
      height: "100%",
      display: "flex",
      justifyContent: 'flex-start',
      alignItems: 'flex-end',
    }}>
      <Box_ sx={{
        display: "contents",
        alignItems: 'flex-end',
        pointerEvents: 'auto',
        userSelect: 'none',
      }}>
        {cabFormat && cabState && <>
          <Reverser cabState={cabState} />
          <MasterController cabFormat={cabFormat} cabState={cabState} />
        </>}
        <Speed />
        <AnalogSpeedometer />
        {cabFormat && cabState && (
          <ToggleButton
            value="cabView"
            selected={trainsState.isCabView}
            onChange={() => { trainsState.isCabView = !trainsState.isCabView; }}
            size="small"
            sx={{ pointerEvents: 'auto', color: 'white', borderColor: 'rgba(255,255,255,0.5)' }}
            title="運転席視点"
          >
            <VisibilityIcon fontSize="small" />
          </ToggleButton>
        )}
        <TrainDiagramCurve train={train as Train} cabFormat={cabFormat || undefined} />
        <Button variant='contained' startIcon={<CloseIcon />} onClick={() => {
          trainsState.activeBodyIndex = -1
          trainsState.activeTrainId = ""
          trainsState.isCabView = false
        }}>
          Back
        </Button>
        <Button variant='contained' onClick={() => {
          send(socket, MessageCode.FROM_CLIENT_SET_PROP, [
            ["trains", trainsState.activeTrainId, "speed"],
            -16
          ])
        }}>
          {`<`}
        </Button>
        <Button variant='contained' onClick={() => {
          send(socket, MessageCode.FROM_CLIENT_SET_PROP, [
            ["trains", trainsState.activeTrainId, "speed"],
            0
          ])
        }}>
          {`o`}
        </Button>
        <Button variant='contained' onClick={() => {
          send(socket, MessageCode.FROM_CLIENT_SET_PROP, [
            ["trains", trainsState.activeTrainId, "speed"],
            16
          ])
        }}>
          {`>`}
        </Button>
      </Box_>
    </Box_>
    {/*<Box_ sx={{
      width: "100%",
      height: "100%",
      display: "flex",
      justifyContent: 'center',
      alignItems: 'flex-end',
    }}>
    </Box_>
    <Box_ sx={{
      width: "100%",
      height: "100%",
      display: "flex",
      justifyContent: 'flex-end',
      alignItems: 'flex-end',
    }}>
    </Box_>*/}
  </Stack>;
}