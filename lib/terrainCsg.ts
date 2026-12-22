import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { ADDITION, Brush, Evaluator, INTERSECTION, SUBTRACTION } from 'three-bvh-csg';
import { HeightmapType, heightmapSize } from './terrain';
import { buildTerrainSolidGeometry, TerrainNeighborEdges } from './terrainMesh';

export type SerializedGeometry = {
  position: Float32Array;
  uv: Float32Array;
};

export type SerializedCsgBrush = {
  cut?: SerializedGeometry;
  fill?: SerializedGeometry;
};

export type SerializedTerrainCsgResult = SerializedGeometry & {
  normal: Float32Array;
};

function deserializeGeometry(data: SerializedGeometry) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.position, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(data.uv, 2));
  return geometry;
}

const degenerateTriangleArea = 1e-6;

function isDegenerateTriangle(
  position: THREE.BufferAttribute,
  a: number,
  b: number,
  c: number,
) {
  const ax = position.getX(a);
  const ay = position.getY(a);
  const az = position.getZ(a);
  const bx = position.getX(b);
  const by = position.getY(b);
  const bz = position.getZ(b);
  const cx = position.getX(c);
  const cy = position.getY(c);
  const cz = position.getZ(c);

  if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) return true;

  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  const area = Math.hypot(nx, ny, nz) * 0.5;
  return !(area > degenerateTriangleArea);
}

function removeDegenerateTriangles(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!position) return geometry;

  const index = geometry.getIndex();
  const triangleCount = Math.floor((index ? index.count : position.count) / 3);
  const keptTriangles: [number, number, number][] = [];

  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const a = index ? index.getX(triangle * 3) : triangle * 3;
    const b = index ? index.getX(triangle * 3 + 1) : triangle * 3 + 1;
    const c = index ? index.getX(triangle * 3 + 2) : triangle * 3 + 2;
    if (isDegenerateTriangle(position, a, b, c)) continue;
    keptTriangles.push([a, b, c]);
  }

  if (keptTriangles.length === triangleCount) return geometry;

  const result = new THREE.BufferGeometry();
  for (const name of Object.keys(geometry.attributes)) {
    const source = geometry.getAttribute(name) as THREE.BufferAttribute;
    if (!source) continue;
    const itemSize = source.itemSize;
    const sourceArray = source.array as ArrayLike<number>;
    const array = new Float32Array(keptTriangles.length * 3 * itemSize);
    let offset = 0;
    for (const triangle of keptTriangles) {
      for (const vertexIndex of triangle) {
        for (let component = 0; component < itemSize; component++)
          array[offset++] = sourceArray[vertexIndex * itemSize + component];
      }
    }
    result.setAttribute(name, new THREE.BufferAttribute(array, itemSize));
  }

  return result;
}

function createBrush(geometry: THREE.BufferGeometry) {
  if (!geometry.index) {
    const vertexCount = geometry.getAttribute('position')?.count ?? 0;
    const IndexArray = vertexCount > 65535 ? Uint32Array : Uint16Array;
    const indices = new IndexArray(vertexCount);
    for (let index = 0; index < vertexCount; index++) indices[index] = index;
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  }
  geometry.boundsTree = new MeshBVH(geometry, {
    maxLeafTris: 3,
    verbose: false,
  });
  return new Brush(geometry);
}

function stripSlabFaces(
  geometry: THREE.BufferGeometry,
  terrainSize: number,
  minHeight: number,
) {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  if (!position || !normal) return geometry;

  const epsilon = Math.max(0.01, Math.abs(terrainSize) * 1e-5);
  const bottomLimit = minHeight - 50;
  const positions: number[] = [];
  const uvs: number[] = [];

  for (let triangle = 0; triangle < position.count; triangle += 3) {
    const x0 = position.getX(triangle);
    const y0 = position.getY(triangle);
    const z0 = position.getZ(triangle);
    const x1 = position.getX(triangle + 1);
    const y1 = position.getY(triangle + 1);
    const z1 = position.getZ(triangle + 1);
    const x2 = position.getX(triangle + 2);
    const y2 = position.getY(triangle + 2);
    const z2 = position.getZ(triangle + 2);

    const onWest = Math.abs(x0) < epsilon && Math.abs(x1) < epsilon && Math.abs(x2) < epsilon;
    const onEast = Math.abs(x0 - terrainSize) < epsilon && Math.abs(x1 - terrainSize) < epsilon && Math.abs(x2 - terrainSize) < epsilon;
    const onNorth = Math.abs(z0) < epsilon && Math.abs(z1) < epsilon && Math.abs(z2) < epsilon;
    const onSouth = Math.abs(z0 - terrainSize) < epsilon && Math.abs(z1 - terrainSize) < epsilon && Math.abs(z2 - terrainSize) < epsilon;
    const onBottom = y0 < bottomLimit && y1 < bottomLimit && y2 < bottomLimit;

    if (onWest || onEast || onNorth || onSouth || onBottom) continue;

    positions.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);

    // 地形と同じ平面マッピングに統一する
    uvs.push(
      x0 / terrainSize, z0 / terrainSize,
      x1 / terrainSize, z1 / terrainSize,
      x2 / terrainSize, z2 / terrainSize,
    );
  }

  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  result.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  result.computeVertexNormals();
  return result;
}

