import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';

export type CameraInertiaSample = {
  time: number;
  target: THREE.Vector3;
  spherical: THREE.Spherical;
  zoom: number;
};

export type CameraInertiaVelocity = {
  pan: THREE.Vector3;
  theta: number;
  phi: number;
  radius: number;
  zoom: number;
};

export type CameraInertiaInteraction = {
  last: CameraInertiaSample;
  velocity: CameraInertiaVelocity;
};

export type CameraInertia = {
  velocity: CameraInertiaVelocity;
};

const VELOCITY_BLEND = 0.5;
const INERTIA_DECAY = 5;
const MAX_FRAME_DELTA = 0.1;

const MIN_PAN_SPEED = 0.05;
const MIN_ANGLE_SPEED = 0.01;
const MIN_RADIUS_SPEED = 0.5;
const MIN_ZOOM_SPEED = 0.05;

const resetListeners = new Set<() => void>();

export function addCameraInertiaResetListener(listener: () => void) {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

export function requestCameraInertiaReset() {
  resetListeners.forEach(listener => listener());
}

function normalizeAngleDelta(delta: number) {
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}

export function createCameraInertiaVelocity(): CameraInertiaVelocity {
  return {
    pan: new THREE.Vector3(),
    theta: 0,
    phi: 0,
    radius: 0,
    zoom: 0,
  };
}

export function captureCameraInertiaSample(
  camera: THREE.Camera & { zoom?: number },
  controls: OrbitControlsImpl,
  time: number,
): CameraInertiaSample {
  const target = controls.target.clone();
  const offset = camera.position.clone().sub(target);
  const spherical = new THREE.Spherical().setFromVector3(offset);
  return {
    time,
    target,
    spherical,
    zoom: camera.zoom ?? 1,
  };
}

export function createCameraInertiaInteraction(
  sample: CameraInertiaSample,
): CameraInertiaInteraction {
  return {
    last: sample,
    velocity: createCameraInertiaVelocity(),
  };
}

export function updateCameraInertiaVelocity(
  interaction: CameraInertiaInteraction,
  sample: CameraInertiaSample,
) {
  const dt = (sample.time - interaction.last.time) / 1000;
  if (dt <= 0.0005) return;

  const previous = interaction.last;
  const instantPan = sample.target.clone().sub(previous.target).multiplyScalar(1 / dt);
  const instantTheta = normalizeAngleDelta(
    sample.spherical.theta - previous.spherical.theta,
  ) / dt;
  const instantPhi = (sample.spherical.phi - previous.spherical.phi) / dt;
  const instantRadius = (sample.spherical.radius - previous.spherical.radius) / dt;
  const instantZoom = (sample.zoom - previous.zoom) / dt;

  const velocity = interaction.velocity;
  velocity.pan.lerp(instantPan, VELOCITY_BLEND);
  velocity.theta += (instantTheta - velocity.theta) * VELOCITY_BLEND;
  velocity.phi += (instantPhi - velocity.phi) * VELOCITY_BLEND;
  velocity.radius += (instantRadius - velocity.radius) * VELOCITY_BLEND;
  velocity.zoom += (instantZoom - velocity.zoom) * VELOCITY_BLEND;

  interaction.last = sample;
}

export function isCameraInertiaSignificant(velocity: CameraInertiaVelocity) {
  return velocity.pan.length() > MIN_PAN_SPEED
    || Math.abs(velocity.theta) > MIN_ANGLE_SPEED
    || Math.abs(velocity.phi) > MIN_ANGLE_SPEED
    || Math.abs(velocity.radius) > MIN_RADIUS_SPEED
    || Math.abs(velocity.zoom) > MIN_ZOOM_SPEED;
}

export function applyCameraInertia(
  inertia: CameraInertia,
  camera: THREE.Camera & { zoom?: number },
  controls: OrbitControlsImpl,
  delta: number,
  is2D: boolean,
) {
  const dt = Math.min(Math.max(delta, 0), MAX_FRAME_DELTA);
  if (dt <= 0) return true;

  const velocity = inertia.velocity;

  if (is2D) {
    controls.target.addScaledVector(velocity.pan, dt);
  } else {
    const target = controls.target;
    const offset = camera.position.clone().sub(target);
    const spherical = new THREE.Spherical().setFromVector3(offset);

    target.addScaledVector(velocity.pan, dt);
    spherical.theta += velocity.theta * dt;
    spherical.phi = THREE.MathUtils.clamp(
      spherical.phi + velocity.phi * dt,
      controls.minPolarAngle + 1e-4,
      controls.maxPolarAngle - 1e-4,
    );
    spherical.radius = Math.max(
      1e-3,
      THREE.MathUtils.clamp(
        spherical.radius + velocity.radius * dt,
        controls.minDistance,
        controls.maxDistance,
      ),
    );
    offset.setFromSpherical(spherical);
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
  }

  if (camera.zoom !== undefined && Math.abs(velocity.zoom) > 1e-6) {
    const nextZoom = THREE.MathUtils.clamp(
      camera.zoom + velocity.zoom * dt,
      controls.minZoom,
      controls.maxZoom,
    );
    if (nextZoom !== camera.zoom) {
      camera.zoom = nextZoom;
      if ((camera as THREE.OrthographicCamera).isOrthographicCamera)
        (camera as THREE.OrthographicCamera).updateProjectionMatrix();
    }
  }

  const decay = Math.exp(-INERTIA_DECAY * dt);
  velocity.pan.multiplyScalar(decay);
  velocity.theta *= decay;
  velocity.phi *= decay;
  velocity.radius *= decay;
  velocity.zoom *= decay;

  return isCameraInertiaSignificant(velocity);
}
