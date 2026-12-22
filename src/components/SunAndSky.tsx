import * as React from 'react'
import * as THREE from 'three'
import { useFrame, useThree } from '@react-three/fiber'
import { Environment, Sky } from '@react-three/drei'
import FollowCamera, { state as followCameraState } from './cameras-and-controls/FollowCamera'
import { subscribe, useSnapshot } from 'valtio'
import { guiState, lightingIsForEditing } from '@/lib/client/gui'
import { lightingState } from '@/lib/client/lighting'
import { trainsState } from '@/lib/client/trains'
import { coordinateToEuler } from '@/lib/gis'
import { store } from '@/lib/game'

export const skyDistanceHalf = 149600000000

export const maxAmbientLightIntensity = 0.1

export const directionalLightCameraSize = 1000
export const directionalLightDistance = 10000000

const shadowDirectionDotThreshold = Math.cos(0.001)

function getSunPosition() {
  const originCoordinateEuler = coordinateToEuler(store.data.originCoordinate)

  return new THREE.Vector3(
    Math.sin(lightingState.azimuth + originCoordinateEuler.z) * Math.cos(lightingState.elevation),
    Math.sin(lightingState.elevation),
    -Math.cos(lightingState.azimuth + originCoordinateEuler.z) * Math.cos(lightingState.elevation)
  )
}

export default function SunAndSky() {
  const { selectedTab } = useSnapshot(guiState);
  useSnapshot(trainsState);
  const gl = useThree(state => state.gl);

  const ambientLightRef = React.useRef<THREE.AmbientLight>(null)

  const directionalLightRef = React.useRef<THREE.DirectionalLight>(null)
  const lastShadowSunPositionRef = React.useRef(new THREE.Vector3())
  const skyRef = React.useRef<THREE.Mesh>(null)
  const sunPosition = React.useMemo(() => getSunPosition(), [])
  const sunSkyPosition = React.useMemo(() => sunPosition.clone(), [sunPosition])

  React.useEffect(() => {
    if (!directionalLightRef.current) return

    lightingState.directionalLight.value = directionalLightRef.current
    directionalLightRef.current.shadow.mapSize.width = 4096
    directionalLightRef.current.shadow.mapSize.height = 4096
    directionalLightRef.current.shadow.camera.far = directionalLightDistance * 2
    directionalLightRef.current.shadow.camera.left = -directionalLightCameraSize
    directionalLightRef.current.shadow.camera.bottom = -directionalLightCameraSize
    directionalLightRef.current.shadow.camera.right = directionalLightCameraSize
    directionalLightRef.current.shadow.camera.top = directionalLightCameraSize
    gl.shadowMap.needsUpdate = true
  }, [gl])

  React.useEffect(() => {
    const shadowMap = gl.shadowMap
    const previousAutoUpdate = shadowMap.autoUpdate
    shadowMap.autoUpdate = false
    shadowMap.needsUpdate = true

    const unsubscribe = subscribe(store.data, ops => {
      for (const op of ops) {
        const root = op[1][0]
        if (root === 'nowDate' || root === 'trains') continue
        shadowMap.needsUpdate = true
        break
      }
    })

    return () => {
      unsubscribe()
      shadowMap.autoUpdate = previousAutoUpdate
    }
  }, [gl])

  React.useEffect(() => {
    gl.shadowMap.needsUpdate = true
  }, [gl, selectedTab])

  useFrame(() => {
    const nowDate = new Date(store.data.nowDate)
    const timeAngle = (nowDate.getTime() - Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate())) * Math.PI / 43200000
    lightingState.azimuth = timeAngle
    lightingState.elevation = timeAngle + coordinateToEuler(store.data.originCoordinate).y - Math.PI / 2

    sunPosition.copy(getSunPosition())

    sunSkyPosition.copy(sunPosition)
    const followPosition = followCameraState.groupThatIsTracking.value?.position
    if (followPosition)
      sunSkyPosition.addScaledVector(followPosition, 1 / skyDistanceHalf)

    const skyMaterial = skyRef.current?.material as THREE.ShaderMaterial | undefined
    const skySunPosition = skyMaterial?.uniforms?.sunPosition?.value as THREE.Vector3 | undefined
    skySunPosition?.copy(sunSkyPosition)

    if (
      lastShadowSunPositionRef.current.lengthSq() === 0
      || lastShadowSunPositionRef.current.dot(sunPosition) < shadowDirectionDotThreshold
    ) {
      lastShadowSunPositionRef.current.copy(sunPosition)
      gl.shadowMap.needsUpdate = true
    }

    const lightingIsForEditing_ = lightingIsForEditing(selectedTab);
    ambientLightRef.current!.intensity = lightingIsForEditing_
      ? 1
      : ((sunPosition.y + 1) * maxAmbientLightIntensity / 2);
    directionalLightRef.current!.intensity = lightingIsForEditing_
      ? 0
      : Math.max(0, Math.min(1, sunPosition.y * 18));

    directionalLightRef.current!.position.copy(sunPosition).multiplyScalar(directionalLightDistance)
  })

  return (
    <>
      <ambientLight ref={ambientLightRef} />
      <directionalLight
        ref={directionalLightRef}
        castShadow
      />
      {lightingIsForEditing(selectedTab) && (
        // Orthographic投影ではCubeTextureの背景が小さなキューブとして描画されるため、単色背景にする
        <color attach="background" args={["#808080"]} />
      )}
      <FollowCamera>
        {lightingIsForEditing(selectedTab)
          ? <Environment background={false} />
          : <Sky
            ref={skyRef}
            distance={skyDistanceHalf * 2}
            sunPosition={sunSkyPosition}
          />
        }
      </FollowCamera>
    </>
  )
}
