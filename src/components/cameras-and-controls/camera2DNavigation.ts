let northUpResetRequested = false

export function request2DNavigationNorthUp() {
  northUpResetRequested = true
}

export function consume2DNavigationNorthUpRequest() {
  if (!northUpResetRequested) return false
  northUpResetRequested = false
  return true
}

export function clear2DNavigationNorthUpRequest() {
  northUpResetRequested = false
}
