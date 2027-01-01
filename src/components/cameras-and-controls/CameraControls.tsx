import * as React from 'react'
import * as THREE from 'three'
import { OrbitControls as OrbitControlsImpl, MapControls as MapControlsImpl } from 'three-stdlib'
import { MapControls, OrbitControls } from '@react-three/drei'
import { proxy, ref, useSnapshot } from 'valtio'
import { camerasState } from './Cameras'
import { useFrame, useThree } from '@react-three/fiber'
import { trainsTabPanelState } from '@/lib/client/trains'
import { guiState } from '@/lib/client/gui'
import { measurePerformance } from '@/lib/client/performance'
import {
  clear2DNavigationNorthUpRequest,
  consume2DNavigationNorthUpRequest,
} from './camera2DNavigation'
import { markCameraMovement } from './cameraMotion'
import {
  addCameraInertiaResetListener,
  applyCameraInertia,
  captureCameraInertiaSample,
  createCameraInertiaInteraction,
  isCameraInertiaSignificant,
  updateCameraInertiaVelocity,
  type CameraInertia,
  type CameraInertiaInteraction,
} from './cameraInertia'

export type ControlsRefs = {
  [key: string]: OrbitControlsImpl
}

export const cameraControlsModeState = proxy<{ mainControlsKey: string }>({
  mainControlsKey: "orbitControls",
})

export const cameraControlsState = proxy<{
  mainControlsKey: string;
  controlsRefs: ControlsRefs;
  target: THREE.Vector3;
  savedWorldState?: {
    position: THREE.Vector3;
    target: THREE.Vector3;
    controlsKey: string;
  };
}>({
  mainControlsKey: "orbitControls",
  controlsRefs: ref<ControlsRefs>({}),
  target: new THREE.Vector3(),
})

const INERTIA_ROTATION_DECAY = 5;
const INERTIA_ROTATION_STOP_SPEED = 0.005;

