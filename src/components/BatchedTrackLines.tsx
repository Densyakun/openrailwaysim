import * as THREE from 'three';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';

export default function BatchedTrackLines({
  points,
  colors,
  onPointerOver,
  onPointerMove,
  onPointerOut,
  onClick,
}: {
  points: THREE.Vector3[];
  colors: THREE.Color[];
  onPointerOver?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerMove?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut?: (event: ThreeEvent<PointerEvent>) => void;
  onClick?: (event: ThreeEvent<MouseEvent>) => void;
}) {
  if (!points.length) return null;

  return <>
    <Line
      points={points}
      vertexColors={colors}
      lineWidth={1}
      segments
    />
    <Line
      points={points}
      lineWidth={48}
      segments
      transparent
      opacity={0}
      depthWrite={false}
      onPointerOver={onPointerOver}
      onPointerMove={onPointerMove}
      onPointerOut={onPointerOut}
      onClick={onClick}
    />
  </>;
}
