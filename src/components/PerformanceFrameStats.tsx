import { useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  publishPerformance,
  recordFrame,
  startPerformanceObserver,
} from '@/lib/client/performance';

export default function PerformanceFrameStats() {
  useEffect(() => {
    startPerformanceObserver();
    const interval = setInterval(publishPerformance, 2000);
    return () => clearInterval(interval);
  }, []);

  useFrame((state, delta) => {
    recordFrame(delta, state.gl);
  });

  return null;
}
