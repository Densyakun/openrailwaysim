import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { Box, Typography } from '@mui/material';
import { useSnapshot } from 'valtio';
import { camerasState } from './cameras-and-controls/Cameras';
import { request2DNavigationNorthUp } from './cameras-and-controls/camera2DNavigation';
import { guiState } from '@/lib/client/gui';

const north = new THREE.Vector3();

export default function Compass() {
  const { mainCameraKey } = useSnapshot(camerasState);
  const { selectedTab } = useSnapshot(guiState);
  const dialRef = useRef<HTMLDivElement>(null);
  const is2DEditing = mainCameraKey === "orthographicCamera"
    && (
      selectedTab === "featureCollections"
      || selectedTab === "tracks"
      || selectedTab === "switches"
    );

  useEffect(() => {
    if (!is2DEditing) return;

    let frameId = 0;
    const update = () => {
      const camera = camerasState.cameraRefs[mainCameraKey];
      if (camera && dialRef.current) {
        north.set(0, 0, -1).applyQuaternion(camera.quaternion.clone().invert());
        const angle = Math.atan2(north.x, north.y) * 180 / Math.PI;
        // easing は使わず、現在のカメラの向きへ即時反映する
        dialRef.current.style.transform = `rotate(${angle}deg)`;
      }
      frameId = requestAnimationFrame(update);
    };

    update();
    return () => cancelAnimationFrame(frameId);
  }, [is2DEditing, mainCameraKey]);

  if (!is2DEditing) return null;

  return <Box
    component="button"
    type="button"
    onClick={request2DNavigationNorthUp}
    aria-label="北を上にする"
    title="北を上にする"
    sx={{
      position: 'fixed',
      top: 'calc(env(safe-area-inset-top) + 44px)',
      right: 10,
      width: 64,
      height: 64,
      p: 0,
      appearance: 'none',
      borderRadius: '50%',
      bgcolor: 'rgba(0, 0, 0, 0.65)',
      border: '1px solid rgba(255, 255, 255, 0.4)',
      color: 'white',
      zIndex: 1400,
      pointerEvents: 'auto',
      cursor: 'pointer',
      userSelect: 'none',
      '&:active': {
        bgcolor: 'rgba(0, 0, 0, 0.8)',
      },
    }}
  >
    <Box
      ref={dialRef}
      sx={{
        position: 'absolute',
        inset: 0,
        transition: 'none',
        transformOrigin: '50% 50%',
        willChange: 'transform',
      }}
    >
      <Typography sx={{
        position: 'absolute',
        top: 3,
        left: '50%',
        transform: 'translateX(-50%)',
        fontSize: 11,
        fontWeight: 'bold',
        lineHeight: 1,
        color: '#ff5252',
      }}>N</Typography>
      <Typography sx={{
        position: 'absolute',
        right: 5,
        top: '50%',
        transform: 'translateY(-50%)',
        fontSize: 9,
        lineHeight: 1,
        color: '#ddd',
      }}>E</Typography>
      <Typography sx={{
        position: 'absolute',
        bottom: 3,
        left: '50%',
        transform: 'translateX(-50%)',
        fontSize: 9,
        lineHeight: 1,
        color: '#ddd',
      }}>S</Typography>
      <Typography sx={{
        position: 'absolute',
        left: 5,
        top: '50%',
        transform: 'translateY(-50%)',
        fontSize: 9,
        lineHeight: 1,
        color: '#ddd',
      }}>W</Typography>
      <Box sx={{
        position: 'absolute',
        top: 14,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 0,
        height: 0,
        borderLeft: '5px solid transparent',
        borderRight: '5px solid transparent',
        borderBottom: '24px solid #ff5252',
      }} />
      <Box sx={{
        position: 'absolute',
        top: '50%',
        left: '50%',
        width: 4,
        height: 4,
        bgcolor: '#fff',
        borderRadius: '50%',
        transform: 'translate(-50%, -50%)',
      }} />
    </Box>
  </Box>;
}