export function evaluateTerrainCsg(
  heightmap: HeightmapType,
  terrainSize: number,
  inverseMatrix: number[],
  brushes: SerializedCsgBrush[],
  step = 1,
  edges?: TerrainNeighborEdges,
): SerializedTerrainCsgResult | null {
  const baseGeometry = buildTerrainSolidGeometry(heightmap, terrainSize, step, edges);
  if (!baseGeometry) return null;
  baseGeometry.deleteAttribute('normal');

  let minHeight = Infinity;
  let maxHeight = -Infinity;
  for (let y = 0; y < heightmapSize; y++) {
    for (let x = 0; x < heightmapSize; x++) {
      const height = heightmap[y]?.[x];
      if (height !== null && height !== undefined) {
        minHeight = Math.min(minHeight, height);
        maxHeight = Math.max(maxHeight, height);
      }
    }
  }

  const inverse = new THREE.Matrix4().fromArray(inverseMatrix);
  const evaluator = new Evaluator();
  evaluator.useGroups = false;
  evaluator.attributes = ['position', 'uv'];

  let current = createBrush(baseGeometry);

  const evaluate = (
    geometry: THREE.BufferGeometry,
    operation: typeof SUBTRACTION | typeof ADDITION,
  ) => {
    const brushMesh = createBrush(geometry);
    const next = evaluator.evaluate(current, brushMesh, operation);
    if (current.geometry !== baseGeometry) current.geometry.dispose();
    const sanitized = removeDegenerateTriangles(next.geometry);
    if (sanitized !== next.geometry) {
      next.geometry.dispose();
      current = createBrush(sanitized);
    } else {
      current = createBrush(next.geometry);
    }
  };

  const clippingBottom = minHeight - 1001;
  const clippingTop = maxHeight + 1001;

  const clipToTile = (geometry: THREE.BufferGeometry) => {
    const box = new THREE.BoxGeometry(
      terrainSize,
      clippingTop - clippingBottom,
      terrainSize,
    );
    box.translate(terrainSize / 2, (clippingTop + clippingBottom) / 2, terrainSize / 2);
    box.computeVertexNormals();
    const clipEvaluator = new Evaluator();
    clipEvaluator.useGroups = false;
    clipEvaluator.attributes = ['position', 'uv'];
    const clipped = clipEvaluator.evaluate(createBrush(geometry), createBrush(box), INTERSECTION).geometry;
    box.dispose();
    const sanitized = removeDegenerateTriangles(clipped);
    if (sanitized !== clipped) clipped.dispose();
    return sanitized;
  };

  for (const brush of brushes) {
    if (brush.cut) {
      const local = deserializeGeometry(brush.cut);
      local.applyMatrix4(inverse);
      const sanitizedLocal = removeDegenerateTriangles(local);
      if (sanitizedLocal !== local) local.dispose();
      const geometry = clipToTile(sanitizedLocal);
      sanitizedLocal.dispose();
      if (geometry.getAttribute('position')?.count) evaluate(geometry, SUBTRACTION);
      geometry.dispose();
    }

    if (brush.fill) {
      const local = deserializeGeometry(brush.fill);
      local.applyMatrix4(inverse);
      const sanitizedLocal = removeDegenerateTriangles(local);
      if (sanitizedLocal !== local) local.dispose();
      const geometry = clipToTile(sanitizedLocal);
      sanitizedLocal.dispose();
      if (geometry.getAttribute('position')?.count) evaluate(geometry, ADDITION);
      geometry.dispose();
    }
  }

  let geometry = removeDegenerateTriangles(current.geometry);
  if (geometry !== current.geometry) current.geometry.dispose();
  if (geometry.index) geometry = geometry.toNonIndexed();
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();

  geometry = stripSlabFaces(geometry, terrainSize, minHeight);

  return {
    position: new Float32Array(geometry.attributes.position.array as ArrayLike<number>),
    uv: new Float32Array(geometry.attributes.uv.array as ArrayLike<number>),
    normal: new Float32Array(geometry.attributes.normal.array as ArrayLike<number>),
  };
}
