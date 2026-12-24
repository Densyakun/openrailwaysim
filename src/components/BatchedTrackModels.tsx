import * as THREE from 'three';
import { Suspense, useEffect, useMemo } from 'react';
import { useGLTF } from '@react-three/drei';
import { ErrorBoundary } from 'react-error-boundary';

export type BatchedTrackModelInstance = {
  modelPath: string;
  matrix: THREE.Matrix4;
  color?: string;
};

function ErrorFallback() {
  return null;
}

function InstancedTrackModel({
  modelPath,
  color,
  instances,
}: {
  modelPath: string;
  color?: string;
  instances: { matrix: THREE.Matrix4 }[];
}) {
  const gltf = useGLTF(modelPath);
  const root = useMemo(() => (
    Array.isArray(gltf) ? gltf[0].scene : gltf.scene
  ), [gltf]);

  const primitives = useMemo(() => {
    root.updateMatrixWorld(true);
    const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const result: {
      geometry: THREE.BufferGeometry;
      material: THREE.Material | THREE.Material[];
      localMatrix: THREE.Matrix4;
    }[] = [];
    root.traverse((object: THREE.Object3D) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      result.push({
        geometry: mesh.geometry,
        material: mesh.material,
        localMatrix: new THREE.Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld),
      });
    });
    return result;
  }, [root]);

  const overrideMaterial = useMemo(() => (
    color ? new THREE.MeshBasicMaterial({ color }) : undefined
  ), [color]);

  useEffect(() => () => {
    overrideMaterial?.dispose();
  }, [overrideMaterial]);

  const meshes = useMemo(() => primitives.map(primitive => {
    const mesh = new THREE.InstancedMesh(
      primitive.geometry,
      overrideMaterial ?? primitive.material,
      instances.length,
    );
    const matrix = new THREE.Matrix4();
    instances.forEach((instance, index) => {
      matrix.multiplyMatrices(instance.matrix, primitive.localMatrix);
      mesh.setMatrixAt(index, matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }), [primitives, instances, overrideMaterial]);

  useEffect(() => () => {
    meshes.forEach(mesh => mesh.dispose());
  }, [meshes]);

  return <>
    {meshes.map((mesh, index) =>
      <primitive key={index} object={mesh} />
    )}
  </>;
}

export default function BatchedTrackModels({
  instances,
}: {
  instances: readonly BatchedTrackModelInstance[];
}) {
  const groups = useMemo(() => {
    const result = new Map<string, {
      modelPath: string;
      color?: string;
      instances: { matrix: THREE.Matrix4 }[];
    }>();
    instances.forEach(instance => {
      const key = `${instance.modelPath}\n${instance.color ?? ''}`;
      let group = result.get(key);
      if (!group) {
        group = {
          modelPath: instance.modelPath,
          color: instance.color,
          instances: [],
        };
        result.set(key, group);
      }
      group.instances.push({ matrix: instance.matrix });
    });
    return [...result.values()];
  }, [instances]);

  if (!instances.length) return null;

  return <>
    {groups.map(group =>
      <ErrorBoundary key={`${group.modelPath}\n${group.color ?? ''}`} FallbackComponent={ErrorFallback}>
        <Suspense fallback={null}>
          <InstancedTrackModel
            modelPath={group.modelPath}
            color={group.color}
            instances={group.instances}
          />
        </Suspense>
      </ErrorBoundary>
    )}
  </>;
}
