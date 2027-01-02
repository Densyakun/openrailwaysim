import * as THREE from 'three';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useLoader, useThree } from '@react-three/fiber';
import { useSnapshot } from 'valtio';
import { ErrorBoundary } from 'react-error-boundary';
import { merc } from '@/lib/terrain';
import {
  getCoordinateFromRelativePosition,
  getRelativePosition,
} from '@/lib/gis';
import { useStoreData } from '@/lib/client/useStoreData';
import { aerialPhotoState } from '@/lib/client/aerialPhoto';
import { cameraControlsState } from './cameras-and-controls/CameraControls';
import type { Position } from 'geojson';

const AERIAL_TILE_URL = (zoom: number, x: number, y: number) =>
  `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${zoom}/${x}/${y}.jpg`;

function getTileZoom(diagonal: number) {
  if (1800 < diagonal) return 15;
  if (900 < diagonal) return 16;
  if (400 < diagonal) return 17;
  return 18;
}

function getTileRange(
  target: THREE.Vector3,
  originCoordinate: Position,
  diagonal: number,
) {
  const zoom = getTileZoom(diagonal);
  const targetCoordinate = getCoordinateFromRelativePosition(target, originCoordinate);
  const centerPx = merc.px(targetCoordinate as [number, number], zoom) as [number, number];
  const tileCount = 2 ** zoom;
  const tileMeters = 40075016.686
    * Math.cos(targetCoordinate[1] * Math.PI / 180) / tileCount;
  const radiusPx = (diagonal * 0.65 / tileMeters) * 256 + 256;
  const minX = Math.max(0, Math.floor((centerPx[0] - radiusPx) / 256));
  const maxX = Math.min(tileCount - 1, Math.floor((centerPx[0] + radiusPx) / 256));
  const minY = Math.max(0, Math.floor((centerPx[1] - radiusPx) / 256));
  const maxY = Math.min(tileCount - 1, Math.floor((centerPx[1] + radiusPx) / 256));
  return { zoom, minX, maxX, minY, maxY };
}

function AerialPhotoTile({
  zoom,
  tileX,
  tileY,
  originCoordinate,
}: {
  zoom: number;
  tileX: number;
  tileY: number;
  originCoordinate: Position;
}) {
  const texture = useLoader(
    THREE.TextureLoader,
    AERIAL_TILE_URL(zoom, tileX, tileY),
  );

  useEffect(() => {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
  }, [texture]);

  const geometry = useMemo(() => {
    const northwest = getRelativePosition(
      merc.ll([tileX * 256, tileY * 256], zoom) as Position,
      originCoordinate,
    );
    const northeast = getRelativePosition(
      merc.ll([(tileX + 1) * 256, tileY * 256], zoom) as Position,
      originCoordinate,
    );
    const southeast = getRelativePosition(
      merc.ll([(tileX + 1) * 256, (tileY + 1) * 256], zoom) as Position,
      originCoordinate,
    );
    const southwest = getRelativePosition(
      merc.ll([tileX * 256, (tileY + 1) * 256], zoom) as Position,
      originCoordinate,
    );
    const positions = new Float32Array([
      northwest.x, 0, northwest.z,
      southwest.x, 0, southwest.z,
      southeast.x, 0, southeast.z,
      northwest.x, 0, northwest.z,
      southeast.x, 0, southeast.z,
      northeast.x, 0, northeast.z,
    ]);
    const uvs = new Float32Array([
      0, 1,
      0, 0,
      1, 0,
      0, 1,
      1, 0,
      1, 1,
    ]);
    const bufferGeometry = new THREE.BufferGeometry();
    bufferGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    bufferGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    bufferGeometry.computeVertexNormals();
    return bufferGeometry;
  }, [zoom, tileX, tileY, originCoordinate]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  return <mesh
    geometry={geometry}
    renderOrder={-100}
    frustumCulled={false}
  >
    <meshBasicMaterial
      map={texture}
      depthTest={false}
      depthWrite={false}
      toneMapped={false}
    />
  </mesh>;
}

function AerialPhotoTileWithBoundary(props: {
  zoom: number;
  tileX: number;
  tileY: number;
  originCoordinate: Position;
}) {
  return <ErrorBoundary fallback={null}>
    <Suspense fallback={null}>
      <AerialPhotoTile {...props} />
    </Suspense>
  </ErrorBoundary>;
}

function AerialPhotoLayerContent() {
  const originCoordinate = useStoreData('originCoordinate') as Position;
  const camera = useThree(state => state.camera);
  const [tiles, setTiles] = useState<{
    zoom: number;
    keys: string[];
  } | null>(null);
  const lastUpdate = useRef(0);

  useFrame(() => {
    const now = performance.now();
    if (now - lastUpdate.current < 200) return;
    lastUpdate.current = now;
    const orthographic = camera as THREE.OrthographicCamera;
    if (!orthographic.isOrthographicCamera) return;
    const width = (orthographic.right - orthographic.left)
      / Math.max(1, orthographic.zoom);
    const height = (orthographic.top - orthographic.bottom)
      / Math.max(1, orthographic.zoom);
    const diagonal = Math.hypot(width, height);
    const range = getTileRange(cameraControlsState.target, originCoordinate, diagonal);
    const keys: string[] = [];
    for (let tileY = range.minY; tileY <= range.maxY; tileY++) {
      for (let tileX = range.minX; tileX <= range.maxX; tileX++) {
        keys.push(`${tileX}/${tileY}`);
        if (48 < keys.length) break;
      }
      if (48 < keys.length) break;
    }
    setTiles(previous => {
      if (previous && previous.zoom === range.zoom
        && previous.keys.length === keys.length
        && previous.keys.every((key, index) => key === keys[index])) {
        return previous;
      }
      return { zoom: range.zoom, keys };
    });
  });

  return <>
    {tiles?.keys.map(key => {
      const [tileX, tileY] = key.split('/').map(Number);
      return <AerialPhotoTileWithBoundary
        key={`${tiles.zoom}/${key}`}
        zoom={tiles.zoom}
        tileX={tileX}
        tileY={tileY}
        originCoordinate={originCoordinate}
      />;
    })}
  </>;
}

export default function AerialPhotoLayer() {
  const { visible } = useSnapshot(aerialPhotoState);
  if (!visible) return null;
  return <AerialPhotoLayerContent />;
}
