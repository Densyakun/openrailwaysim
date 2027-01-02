export type AlignmentFeatureSelector = {
  collectionId?: string;
  featureIndex?: number;
  wayId?: string;
  fromStation?: number;
  toStation?: number;
};

export type CenterlineFeatureSelector = {
  readonly collectionId: string;
  readonly featureIndex: number;
};

export type CenterlineReference = {
  readonly centerlineOf: readonly CenterlineFeatureSelector[];
};

export type AlignmentReference = AlignmentFeatureSelector | CenterlineReference;

export function isCenterlineReference(
  reference: AlignmentReference | undefined,
): reference is CenterlineReference {
  return Boolean(reference && 'centerlineOf' in reference);
}

export type StraightAlignmentElement = {
  type: 'straight';
  length: number;
  memo?: string;
};

export type CircularAlignmentElement = {
  type: 'circular';
  radius: number;
  /** 曲線長。angleDegrees が指定されている場合は不要。 */
  length?: number;
  /** 中心角(度)。length より優先。 */
  angleDegrees?: number;
  direction: 'left' | 'right';
  memo?: string;
};

export type TransitionAlignmentElement = {
  type: 'transition';
  length: number;
  beginRadius?: number | null;
  endRadius?: number | null;
  direction?: 'left' | 'right';
  memo?: string;
};

export type ExplicitAlignmentElement =
  | StraightAlignmentElement
  | CircularAlignmentElement
  | TransitionAlignmentElement;

export type LinearAlignmentAnnotation = {
  kind: 'alignment';
  selector: AlignmentFeatureSelector;
  memo?: string;
  elements: ExplicitAlignmentElement[];
};

export type CurveOffsetMode = 'both' | 'outer' | 'inner' | 'none';

export type ParallelAlignmentAnnotation = {
  kind: 'parallel';
  memo?: string;
  reference: AlignmentReference;
  target: AlignmentFeatureSelector;
  distance: number;
  side?: 'left' | 'right';
  distanceMode?: 'center' | 'rail';
  /** 曲線部の車両偏倚量をどの軌道に適用するか */
  curveOffsetMode?: CurveOffsetMode;
  vehicleOffsetConstant?: number;
};

export type MemoAlignmentAnnotation = {
  kind: 'memo';
  selector: AlignmentFeatureSelector;
  station?: number;
  shape?: 'straight' | 'circular' | 'transition';
  /** 円曲線半径（radiusMode が track の場合） */
  radius?: number;
  /** track: この軌道自身の半径 / reference: 基準線の半径を基準にする */
  radiusMode?: 'track' | 'reference';
  /** radiusMode が reference の場合の基準線 */
  radiusReference?: AlignmentReference;
  /** radiusMode が reference の場合の基準線の曲線半径 */
  referenceRadius?: number;
  /** 旧設定との互換用: 基準線半径からの差 */
  radiusOffset?: number;
  direction?: 'left' | 'right';
  transitionLength?: number;
  beginRadius?: number | null;
  endRadius?: number | null;
  memo: string;
};

export type AlignmentAnnotation =
  | LinearAlignmentAnnotation
  | ParallelAlignmentAnnotation
  | MemoAlignmentAnnotation;

export function matchesAlignmentSelector(
  selector: AlignmentFeatureSelector,
  feature: {
    collectionId: string;
    featureIndex: number;
    properties: Record<string, unknown>;
  },
): boolean {
  if (selector.collectionId !== undefined
    && selector.collectionId !== feature.collectionId) return false;
  if (selector.featureIndex !== undefined
    && selector.featureIndex !== feature.featureIndex) return false;
  if (selector.wayId !== undefined) {
    const rawWayId = feature.properties['@id'] ?? feature.properties.id;
    if (typeof rawWayId !== 'string') return false;
    const normalized = selector.wayId.startsWith('way/')
      ? selector.wayId
      : `way/${selector.wayId}`;
    if (rawWayId !== normalized) return false;
  }
  return selector.collectionId !== undefined
    || selector.featureIndex !== undefined
    || selector.wayId !== undefined;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseSelector(value: unknown): AlignmentFeatureSelector | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const selector: AlignmentFeatureSelector = {};
  if (typeof record.collectionId === 'string')
    selector.collectionId = record.collectionId;
  if (isFiniteNumber(record.featureIndex))
    selector.featureIndex = record.featureIndex;
  if (typeof record.wayId === 'string')
    selector.wayId = record.wayId;
  if (isFiniteNumber(record.fromStation))
    selector.fromStation = record.fromStation;
  if (isFiniteNumber(record.toStation))
    selector.toStation = record.toStation;
  return matchesSelectorExists(selector) ? selector : undefined;
}

function parseReference(value: unknown): AlignmentReference | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.centerlineOf)) {
    const centerlineOf = record.centerlineOf
      .filter(item => item && typeof item === 'object')
      .map(item => {
        const entry = item as Record<string, unknown>;
        return typeof entry.collectionId === 'string'
          && isFiniteNumber(entry.featureIndex)
          ? {
            collectionId: entry.collectionId,
            featureIndex: entry.featureIndex,
          }
          : undefined;
      })
      .filter((item): item is CenterlineFeatureSelector => item !== undefined);
    const unique = new Map(centerlineOf.map(item => [
      `${item.collectionId}\0${item.featureIndex}`,
      item,
    ]));
    return 2 <= unique.size ? { centerlineOf: [...unique.values()] } : undefined;
  }
  return parseSelector(value);
}