export default function CameraControls() {
  const { cameraRefs, mainCameraKey } = useSnapshot(camerasState)
  const { mainControlsKey } = useSnapshot(cameraControlsModeState)
  const { editingTrainFormat } = useSnapshot(trainsTabPanelState);
  const { selectedTab } = useSnapshot(guiState);
  const { camera, gl, invalidate } = useThree();

  const isPreviewMode = !!editingTrainFormat && selectedTab === "trains";
  const is2DEditing = mainCameraKey === "orthographicCamera"
    && (
      selectedTab === "featureCollections"
      || selectedTab === "tracks"
      || selectedTab === "switches"
    );
  const activeControlsKey = isPreviewMode ? "orbitControls" : mainControlsKey;

  const orbitControlsRef = React.useRef<OrbitControlsImpl | null>(null);
  const mapControlsRef = React.useRef<MapControlsImpl | null>(null);
  const lastTarget = React.useRef(new THREE.Vector3());
  const topDownHeightRef = React.useRef(0);
  const rotation2DAngleRef = React.useRef(0);
  const saved3DViewRef = React.useRef<{
    horizontalRadius: number;
    verticalOffset: number;
  } | null>(null);
  const was2DEditingRef = React.useRef(false);
  const rotationInertiaRef = React.useRef(0);
  const rotationDragRef = React.useRef<{
    pointerId: number | null;
    lastX: number;
    lastTime: number;
    velocity: number;
  }>({
    pointerId: null,
    lastX: 0,
    lastTime: 0,
    velocity: 0,
  });
  const pointerDownRef = React.useRef(false);
  const interactionRef = React.useRef<CameraInertiaInteraction | null>(null);
  const inertiaRef = React.useRef<CameraInertia | null>(null);
  const lastCameraMotionRef = React.useRef<{
    position: THREE.Vector3;
    target: THREE.Vector3;
    zoom: number;
  } | null>(null);
  const is2DEditingRef = React.useRef(false);
  is2DEditingRef.current = is2DEditing;
  const activeCameraRef = React.useRef<(THREE.Camera & { zoom?: number }) | null>(null);
  const currentCamera = cameraRefs[mainCameraKey] as (THREE.Camera & { zoom?: number }) | undefined;
  activeCameraRef.current = currentCamera ?? null;

  const getActiveControls = React.useCallback(() => {
    return activeControlsKey === "mapControls"
      ? mapControlsRef.current
      : orbitControlsRef.current;
  }, [activeControlsKey]);

  React.useEffect(() => {
    interactionRef.current = null;
    inertiaRef.current = null;
    rotationInertiaRef.current = 0;
    rotationDragRef.current.pointerId = null;
    rotationDragRef.current.velocity = 0;
  }, [activeControlsKey, mainCameraKey, is2DEditing, isPreviewMode]);

  React.useEffect(() => addCameraInertiaResetListener(() => {
    interactionRef.current = null;
    inertiaRef.current = null;
    rotationInertiaRef.current = 0;
  }), []);

  React.useEffect(() => {
    const element = gl.domElement;
    let activePointerId: number | null = null;
    let lastX = 0;

    const isRotateButton = (event: PointerEvent) =>
      event.button === 2 || (event.button === 0 && event.shiftKey);

    const handlePointerDown = (event: PointerEvent) => {
      pointerDownRef.current = true;
      rotationInertiaRef.current = 0;
      inertiaRef.current = null;
      interactionRef.current = null;
      if (!is2DEditingRef.current || !isRotateButton(event)) return;
      activePointerId = event.pointerId;
      lastX = event.clientX;
      rotationDragRef.current = {
        pointerId: event.pointerId,
        lastX: event.clientX,
        lastTime: performance.now(),
        velocity: 0,
      };
      element.setPointerCapture?.(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (activePointerId !== event.pointerId) return;
      const now = performance.now();
      const deltaX = event.clientX - lastX;
      lastX = event.clientX;
      const drag = rotationDragRef.current;
      const dt = (now - drag.lastTime) / 1000;
      const angleDelta = -deltaX * 0.01;
      rotation2DAngleRef.current += angleDelta;
      if (dt > 0.0005) {
        const instantaneousVelocity = angleDelta / dt;
        drag.velocity += (instantaneousVelocity - drag.velocity) * 0.5;
        drag.lastTime = now;
      }
      markCameraMovement();
      event.preventDefault();
      event.stopPropagation();
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (activePointerId !== event.pointerId) return;
      activePointerId = null;
      const drag = rotationDragRef.current;
      const elapsed = performance.now() - drag.lastTime;
      rotationInertiaRef.current = elapsed < 100 ? drag.velocity : 0;
      drag.pointerId = null;
      drag.velocity = 0;
      pointerDownRef.current = false;
      element.releasePointerCapture?.(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    };

    const handleWindowPointerUp = () => {
      pointerDownRef.current = false;
    };

    const handleContextMenu = (event: MouseEvent) => {
      if (is2DEditingRef.current) event.preventDefault();
    };

    element.addEventListener('pointerdown', handlePointerDown, true);
    element.addEventListener('pointermove', handlePointerMove, true);
    element.addEventListener('pointerup', handlePointerUp, true);
    element.addEventListener('pointercancel', handlePointerUp, true);
    element.addEventListener('contextmenu', handleContextMenu, true);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerUp);
    return () => {
      element.removeEventListener('pointerdown', handlePointerDown, true);
      element.removeEventListener('pointermove', handlePointerMove, true);
      element.removeEventListener('pointerup', handlePointerUp, true);
      element.removeEventListener('pointercancel', handlePointerUp, true);
      element.removeEventListener('contextmenu', handleContextMenu, true);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerUp);
    };
  }, [gl]);

  const syncTarget = React.useCallback((controls: OrbitControlsImpl | MapControlsImpl) => {
    if (lastTarget.current.distanceToSquared(controls.target) < 1e-8) return;
    lastTarget.current.copy(controls.target);
    cameraControlsState.target = controls.target.clone();
  }, []);

  const applyTarget = React.useCallback((controls: OrbitControlsImpl | MapControlsImpl) => {
    controls.target.copy(lastTarget.current);
    controls.update();
  }, []);

  const orbitControlsCallback = React.useCallback((controls: OrbitControlsImpl | null) => {
    orbitControlsRef.current = controls;
    if (controls) {
      cameraControlsState.controlsRefs["orbitControls"] = controls;
      applyTarget(controls);
    } else {
      delete cameraControlsState.controlsRefs["orbitControls"];
    }
  }, [applyTarget]);

  const mapControlsCallback = React.useCallback((controls: MapControlsImpl | null) => {
    mapControlsRef.current = controls;
    if (controls) {
      cameraControlsState.controlsRefs["mapControls"] = controls;
      applyTarget(controls);
    } else {
      delete cameraControlsState.controlsRefs["mapControls"];
    }
  }, [applyTarget]);

  const handleOrbitChange = React.useCallback(() => {
    const controls = orbitControlsRef.current;
    if (controls) syncTarget(controls);
  }, [syncTarget]);

  const handleMapChange = React.useCallback(() => {
    const controls = mapControlsRef.current;
    if (controls) syncTarget(controls);
  }, [syncTarget]);

  const handleControlsStart = React.useCallback(() => {
    inertiaRef.current = null;
    const controls = getActiveControls();
    const activeCamera = activeCameraRef.current;
    if (
      !controls
      || !activeCamera
      || !pointerDownRef.current
    ) {
      interactionRef.current = null;
      return;
    }
    interactionRef.current = createCameraInertiaInteraction(
      captureCameraInertiaSample(activeCamera, controls, performance.now()),
    );
  }, [getActiveControls]);

  const handleControlsEnd = React.useCallback(() => {
    const interaction = interactionRef.current;
    interactionRef.current = null;
    if (!interaction || !pointerDownRef.current) {
      inertiaRef.current = null;
      return;
    }
    const controls = getActiveControls();
    const activeCamera = activeCameraRef.current;
    if (!controls || !activeCamera) {
      inertiaRef.current = null;
      return;
    }
    updateCameraInertiaVelocity(
      interaction,
      captureCameraInertiaSample(activeCamera, controls, performance.now()),
    );
    inertiaRef.current = isCameraInertiaSignificant(interaction.velocity)
      ? { velocity: interaction.velocity }
      : null;
  }, [getActiveControls]);

  React.useEffect(() => {
    const perspectiveCamera = cameraRefs["perspectiveCamera"] as THREE.PerspectiveCamera | undefined;
    const controls = getActiveControls();
    const target = controls?.target ?? lastTarget.current;

    if (is2DEditing && !was2DEditingRef.current) {
      if (perspectiveCamera) {
        const dx = perspectiveCamera.position.x - target.x;
        const dz = perspectiveCamera.position.z - target.z;
        const horizontalRadius = Math.hypot(dx, dz);
        if (1e-4 < horizontalRadius) {
          rotation2DAngleRef.current = Math.atan2(dx, dz);
          saved3DViewRef.current = {
            horizontalRadius,
            verticalOffset: perspectiveCamera.position.y - target.y,
          };
        }
        topDownHeightRef.current = Math.max(
          100,
          perspectiveCamera.position.distanceTo(target),
        );
      }
      rotationInertiaRef.current = 0;
      invalidate();
    } else if (!is2DEditing && was2DEditingRef.current) {
      const saved = saved3DViewRef.current;
      if (saved && perspectiveCamera) {
        const angle = rotation2DAngleRef.current;
        perspectiveCamera.position.set(
          target.x + Math.sin(angle) * saved.horizontalRadius,
          target.y + saved.verticalOffset,
          target.z + Math.cos(angle) * saved.horizontalRadius,
        );
        perspectiveCamera.up.set(0, 1, 0);
        if (controls) {
          controls.target.copy(target);
          controls.update();
        }
        perspectiveCamera.lookAt(target);
        perspectiveCamera.updateMatrixWorld();
      }
      saved3DViewRef.current = null;
      topDownHeightRef.current = 0;
      rotationInertiaRef.current = 0;
      invalidate();
    }
    was2DEditingRef.current = is2DEditing;
  }, [is2DEditing, cameraRefs, getActiveControls, invalidate]);

  React.useEffect(() => {
    const controls = getActiveControls();
    if (!controls) return;

    if (isPreviewMode) {
      if (!cameraControlsState.savedWorldState) {
        cameraControlsState.savedWorldState = {
          position: camera.position.clone(),
          target: lastTarget.current.clone(),
          controlsKey: activeControlsKey
        };

        lastTarget.current.set(0, 0, 0);
        controls.target.set(0, 0, 0);
        camera.position.set(-20, 20, -20);
        controls.update();
      }
    } else if (cameraControlsState.savedWorldState) {
      const { position, target } = cameraControlsState.savedWorldState;
      lastTarget.current.copy(target);
      camera.position.copy(position);
      controls.target.copy(target);
      controls.update();
      cameraControlsState.savedWorldState = undefined;
    }
  }, [isPreviewMode, activeControlsKey, camera, getActiveControls]);

  useFrame((_, delta) => {
    measurePerformance("Camera update", () => {
      const controls = getActiveControls();
      const activeCamera = activeCameraRef.current;

      if (controls && activeCamera) {
        if (interactionRef.current) {
          updateCameraInertiaVelocity(
            interactionRef.current,
            captureCameraInertiaSample(activeCamera, controls, performance.now()),
          );
        }

        if (!pointerDownRef.current && inertiaRef.current) {
          const shouldContinue = applyCameraInertia(
            inertiaRef.current,
            activeCamera,
            controls,
            delta,
            is2DEditingRef.current,
          );
          if (!shouldContinue) inertiaRef.current = null;
          markCameraMovement();
        }

        if (
          is2DEditingRef.current
          && !pointerDownRef.current
          && rotationDragRef.current.pointerId === null
        ) {
          const rotationVelocity = rotationInertiaRef.current;
          if (rotationVelocity !== 0) {
            const dt = Math.min(Math.max(delta, 0), 0.1);
            if (dt > 0) {
              rotation2DAngleRef.current += rotationVelocity * dt;
              const nextVelocity = rotationVelocity * Math.exp(-INERTIA_ROTATION_DECAY * dt);
              rotationInertiaRef.current = Math.abs(nextVelocity) < INERTIA_ROTATION_STOP_SPEED
                ? 0
                : nextVelocity;
              markCameraMovement();
            }
          }
        } else if (!is2DEditingRef.current) {
          rotationInertiaRef.current = 0;
        }
      }

      if (controls) syncTarget(controls);

      const checkCameraMovement = () => {
        if (!controls || !activeCamera) return;
        const previous = lastCameraMotionRef.current;
        const zoom = activeCamera.zoom ?? 1;
        if (
          !previous
          || previous.position.distanceToSquared(activeCamera.position) > 1e-6
          || previous.target.distanceToSquared(controls.target) > 1e-6
          || Math.abs(previous.zoom - zoom) > 1e-6
        ) {
          lastCameraMotionRef.current = {
            position: activeCamera.position.clone(),
            target: controls.target.clone(),
            zoom,
          };
          markCameraMovement();
        }
      };

      if (!is2DEditing) {
        rotationInertiaRef.current = 0;
        clear2DNavigationNorthUpRequest();
        checkCameraMovement();
        return;
      }

      if (consume2DNavigationNorthUpRequest()) {
        rotation2DAngleRef.current = 0;
        rotationInertiaRef.current = 0;
        markCameraMovement();
      }

      const orthographicCamera = cameraRefs["orthographicCamera"] as THREE.OrthographicCamera | undefined;
      if (!orthographicCamera || !controls) return;

      // 2D編集では常に真上から北を画面上方向にして表示する
      if (topDownHeightRef.current <= 0) {
        const perspectiveCamera = cameraRefs["perspectiveCamera"] as THREE.PerspectiveCamera | undefined;
        topDownHeightRef.current = Math.max(
          100,
          perspectiveCamera ? perspectiveCamera.position.distanceTo(lastTarget.current) : 1000,
        );
      }

      // 真上からの視点を維持したまま、水平面内で回転できるようにする
      orthographicCamera.up.set(0, 0, -1).applyAxisAngle(
        new THREE.Vector3(0, 1, 0),
        rotation2DAngleRef.current,
      );
      const target = controls.target;
      orthographicCamera.position.set(
        target.x,
        target.y + topDownHeightRef.current,
        target.z,
      );
      orthographicCamera.lookAt(target);
      orthographicCamera.updateMatrixWorld();
      checkCameraMovement();
    });
  });

  const controlsMouseButtons = is2DEditing
    ? {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    }
    : isPreviewMode
      ? {
        LEFT: THREE.MOUSE.PAN,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
      }
      : {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN,
      };

  const controlsTouches = is2DEditing || isPreviewMode
    ? {
      ONE: THREE.TOUCH.PAN,
      TWO: THREE.TOUCH.DOLLY_PAN,
    }
    : {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };

  return activeControlsKey === "mapControls" ? (
    <MapControls
      ref={mapControlsCallback}
      makeDefault
      camera={cameraRefs[mainCameraKey] as THREE.Camera}
      zoomSpeed={5}
      minDistance={1}
      enableRotate={!is2DEditing}
      enableDamping={false}
      zoomToCursor={is2DEditing}
      mouseButtons={controlsMouseButtons}
      touches={controlsTouches}
      screenSpacePanning={is2DEditing || !isPreviewMode}
      onChange={handleMapChange}
      onStart={handleControlsStart}
      onEnd={handleControlsEnd}
    />
  ) : (
    <OrbitControls
      ref={orbitControlsCallback}
      makeDefault
      camera={cameraRefs[mainCameraKey] as THREE.Camera}
      zoomSpeed={5}
      minDistance={1}
      enableRotate={!is2DEditing}
      enableDamping={false}
      zoomToCursor={is2DEditing}
      mouseButtons={controlsMouseButtons}
      touches={controlsTouches}
      screenSpacePanning={is2DEditing || !isPreviewMode}
      onChange={handleOrbitChange}
      onStart={handleControlsStart}
      onEnd={handleControlsEnd}
    />
  )
}
