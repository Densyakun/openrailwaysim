import type { ReactNode } from 'react';
import { Checkbox, Stack, Typography } from '@mui/material';
import { useSnapshot } from 'valtio';
import { aerialPhotoState } from '@/lib/client/aerialPhoto';
import CameraSwitch from '../cameras-and-controls/CameraSwitch';
import SceneVisibilityControls from './SceneVisibilityControls';
import CoordinateJumpPanel from './CoordinateJumpPanel';

export default function DisplayOptionsPanel({
  title = '表示オプション',
  showTrackModels = false,
  showTerrains = true,
  showCameraSwitch = true,
  showAerialPhoto = true,
  showSceneVisibility = true,
  children,
}: {
  title?: string;
  showTrackModels?: boolean;
  showTerrains?: boolean;
  showCameraSwitch?: boolean;
  showAerialPhoto?: boolean;
  showSceneVisibility?: boolean;
  children?: ReactNode;
}) {
  const { visible: aerialPhotoVisible } = useSnapshot(aerialPhotoState);

  return <Stack spacing={1}>
    <Typography variant="subtitle2">{title}</Typography>
    {showCameraSwitch && <CameraSwitch />}
    {showAerialPhoto && <Stack direction="row" spacing={1} alignItems="center">
      <Checkbox
        size="small"
        checked={aerialPhotoVisible}
        onChange={event => {
          aerialPhotoState.visible = event.target.checked;
        }}
      />
      <Typography variant="body2">航空写真を表示（2D編集）</Typography>
    </Stack>}
    {showSceneVisibility && (
      <SceneVisibilityControls
        showTrackModels={showTrackModels}
        showTerrains={showTerrains}
        title="他の項目の表示"
      />
    )}
    {children}
    <CoordinateJumpPanel />
  </Stack>;
}
