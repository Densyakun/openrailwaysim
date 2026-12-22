let lastCameraMovementTime = 0;

function nowMs() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function markCameraMovement() {
  lastCameraMovementTime = nowMs();
}

export function isCameraMoving(thresholdMs = 350) {
  return lastCameraMovementTime > 0 && nowMs() - lastCameraMovementTime < thresholdMs;
}
