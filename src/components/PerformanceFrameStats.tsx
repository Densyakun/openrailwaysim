import { useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  performanceState,
  publishPerformance,
  recordFrame,
  recordPerformance,
  startPerformanceObserver,
} from '@/lib/client/performance';

export default function PerformanceFrameStats() {
  const gl = useThree(state => state.gl);
  const raycaster = useThree(state => state.raycaster);

  useEffect(() => {
    startPerformanceObserver();
    const interval = setInterval(publishPerformance, 2000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const originalRender = gl.render;
    const context = gl.getContext();
    gl.render = function (scene, camera) {
      if (!performanceState.detailOpen) {
        originalRender.call(this, scene, camera);
        return;
      }

      const startedAt = performance.now();
      originalRender.call(this, scene, camera);
      context.finish();
      recordPerformance('WebGL render', performance.now() - startedAt);
    };
    return () => {
      gl.render = originalRender;
    };
  }, [gl]);

  useEffect(() => {
    const originalIntersectObject = raycaster.intersectObject;
    const wrappedIntersectObject = ((
      object: import('three').Object3D,
      recursive = true,
      intersects: import('three').Intersection[] = [],
    ) => {
      if (!performanceState.detailOpen)
        return originalIntersectObject.call(raycaster, object, recursive, intersects);

      const startedAt = performance.now();
      const result = originalIntersectObject.call(raycaster, object, recursive, intersects);
      recordPerformance('Pointer raycast', performance.now() - startedAt);
      return result;
    }) as typeof raycaster.intersectObject;
    raycaster.intersectObject = wrappedIntersectObject;
    return () => {
      raycaster.intersectObject = originalIntersectObject;
    };
  }, [raycaster]);

  useFrame((state, delta) => {
    recordFrame(delta, state.gl);
  });

  return null;
}