function matchesSelectorExists(selector: AlignmentFeatureSelector) {
  return selector.collectionId !== undefined
    || selector.featureIndex !== undefined
    || selector.wayId !== undefined;
}

function parseElement(value: unknown): ExplicitAlignmentElement | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (record.type === 'straight' && isFiniteNumber(record.length)
    && record.length > 0) {
    return {
      type: 'straight',
      length: record.length,
      memo: typeof record.memo === 'string' ? record.memo : undefined,
    };
  }
  if (record.type === 'circular' && isFiniteNumber(record.radius)
    && record.radius > 0
    && (isFiniteNumber(record.length) || isFiniteNumber(record.angleDegrees))
    && (record.direction === 'left' || record.direction === 'right')) {
    return {
      type: 'circular',
      radius: record.radius,
      length: isFiniteNumber(record.length) && record.length > 0
        ? record.length
        : undefined,
      angleDegrees: isFiniteNumber(record.angleDegrees) && record.angleDegrees !== 0
        ? record.angleDegrees
        : undefined,
      direction: record.direction,
      memo: typeof record.memo === 'string' ? record.memo : undefined,
    };
  }
  if (record.type === 'transition' && isFiniteNumber(record.length)
    && record.length > 0) {
    return {
      type: 'transition',
      length: record.length,
      beginRadius: isFiniteNumber(record.beginRadius) && record.beginRadius > 0
        ? record.beginRadius
        : null,
      endRadius: isFiniteNumber(record.endRadius) && record.endRadius > 0
        ? record.endRadius
        : null,
      direction: record.direction === 'right' ? 'right' : 'left',
      memo: typeof record.memo === 'string' ? record.memo : undefined,
    };
  }
  return undefined;
}

export function normalizeAlignmentAnnotations(input: unknown): AlignmentAnnotation[] {
  const rawList = Array.isArray(input)
    ? input
    : input && typeof input === 'object' && Array.isArray((input as Record<string, unknown>).alignmentAnnotations)
      ? (input as Record<string, unknown>).alignmentAnnotations as unknown[]
      : [];
  const result: AlignmentAnnotation[] = [];
  rawList.forEach(value => {
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (record.kind === 'memo') {
      const selector = parseSelector(record.selector);
      const shape = record.shape === 'straight'
        || record.shape === 'circular'
        || record.shape === 'transition'
        ? record.shape
        : undefined;
      const memo = typeof record.memo === 'string' ? record.memo : '';
      if (!selector || (!memo.trim() && !shape)) return;
      result.push({
        kind: 'memo',
        selector,
        station: isFiniteNumber(record.station) ? record.station : undefined,
        shape,
        radius: isFiniteNumber(record.radius) && record.radius > 0
          ? record.radius
          : undefined,
        radiusMode: record.radiusMode === 'reference' ? 'reference' : 'track',
        radiusReference: parseReference(record.radiusReference),
        referenceRadius: isFiniteNumber(record.referenceRadius)
          && record.referenceRadius > 0
          ? record.referenceRadius
          : undefined,
        radiusOffset: isFiniteNumber(record.radiusOffset)
          ? record.radiusOffset
          : undefined,
        direction: record.direction === 'left' || record.direction === 'right'
          ? record.direction
          : undefined,
        transitionLength: isFiniteNumber(record.transitionLength)
          && record.transitionLength > 0
          ? record.transitionLength
          : undefined,
        beginRadius: isFiniteNumber(record.beginRadius) && record.beginRadius > 0
          ? record.beginRadius
          : null,
        endRadius: isFiniteNumber(record.endRadius) && record.endRadius > 0
          ? record.endRadius
          : null,
        memo,
      });
      return;
    }
    if (record.kind === 'parallel') {
      const reference = parseReference(record.reference);
      const target = parseSelector(record.target);
      if (!reference || !target || !isFiniteNumber(record.distance)
        || record.distance <= 0) return;
      result.push({
        kind: 'parallel',
        memo: typeof record.memo === 'string' ? record.memo : undefined,
        reference,
        target,
        distance: record.distance,
        side: record.side === 'left' || record.side === 'right'
          ? record.side
          : undefined,
        distanceMode: record.distanceMode === 'rail' ? 'rail' : 'center',
        curveOffsetMode: record.curveOffsetMode === 'none'
          || record.curveOffsetMode === 'outer'
          || record.curveOffsetMode === 'inner'
          || record.curveOffsetMode === 'both'
          ? record.curveOffsetMode
          : 'both',
        vehicleOffsetConstant: isFiniteNumber(record.vehicleOffsetConstant)
          && record.vehicleOffsetConstant >= 0
          ? record.vehicleOffsetConstant
          : undefined,
      });
      return;
    }
    if (record.kind === 'alignment') {
      const selector = parseSelector(record.selector);
      if (!selector || !Array.isArray(record.elements)) return;
      const elements = record.elements
        .map(parseElement)
        .filter((element): element is ExplicitAlignmentElement => element !== undefined);
      if (!elements.length) return;
      result.push({
        kind: 'alignment',
        selector,
        memo: typeof record.memo === 'string' ? record.memo : undefined,
        elements,
      });
    }
  });
  return result;
}

export function loadAlignmentAnnotationsFromJson(text: string): AlignmentAnnotation[] {
  return normalizeAlignmentAnnotations(JSON.parse(text));
}
