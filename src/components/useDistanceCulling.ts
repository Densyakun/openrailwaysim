import { useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { cameraControlsState } from './cameras-and-controls/CameraControls';
import { measurePerformance } from '@/lib/client/performance';

/**
 * カメラ位置または注視点から一定距離以内にあるIDだけを返す。
 * 位置が null のものは常に表示対象として扱う。
 */
export function useDistanceCulling(
  positions: { [id: string]: THREE.Vector3 | null | undefined },
  distance: number,
  name = "Distance culling",
) {
  const camera = useThree(state => state.camera);
  const [visibleIds, setVisibleIds] = useState<Set<string>>(() => new Set());
  const positionsRef = useRef(positions);
  const visibleIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const lastCheckRef = useRef(-Infinity);
  const lastPositionsRef = useRef<{
    camera: THREE.Vector3;
    target: THREE.Vector3;
    viewExtent: number;
  } | null>(null);

  if (positionsRef.current !== positions) {
    positionsRef.current = positions;
    initializedRef.current = false;
    lastCheckRef.current = -Infinity;
  }

  useFrame(({ clock }) => {
    if (clock.elapsedTime - lastCheckRef.current < 0.5) return;
    lastCheckRef.current = clock.elapsedTime;

    const target = cameraControlsState.target;
    let viewExtent = 0;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const orthographic = camera as THREE.OrthographicCamera;
      viewExtent = Math.max(
        (orthographic.right - orthographic.left) / orthographic.zoom,
        (orthographic.top - orthographic.bottom) / orthographic.zoom,
      );
    } else {
      const perspective = camera as THREE.PerspectiveCamera;
      const targetDistance = camera.position.distanceTo(target);
      const viewHeight = 2 * targetDistance * Math.tan(perspective.fov * Math.PI / 360);
      viewExtent = Math.max(viewHeight, viewHeight * perspective.aspect);
    }

    const previous = lastPositionsRef.current;
    if (
      initializedRef.current
      && previous
      && Math.hypot(
        camera.position.x - previous.camera.x,
        camera.position.z - previous.camera.z,
      ) < 10
      && Math.hypot(
        target.x - previous.target.x,
        target.z - previous.target.z,
      ) < 10
      && Math.abs(viewExtent - previous.viewExtent) <= Math.max(10, previous.viewExtent * 0.05)
    ) return;

    lastPositionsRef.current = {
      camera: new THREE.Vector3(camera.position.x, 0, camera.position.z),
      target: new THREE.Vector3(target.x, 0, target.z),
      viewExtent,
    };

    // ズームアウト時は画面内の範囲に合わせてカリング距離を広げる
    measurePerformance(name, () => {
      const effectiveDistance = Math.max(distance, viewExtent * 0.8);
      const distanceSquared = effectiveDistance * effectiveDistance;
      const next = new Set<string>();
      for (const [id, position] of Object.entries(positionsRef.current)) {
        if (!position) {
          next.add(id);
          continue;
        }
        const cameraDx = camera.position.x - position.x;
        const cameraDz = camera.position.z - position.z;
        const targetDx = target.x - position.x;
        const targetDz = target.z - position.z;
        const nearestDistanceSquared = Math.min(
          cameraDx * cameraDx + cameraDz * cameraDz,
          targetDx * targetDx + targetDz * targetDz,
        );
        if (nearestDistanceSquared <= distanceSquared) next.add(id);
      }

      const activeIds = initializedRef.current ? visibleIdsRef.current : new Set<string>();
      const changed = !initializedRef.current
        || activeIds.size !== next.size
        || Array.from(next).some(id => !activeIds.has(id));
      initializedRef.current = true;
      if (changed) {
        visibleIdsRef.current = next;
        setVisibleIds(next);
      }
    });
  });

  return visibleIds;
}
