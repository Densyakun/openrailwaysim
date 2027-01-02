import * as THREE from 'three';
import { Html } from '@react-three/drei';
import { useSnapshot } from 'valtio';
import type { Position } from 'geojson';
import { useStoreData } from '@/lib/client/useStoreData';
import { locationMarkerState } from '@/lib/client/locationMarker';
import { getRelativePosition } from '@/lib/gis';
import { getTerrainHeightAt } from '@/lib/terrain';

export default function LocationMarker() {
  const { marker } = useSnapshot(locationMarkerState);
  const originCoordinate = useStoreData('originCoordinate') as Position;
  const terrains = useStoreData('terrains');

  if (!marker) return null;

  const coordinate: Position = [marker.longitude, marker.latitude];
  const relative = getRelativePosition(coordinate, originCoordinate);
  const terrainHeight = getTerrainHeightAt(
    new THREE.Vector3(relative.x, 0, relative.z),
    originCoordinate,
    terrains as never,
  );
  const baseY = terrainHeight ?? relative.y;

  return <group position={[relative.x, baseY, relative.z]}>
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.4, 0]} renderOrder={5}>
      <ringGeometry args={[4, 6, 32]} />
      <meshBasicMaterial color="#ff4081" depthTest={false} />
    </mesh>
    <mesh position={[0, 0.5, 0]} renderOrder={5}>
      <sphereGeometry args={[1.5, 12, 12]} />
      <meshBasicMaterial color="#ff4081" depthTest={false} />
    </mesh>
    <mesh position={[0, 12, 0]} renderOrder={5}>
      <cylinderGeometry args={[0.35, 0.1, 22, 8]} />
      <meshBasicMaterial color="#ff4081" depthTest={false} />
    </mesh>
    <Html
      position={[0, 26, 0]}
      center
      zIndexRange={[5, 0]}
      style={{ pointerEvents: 'none' }}
    >
      <div style={{
        padding: '3px 6px',
        borderRadius: 4,
        background: 'rgba(0,0,0,0.82)',
        color: '#fff',
        font: '11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
        userSelect: 'none',
      }}>
        緯度: {marker.latitude.toFixed(6)}<br />
        経度: {marker.longitude.toFixed(6)}
      </div>
    </Html>
  </group>;
}
