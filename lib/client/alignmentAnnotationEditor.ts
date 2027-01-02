import { proxy } from 'valtio';
import type { AlignmentFeatureSelector, AlignmentReference } from '@/lib/alignmentAnnotations';

export type AlignmentAnnotationAnchor = {
  selector: AlignmentFeatureSelector;
  station: number;
  coordinate: [number, number];
};

export type PendingAlignmentMemo = {
  selector: AlignmentFeatureSelector;
  startStation: number;
  endStation: number;
  startCoordinate: [number, number];
  endCoordinate: [number, number];
  shape?: 'straight' | 'circular' | 'transition';
  radius?: number;
  radiusMode?: 'track' | 'reference';
  radiusReference?: AlignmentReference;
  referenceRadius?: number;
  radiusOffset?: number;
  direction?: 'left' | 'right';
  transitionLength?: number;
  beginRadius?: number | null;
  endRadius?: number | null;
  memo: string;
};

export const alignmentAnnotationEditorState = proxy<{
  isAdding: boolean;
  editingIndex?: number;
  anchor?: AlignmentAnnotationAnchor;
  pending?: PendingAlignmentMemo;
}>({
  isAdding: false,
});
