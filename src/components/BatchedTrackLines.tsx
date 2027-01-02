import * as THREE from 'three';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';

export default function BatchedTrackLines({
  points,
  colors,
  highlightPoints,
  highlightColors,
  highlightLineWidth = 6,
  lineWidth = 1,
  onPointerOver,
  onPointerMove,
  onPointerOut,
  onClick,
}: {
  points: THREE.Vector3[];
  colors: THREE.Color[];
  highlightPoints?: THREE.Vector3[];
  highlightColors?: THREE.Color[];
  highlightLineWidth?: number;
  lineWidth?: number;
  onPointerOver?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerMove?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut?: (event: ThreeEvent<PointerEvent>) => void;
  onClick?: (event: ThreeEvent<MouseEvent>) => void;
}) {
  if (!points.length) return null;

  return <>
    {highlightPoints && highlightColors && highlightPoints.length > 0 && <Line
      points={highlightPoints}
      vertexColors={highlightColors}
      lineWidth={highlightLineWidth}
      segments
      depthWrite={false}
      renderOrder={0}
    />}
    <Line
      points={points}
      vertexColors={colors}
      lineWidth={lineWidth}
      segments
      renderOrder={1}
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
