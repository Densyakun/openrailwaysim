// プラットホーム（ホーム）の3Dレンダリング
import { useMemo } from 'react';
import * as THREE from 'three';
import { Billboard, ScreenSizer, Text } from '@react-three/drei';
import { useSnapshot } from 'valtio';
import { store } from '@/lib/game';
import { Platform, createPlatformMesh, getPlatformBoundaryPoints } from '@/lib/platforms';
import { getPosition, Track, TransitionCurve } from '@/lib/tracks';
import { useDistanceCulling } from './useDistanceCulling';

const PLATFORM_VISIBLE_DISTANCE = 1500;
import { platformsState } from '@/lib/client/platforms';
import { guiState } from '@/lib/client/gui';
import { useSceneVisibility } from '@/lib/client/sceneVisibility';
import { useStoreData } from "@/lib/client/useStoreData";

function PlatformMesh({ platformId }: { platformId: string }) {
  const platforms = useStoreData("platforms");
  const { selectedPlatformId } = useSnapshot(platformsState);
  const platform = platforms[platformId];

  const geometry = useMemo(() => {
    if (!platform) return null;
    return createPlatformMesh(platform as unknown as Platform);
  }, [platform]);

  const isSelected = selectedPlatformId === platformId;

  if (!geometry) return null;

  return (
    <mesh geometry={geometry} receiveShadow castShadow>
      <meshStandardMaterial
        color={platform?.color || '#888888'}
        roughness={0.8}
        metalness={0.1}
        side={THREE.DoubleSide}
      />
      {isSelected && (
        <mesh geometry={geometry}>
          <meshBasicMaterial
            color="#ffffff"
            wireframe
            transparent
            opacity={0.5}
          />
        </mesh>
      )}
    </mesh>
  );
}

function PlatformBoundaryLine({ platformId }: { platformId: string }) {
  const platforms = useStoreData("platforms");
  const platform = platforms[platformId];

  const line = useMemo(() => {
    if (!platform) return null;
    const points = getPlatformBoundaryPoints(platform as unknown as Platform);
    if (points.length < 2) return null;

    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({ color: '#ffff00' });
    return new THREE.Line(geometry, material);
  }, [platform]);

  if (!line) return null;

  return <primitive object={line} />;
}

function PlatformLabel({ platformId }: { platformId: string }) {
  const platforms = useStoreData("platforms");
  const { selectedPlatformId } = useSnapshot(platformsState);
  const platform = platforms[platformId];

  const position = useMemo(() => {
    if (!platform) return null;

    const points = getPlatformBoundaryPoints(platform as unknown as Platform);
    if (!points.length) return null;

    const center = new THREE.Vector3();
    let top = -Infinity;

    points.forEach(point => {
      center.add(point);
      top = Math.max(top, point.y);
    });

    center.divideScalar(points.length);
    center.y = top + 1.5;
    return center;
  }, [platform]);

  if (!position || !platform?.name) return null;

  const isSelected = selectedPlatformId === platformId;

  return <ScreenSizer position={position} scale={1}>
    <Billboard follow={true} lockX={false} lockY={false} lockZ={false}>
      <Text
        fontSize={13}
        color={isSelected ? '#ffff00' : '#ffffff'}
        outlineWidth={0.06}
        outlineColor="#000000"
        anchorY="bottom-baseline"
        textAlign="center"
      >
        {platform.name}
      </Text>
    </Billboard>
  </ScreenSizer>;
}

export default function Platforms() {
  const platforms = useStoreData("platforms");
  const tracks = useStoreData("tracks");
  const { selectedTab } = useSnapshot(guiState);
  const { selectedPlatformId } = useSnapshot(platformsState);
  const { showPlatforms } = useSceneVisibility();
  const showEditingLines = selectedTab === "platforms";

  const platformPositions = useMemo(() => {
    const positions: { [id: string]: THREE.Vector3 | null } = {};
    Object.values(platforms).forEach(platform => {
      const trackId = platform.trackIds?.[0] ?? platform.boundaryVertices?.[0]?.trackId;
      const track = trackId ? tracks[trackId] as Track | TransitionCurve | undefined : undefined;
      if (!track) {
        positions[platform.id] = null;
        return;
      }
      const length = platform.trackIds?.length
        ? (platform.startLength + platform.endLength) / 2
        : (platform.boundaryVertices?.[0]?.lengthRatio ?? 0.5) * track.length;
      positions[platform.id] = getPosition(
        track,
        Math.max(0, Math.min(track.length, length)),
      );
    });
    return positions;
  }, [platforms, tracks]);

  const visiblePlatformIds = useDistanceCulling(platformPositions, PLATFORM_VISIBLE_DISTANCE);
  const platformIds = useMemo(
    () => Object.keys(platforms).filter(id =>
      visiblePlatformIds.has(id) || id === selectedPlatformId
    ),
    [platforms, selectedPlatformId, visiblePlatformIds],
  );

  if (!showPlatforms) return null;

  return (
    <group>
      {platformIds.map(platformId => (
        <PlatformMesh key={platformId} platformId={platformId} />
      ))}
      {showEditingLines && platformIds.map(platformId => (
        <PlatformBoundaryLine key={`boundary-${platformId}`} platformId={platformId} />
      ))}
      {showEditingLines && platformIds.map(platformId => (
        <PlatformLabel key={`label-${platformId}`} platformId={platformId} />
      ))}
    </group>
  );
}
