import * as THREE from 'three'

let cachedMaterial: THREE.MeshStandardMaterial | undefined

function drawFacade(context: CanvasRenderingContext2D) {
  const width = 256
  const height = 192

  context.fillStyle = '#c9c4b8'
  context.fillRect(0, 0, width, height)

  for (let index = 0; index < 500; index++) {
    const x = Math.random() * width
    const y = Math.random() * height
    const alpha = Math.random() * 0.04
    context.fillStyle = Math.random() < 0.5
      ? `rgba(255,255,255,${alpha})`
      : `rgba(0,0,0,${alpha})`
    context.fillRect(x, y, 2, 2)
  }

  const windowWidth = 72
  const windowHeight = 88
  const windowTop = 52

  const drawWindow = (x: number) => {
    context.fillStyle = '#5b5f63'
    context.fillRect(x - 6, windowTop - 6, windowWidth + 12, windowHeight + 12)

    const gradient = context.createLinearGradient(0, windowTop, 0, windowTop + windowHeight)
    gradient.addColorStop(0, '#8ea9b8')
    gradient.addColorStop(0.5, '#627c8b')
    gradient.addColorStop(1, '#465b67')
    context.fillStyle = gradient
    context.fillRect(x, windowTop, windowWidth, windowHeight)

    context.fillStyle = '#d4d0c6'
    context.fillRect(x + windowWidth / 2 - 2, windowTop, 4, windowHeight)
    context.fillRect(x, windowTop + windowHeight / 2 - 2, windowWidth, 4)

    context.fillStyle = 'rgba(255,255,255,0.16)'
    context.beginPath()
    context.moveTo(x + 8, windowTop + 8)
    context.lineTo(x + windowWidth * 0.55, windowTop + 8)
    context.lineTo(x + 8, windowTop + windowHeight * 0.55)
    context.closePath()
    context.fill()
  }

  drawWindow(30)
  drawWindow(154)

  context.fillStyle = 'rgba(0,0,0,0.12)'
  context.fillRect(0, height - 8, width, 8)
  context.fillStyle = 'rgba(255,255,255,0.18)'
  context.fillRect(0, 0, width, 6)
}

function drawRoof(context: CanvasRenderingContext2D) {
  const size = 256

  context.fillStyle = '#6f706e'
  context.fillRect(0, 0, size, size)

  for (let index = 0; index < 4000; index++) {
    const x = Math.random() * size
    const y = Math.random() * size
    const value = Math.random() < 0.5 ? 255 : 0
    context.fillStyle = `rgba(${value},${value},${value},${Math.random() * 0.08})`
    context.fillRect(x, y, 1.5, 1.5)
  }
}

function createBuildingAtlasTexture() {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size

  const context = canvas.getContext('2d')
  if (!context) return undefined

  const facadeCanvas = document.createElement('canvas')
  facadeCanvas.width = 256
  facadeCanvas.height = 192
  const facadeContext = facadeCanvas.getContext('2d')
  if (facadeContext) {
    drawFacade(facadeContext)
    context.drawImage(facadeCanvas, 0, 0)
  }

  const roofCanvas = document.createElement('canvas')
  roofCanvas.width = 256
  roofCanvas.height = 256
  const roofContext = roofCanvas.getContext('2d')
  if (roofContext) {
    drawRoof(roofContext)
    context.drawImage(roofCanvas, 256, 0)
  }

  // Foundation and plain surfaces sample this white area, tinted by vertex colors.
  context.fillStyle = '#ffffff'
  context.fillRect(0, 256, size, size - 256)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

/**
 * 建物全体を1ドローコールで描画するための共有マテリアル。
 * 壁・屋根・基礎の3種類を1枚のテクスチャアトラスにまとめ、
 * 頂点属性 aSurface で参照領域を切り替える。
 */
export function getBuildingMaterial(): THREE.MeshStandardMaterial {
  if (cachedMaterial) return cachedMaterial

  const atlasTexture = createBuildingAtlasTexture()
  const material = new THREE.MeshStandardMaterial({
    map: atlasTexture,
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.02,
  })
  material.onBeforeCompile = shader => {
    shader.vertexShader = `attribute float aSurface;
varying float vBuildingSurface;
${shader.vertexShader.replace(
  '#include <begin_vertex>',
  `#include <begin_vertex>
  vBuildingSurface = aSurface;`,
)}`
    shader.fragmentShader = `varying float vBuildingSurface;
${shader.fragmentShader.replace(
  '#include <map_fragment>',
  `#ifdef USE_MAP
    vec2 buildingUv;
    if (vBuildingSurface < 0.5) {
      buildingUv = vec2(fract(vMapUv.x) * 0.5, 0.625 + fract(vMapUv.y) * 0.375);
    } else if (vBuildingSurface < 1.5) {
      buildingUv = vec2(0.5 + fract(vMapUv.x) * 0.5, 0.5 + fract(vMapUv.y) * 0.5);
    } else {
      buildingUv = vec2(0.25, 0.25);
    }
    diffuseColor *= texture2D(map, buildingUv);
  #endif`,
)}`
  }
  material.customProgramCacheKey = () => 'building-atlas-material-v1'

  cachedMaterial = material
  return cachedMaterial
}
