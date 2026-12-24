import Box from '@mui/material/Box';
import AltRouteIcon from '@mui/icons-material/AltRoute';
import DepartureBoardIcon from '@mui/icons-material/DepartureBoard';
import PeopleIcon from '@mui/icons-material/People';
import RouteIcon from '@mui/icons-material/Route';
import PlaceIcon from '@mui/icons-material/Place';
import SettingsIcon from '@mui/icons-material/Settings';
import ImportExportIcon from '@mui/icons-material/ImportExport';
import TerrainIcon from '@mui/icons-material/Terrain';
import TrainIcon from '@mui/icons-material/Train';
import PlatformIcon from '@mui/icons-material/Train';
import { subscribe, useSnapshot } from 'valtio';
import TimeChip from '../TimeChip';
import { Alert, IconButton, Paper, Snackbar, Stack, ToggleButton, ToggleButtonGroup, Tooltip } from '@mui/material';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import ConnectionChip from '../ConnectionChip';
import { clientState } from '@/lib/client/client';
import Settings from './Settings';
import UserListPanel from '../UserListPanel';
import FeatureCollectionsTabPanel from './FeatureCollectionsTabPanel';
import TracksSubMenu from './TracksSubMenu';
import TrainsTabPanel from './TrainsTabPanel';
import PlatformsTabPanel from './PlatformsTabPanel';
import DataExchangePanel from './DataExchangePanel';
import { guiState } from '@/lib/client/gui';
import { useEffect } from 'react';
import { trainsState } from '@/lib/client/trains';
import DiagramsTabPanel from './DiagramsTabPanel';
import CameraPositionChip from '../CameraPositionChip';
import FpsChip from '../FpsChip';
import PerformanceDetailPanel from '../PerformanceDetailPanel';
import Compass from '../Compass';
import TerrainsTabPanel from './TerrainsTabPanel';
import SwitchPlacementPanel from './SwitchPlacementPanel';
import { store } from '@/lib/game';
import SaveLoadingOverlay from '../SaveLoadingOverlay';
import { camerasState } from '../cameras-and-controls/Cameras';

const horizontalScrollSx = {
  overflowX: 'auto',
  overflowY: 'hidden',
  WebkitOverflowScrolling: 'touch',
  scrollbarWidth: 'none',
  '&::-webkit-scrollbar': { display: 'none' },
} as const;

function TopInfo() {
  return <Box sx={{
    width: "100%",
    maxWidth: "100%",
    flexShrink: 0,
    pointerEvents: 'auto',
    ...horizontalScrollSx,
    pt: 'env(safe-area-inset-top)',
  }}>
    <Stack
      sx={{ p: 0.5, width: 'fit-content', mx: 'auto', flexWrap: 'nowrap' }}
      direction={'row'}
      spacing={1}
    >
      <ConnectionChip />
      <TimeChip />
      <CameraPositionChip />
      <FpsChip />
    </Stack>
  </Box>;
}

const menuComponents: {
  [key: string]: {
    title: string;
    icon: JSX.Element;
    component?: JSX.Element;
  }
} = {
  'users': {
    title: 'Users',
    icon: <PeopleIcon />,
    component: <UserListPanel />,
  },
  'terrains': {
    title: 'Terrains',
    icon: <TerrainIcon />,
    component: <TerrainsTabPanel />,
  },
  'featureCollections': {
    title: 'Feature collections',
    icon: <PlaceIcon />,
    component: <FeatureCollectionsTabPanel />,
  },
  'tracks': {
    title: 'Tracks',
    icon: <RouteIcon />,
    component: <TracksSubMenu />,
  },
  'switches': {
    title: 'Switches',
    icon: <AltRouteIcon />,
    component: <SwitchPlacementPanel />,
  },
  'trains': {
    title: 'Trains',
    icon: <TrainIcon />,
    component: <TrainsTabPanel />,
  },
  'diagrams': {
    title: 'Diagrams',
    icon: <DepartureBoardIcon />,
    component: <DiagramsTabPanel />,
  },
  'platforms': {
    title: 'Platforms',
    icon: <PlatformIcon />,
    component: <PlatformsTabPanel />,
  },
  'dataExchange': {
    title: 'Data',
    icon: <ImportExportIcon />,
    component: <DataExchangePanel />,
  },
  'settings': {
    title: 'Settings',
    icon: <SettingsIcon />,
    component: <Settings />,
  },
};

