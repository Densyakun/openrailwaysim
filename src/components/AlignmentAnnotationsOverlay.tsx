import * as THREE from 'three';
import { useMemo } from 'react';
import { Html, Line } from '@react-three/drei';
import { useSnapshot } from 'valtio';
import type { Position } from 'geojson';
import { useStoreData } from '@/lib/client/useStoreData';
import { alignmentAnnotationEditorState } from '@/lib/client/alignmentAnnotationEditor';
import type { AlignmentAnnotation } from '@/lib/alignmentAnnotations';
import { getTerrainHeightAt } from '@/lib/terrain';
import { measurePerformance } from '@/lib/client/performance';
import {
  createFeatureStationLocator,
  getLineStringCoordinates,
} from '@/lib/client/tracks/featureStation';

function Marker({
  position,
  color,
  label,
}: {
  position: [number, number, number];
  color: string;
  label?: string;
}) {
  return <>
    <mesh position={position}>
      <sphereGeometry args={[1.5, 10, 10]} />
      <meshBasicMaterial color={color} depthTest={false} />
    </mesh>
    {label && <Html position={position} center zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
      <div style={{
        padding: '2px 5px',
        borderRadius: 3,
        background: 'rgba(0,0,0,0.78)',
        color: '#fff',
        font: '11px/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
        userSelect: 'none',
      }}>
        {label}
      </div>
    </Html>}
  </>;
}

type OverlaySegment = {
  startPoint: [number, number, number];
  endPoint: [number, number, number];
  midpoint: [number, number, number];
  label: string;
  color: string;
};

function getShapeLabel(shape: string | undefined) {
  if (shape === 'straight') return '直線';
  if (shape === 'circular') return '曲線';
  if (shape === 'transition') return '緩和曲線';
  return '';
}

