import { Profiler } from 'react'
import { Canvas } from '@react-three/fiber'
import Cameras from './cameras-and-controls/Cameras'
import CameraControls from './cameras-and-controls/CameraControls'
import SunAndSky from './SunAndSky'
import FeatureCollections from './FeatureCollections'
import Buildings from './Buildings'
import Tracks from './Tracks'
import SelectedTrackInfoLabels from './SelectedTrackInfoLabels'
import AlignmentAnnotationsOverlay from './AlignmentAnnotationsOverlay'
import LocationMarker from './LocationMarker'
import Trains from './Trains'
import Terrains from './Terrains'
import AerialPhotoLayer from './AerialPhotoLayer'
import TerrainGenerator from './TerrainGenerator'
import ConstructionZones from './ConstructionZoneMesh'
import ConstructionCrossSections from './ConstructionCrossSectionMesh'
import Tunnels from './TunnelMesh'
import Platforms from './PlatformMesh'
import WorldModels from './WorldModels'
import Client from './Client'
import PerformanceFrameStats from './PerformanceFrameStats'
import { ErrorBoundary } from 'react-error-boundary'
import { useSnapshot } from 'valtio'
import { trainsTabPanelState } from '@/lib/client/trains'
import { guiState } from '@/lib/client/gui'
import TrainFormatPreview from './TrainFormatPreview'
import { TrainFormat } from '@/lib/trains'
import ErrorFallback from './ErrorFallback'
import PostProcessing from './PostProcessing'
import OsmBBox from './OsmBBox'
import OsmPreview from './OsmPreview'
import { clientState } from '@/lib/client/client'
import { recordPerformance } from '@/lib/client/performance'

function handleProfilerRender(id: string, _phase: string, actualDuration: number) {
  recordPerformance(`Render ${id}`, actualDuration);
}

export default function CanvasContainer() {
  const { editingTrainFormat } = useSnapshot(trainsTabPanelState);
  const { selectedTab } = useSnapshot(guiState);
  const { enableBloom } = useSnapshot(clientState);

  const isPreviewMode = !!editingTrainFormat && selectedTab === "trains";

  return <ErrorBoundary
    FallbackComponent={ErrorFallback}
  >
    <Canvas shadows frameloop="demand" style={{
      position: 'fixed',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      width: '100%',
    }}>
      <Cameras />
      <CameraControls />
      <SunAndSky />
      <Client />
      <PerformanceFrameStats />
      {isPreviewMode ? (
        <TrainFormatPreview format={editingTrainFormat as TrainFormat} />
      ) : (
        <>
          <OsmBBox />
          <AerialPhotoLayer />
          <OsmPreview />
          <Profiler id="FeatureCollections" onRender={handleProfilerRender}><FeatureCollections /></Profiler>
          <Profiler id="Buildings" onRender={handleProfilerRender}><Buildings /></Profiler>
          <Profiler id="Tracks" onRender={handleProfilerRender}><Tracks /></Profiler>
          <SelectedTrackInfoLabels />
          <AlignmentAnnotationsOverlay />
          <LocationMarker />
          <Profiler id="Trains" onRender={handleProfilerRender}><Trains /></Profiler>
          <Profiler id="ConstructionZones" onRender={handleProfilerRender}><ConstructionZones /></Profiler>
          <Profiler id="ConstructionCrossSections" onRender={handleProfilerRender}><ConstructionCrossSections /></Profiler>
          <Profiler id="Tunnels" onRender={handleProfilerRender}><Tunnels /></Profiler>
          <Profiler id="Platforms" onRender={handleProfilerRender}><Platforms /></Profiler>
          <Profiler id="WorldModels" onRender={handleProfilerRender}><WorldModels /></Profiler>
          <Profiler id="Terrains" onRender={handleProfilerRender}><Terrains /></Profiler>
          <Profiler id="TerrainGenerator" onRender={handleProfilerRender}><TerrainGenerator /></Profiler>
        </>
      )}
      {enableBloom && <PostProcessing />}
    </Canvas>
  </ErrorBoundary>;
}