export default function GUI() {
  const { selectedTab, panelOpen } = useSnapshot(guiState);
  const { activeTrainId } = useSnapshot(trainsState);
  const { showSaveSuccess, saveNotificationMessage } = useSnapshot(clientState);
  const hideTabBar = selectedTab === "trains" && !!activeTrainId;

  // 編集モードの切り替えはFeature collectionsとTracksとSwitchesメニューでのみ使用し、それ以外は3D編集（Pers投影）に戻す
  useEffect(() => {
    if (
      selectedTab !== "featureCollections"
      && selectedTab !== "tracks"
      && selectedTab !== "switches"
    )
      camerasState.mainCameraKey = "perspectiveCamera";
  }, [selectedTab]);

  useEffect(() => {
    const checkMissingTrains = () => {
      if (trainsState.activeTrainId && !store.data.trains[trainsState.activeTrainId]) {
        trainsState.activeTrainId = "";
        trainsState.activeBodyIndex = -1;
        trainsState.isCabView = false;
      }
      if (trainsState.selectedTrainId && !store.data.trains[trainsState.selectedTrainId]) {
        trainsState.selectedTrainId = "";
        trainsState.selectedBodyIndex = -1;
        trainsState.isCameraFollowing = false;
      }
    };

    checkMissingTrains();
    return subscribe(store.data.trains, checkMissingTrains);
  }, [activeTrainId]);

  return <Stack
    justifyContent="space-between"
    alignItems="center"
    sx={{
      position: 'fixed',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      overflow: 'clip',
      pointerEvents: 'none',
    }}
  >
    <SaveLoadingOverlay />
    <PerformanceDetailPanel />
    <Compass />
    <TopInfo />
    <Stack
      justifyContent="flex-end"
      sx={{
        width: '100%',
        flexGrow: 1,
        flexShrink: 1,
        minHeight: 0,
        maxHeight: 'calc(100dvh - 96px)',
        p: { xs: 0.75, sm: 1 },
        boxSizing: 'border-box',
        alignItems: 'center',
        '@media (min-width:900px), (orientation: landscape) and (max-height: 600px)': {
          alignItems: 'flex-start',
        },
      }}
    >
      <Box sx={{
        maxWidth: {
          xs: 'min(350px, calc(100vw - 16px))',
          md: 'min(360px, 32vw)',
        },
        width: 'fit-content',
        maxHeight: {
          xs: '48dvh',
          sm: '52dvh',
          md: 'calc(100dvh - 110px)',
        },
        display: 'flex',
        flexDirection: 'column',
        overflowY: 'auto',
        overflowX: 'hidden',
        '& > *': {
          maxWidth: '100% !important',
          boxSizing: 'border-box',
        },
        '@media (orientation: landscape) and (max-height: 600px)': {
          maxWidth: 'min(340px, 38vw)',
          maxHeight: 'calc(100dvh - 92px)',
        },
      }}>
        {guiState.panelOpen && selectedTab && menuComponents[selectedTab].component && menuComponents[selectedTab].component}
      </Box>
    </Stack>
    {(!hideTabBar || selectedTab) &&
      <Paper elevation={0} sx={{
        m: 0.5,
        mb: 'calc(4px + env(safe-area-inset-bottom))',
        maxWidth: 'calc(100% - 8px)',
        flexShrink: 0,
        pointerEvents: 'auto',
        userSelect: 'none',
        display: 'flex',
        alignItems: 'center',
        gap: 0.5,
        overflow: 'hidden',
      }}>
        {!hideTabBar && <Box sx={{
          flexGrow: 1,
          minWidth: 0,
          ...horizontalScrollSx,
        }}>
          <ToggleButtonGroup
            sx={{ width: 'fit-content', mx: 'auto' }}
            value={selectedTab}
            exclusive
            onChange={(
              event: React.MouseEvent<HTMLElement>,
              newValue: string | null,
            ) =>
              guiState.selectedTab = newValue || ""
            }
          >
            {Object.keys(menuComponents).map(id => {
              const { title, icon } = menuComponents[id];

              return <Tooltip key={id} title={title} disableInteractive>
                <ToggleButton value={id} selected={selectedTab === id}>
                  {icon}
                </ToggleButton>
              </Tooltip>
            })}
          </ToggleButtonGroup>
        </Box>}
        {selectedTab && (
          <Tooltip title={panelOpen ? 'メニューを隠す' : 'メニューを表示'}>
            <IconButton
              size="small"
              onClick={() => { guiState.panelOpen = !guiState.panelOpen; }}
              sx={{ color: 'white', flexShrink: 0, mx: 0.5 }}
            >
              {panelOpen ? <KeyboardArrowDownIcon fontSize="small" /> : <KeyboardArrowUpIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
        )}
      </Paper>
    }
    <Snackbar
      open={showSaveSuccess}
      autoHideDuration={3000}
      onClose={() => { clientState.showSaveSuccess = false; }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ pointerEvents: 'auto' }}
    >
      <Alert
        onClose={() => { clientState.showSaveSuccess = false; }}
        severity="success"
        variant="filled"
        sx={{ width: '100%' }}
      >
        {saveNotificationMessage || "セーブデータを保存しました。"}
      </Alert>
    </Snackbar>
  </Stack>;
}