export default function AlignmentAnnotationsOverlay() {
  const { isAdding, editingIndex, anchor, pending } = useSnapshot(alignmentAnnotationEditorState);
  const rawAnnotations = useStoreData('alignmentAnnotations');
  const featureCollections = useStoreData('featureCollections');
  const originCoordinate = useStoreData('originCoordinate') as Position;
  const terrains = useStoreData('terrains');
  const annotations = useMemo(
    () => (rawAnnotations ?? []) as AlignmentAnnotation[],
    [rawAnnotations],
  );
  const showOverlay = isAdding
    || editingIndex !== undefined
    || anchor !== undefined
    || pending !== undefined;

  const savedSegments = useMemo<OverlaySegment[]>(() => {
    if (!showOverlay) return [];
    return measurePerformance('Annotation overlay build', () => {
      const heightAt = (x: number, z: number) =>
        (getTerrainHeightAt(
          new THREE.Vector3(x, 0, z),
          originCoordinate,
          terrains as never,
        ) ?? 0) + 2;
      const resolveLocator = (collectionId?: string, featureIndex?: number) => {
        if (collectionId === undefined || featureIndex === undefined) return undefined;
        const feature = featureCollections[collectionId]?.value.features[featureIndex];
        const coordinates = getLineStringCoordinates(feature);
        if (!coordinates) return undefined;
        return createFeatureStationLocator(coordinates, originCoordinate);
      };

      const segments: OverlaySegment[] = [];
      annotations.forEach((annotation, index) => {
        if (annotation.kind !== 'memo') return;
        if (editingIndex === index) return;
        const locator = resolveLocator(
          annotation.selector.collectionId,
          annotation.selector.featureIndex,
        );
        if (!locator) return;
        const fromStation = annotation.selector.fromStation ?? annotation.station;
        const toStation = annotation.selector.toStation ?? annotation.station;
        if (fromStation === undefined || toStation === undefined) return;
        const start = locator.getAtStation(Math.min(fromStation, toStation));
        const end = locator.getAtStation(Math.max(fromStation, toStation));
        const startY = heightAt(start.position.x, start.position.z);
        const endY = heightAt(end.position.x, end.position.z);
        const startPoint: [number, number, number] = [start.position.x, startY, start.position.z];
        const endPoint: [number, number, number] = [end.position.x, endY, end.position.z];
        const midpoint: [number, number, number] = [
          (start.position.x + end.position.x) / 2,
          (startY + endY) / 2 + 3,
          (start.position.z + end.position.z) / 2,
        ];
        const radiusText = annotation.shape === 'circular'
          ? annotation.radiusMode === 'reference'
            ? annotation.referenceRadius
              ? ` 基準線 R=${annotation.referenceRadius}m`
              : annotation.radiusOffset !== undefined
                ? ` 基準線${annotation.radiusOffset >= 0 ? '+' : ''}${annotation.radiusOffset}m`
                : ''
            : annotation.radius ? ` R=${annotation.radius}m` : ''
          : annotation.shape === 'transition'
            ? annotation.transitionLength ? ` L=${annotation.transitionLength}m` : ''
            : '';
        segments.push({
          startPoint,
          endPoint,
          midpoint,
          label: `[${getShapeLabel(annotation.shape)}] ${radiusText}${annotation.memo}`,
          color: '#ffb300',
        });
      });
      return segments;
    });
  }, [
    showOverlay,
    annotations,
    featureCollections,
    originCoordinate,
    terrains,
    editingIndex,
  ]);

  const pendingSegments = useMemo<OverlaySegment[]>(() => {
    if (!pending) return [];
    return measurePerformance('Annotation preview build', () => {
      const feature = featureCollections[pending.selector.collectionId ?? '']
        ?.value.features[pending.selector.featureIndex ?? -1];
      const coordinates = getLineStringCoordinates(feature);
      if (!coordinates) return [];
      const locator = createFeatureStationLocator(coordinates, originCoordinate);
      const heightAt = (x: number, z: number) =>
        (getTerrainHeightAt(
          new THREE.Vector3(x, 0, z),
          originCoordinate,
          terrains as never,
        ) ?? 0) + 2;
      const start = locator.getAtStation(pending.startStation);
      const end = locator.getAtStation(pending.endStation);
      const startY = heightAt(start.position.x, start.position.z);
      const endY = heightAt(end.position.x, end.position.z);
      return [{
        startPoint: [start.position.x, startY, start.position.z],
        endPoint: [end.position.x, endY, end.position.z],
        midpoint: [
          (start.position.x + end.position.x) / 2,
          (startY + endY) / 2 + 3,
          (start.position.z + end.position.z) / 2,
        ],
        label: `${getShapeLabel(pending.shape) ? `[${getShapeLabel(pending.shape)}] ` : ''}${pending.memo}`,
        color: '#ff7043',
      }];
    });
  }, [
    pending,
    featureCollections,
    originCoordinate,
    terrains,
  ]);

  const anchorSegment = useMemo<OverlaySegment | undefined>(() => {
    if (!anchor) return undefined;
    const feature = featureCollections[anchor.selector.collectionId ?? '']
      ?.value.features[anchor.selector.featureIndex ?? -1];
    const coordinates = getLineStringCoordinates(feature);
    if (!coordinates) return undefined;
    const locator = createFeatureStationLocator(coordinates, originCoordinate);
    const point = locator.getAtStation(anchor.station);
    const y = (getTerrainHeightAt(
      new THREE.Vector3(point.position.x, 0, point.position.z),
      originCoordinate,
      terrains as never,
    ) ?? 0) + 2;
    const position: [number, number, number] = [point.position.x, y, point.position.z];
    return {
      startPoint: position,
      endPoint: position,
      midpoint: position,
      label: '始点',
      color: '#ffee58',
    };
  }, [anchor, featureCollections, originCoordinate, terrains]);

  if (!showOverlay) return null;

  return <>
    {savedSegments.map((segment, index) =>
      <group key={index}>
        <Line
          points={[segment.startPoint, segment.endPoint]}
          color={segment.color}
          lineWidth={4}
          depthTest={false}
          renderOrder={2}
        />
        <Marker position={segment.startPoint} color={segment.color} />
        <Marker position={segment.endPoint} color={segment.color} />
        {segment.label && <Marker
          position={segment.midpoint}
          color={segment.color}
          label={segment.label}
        />}
      </group>
    )}
    {pendingSegments.map((segment, index) =>
      <group key={`pending-${index}`}>
        <Line
          points={[segment.startPoint, segment.endPoint]}
          color={segment.color}
          lineWidth={4}
          depthTest={false}
          renderOrder={2}
        />
        <Marker position={segment.startPoint} color={segment.color} label="始点" />
        <Marker position={segment.endPoint} color={segment.color} label="終点" />
        {segment.label.trim() && <Marker
          position={segment.midpoint}
          color={segment.color}
          label={segment.label}
        />}
      </group>
    )}
    {anchorSegment && <Marker
      position={anchorSegment.midpoint}
      color={anchorSegment.color}
      label={anchorSegment.label}
    />}
  </>;
}
