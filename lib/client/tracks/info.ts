import type { Track, TransitionCurve } from '@/lib/tracks';

export type SelectedTrackInfoField =
  | 'type'
  | 'length'
  | 'radius'
  | 'cant'
  | 'gradient'
  | 'heading'
  | 'id';

export type SelectedTrackInfoSettings = Record<SelectedTrackInfoField, boolean>;

export const selectedTrackInfoFields: [SelectedTrackInfoField, string][] = [
  ['type', '種類'],
  ['length', '延長'],
  ['radius', '半径'],
  ['cant', 'カント'],
  ['gradient', '勾配'],
  ['heading', '向き'],
  ['id', 'ID'],
];

export const defaultSelectedTrackInfoSettings: SelectedTrackInfoSettings = {
  type: true,
  length: true,
  radius: true,
  cant: true,
  gradient: true,
  heading: true,
  id: true,
};

function formatRadius(radius: number) {
  if (radius === 0) return 'なし（直線）';
  return `${Math.abs(radius).toFixed(2)} m（${radius > 0 ? '右' : '左'}カーブ）`;
}

function formatCurvatureRadius(curvature: number) {
  if (Math.abs(curvature) < 1e-9) return '∞（直線）';
  return `${Math.abs(1 / curvature).toFixed(2)} m`;
}

export function getSelectedTrackInfoLines(
  trackId: string,
  rawTrack: Track & Partial<TransitionCurve>,
  settings: SelectedTrackInfoSettings,
): string[] {
  const lines: string[] = [];
  const isTransition = rawTrack.transitionCurves !== undefined
    && rawTrack.endPosition !== undefined;

  if (settings.type) {
    const kind = isTransition
      ? '緩和曲線'
      : rawTrack.radius === 0
        ? '直線'
        : '円曲線';
    lines.push(`種類: ${kind}`);
  }
  if (settings.length) {
    lines.push(`延長: ${rawTrack.length.toFixed(2)} m`);
  }
  if (settings.radius) {
    const radiusLabel = isTransition
      ? `始点 ${formatCurvatureRadius(rawTrack.beginCurvature ?? 0)} / 終点 ${formatCurvatureRadius(rawTrack.endCurvature ?? 0)}`
      : formatRadius(rawTrack.radius);
    lines.push(`半径: ${radiusLabel}`);
  }
  if (settings.cant) {
    lines.push(`カント: 始点 ${rawTrack.beginCant.toFixed(4)} / 終点 ${rawTrack.endCant.toFixed(4)}`);
  }
  if (settings.gradient) {
    const gradientEntries = Object.entries(rawTrack.gradients)
      .sort(([a], [b]) => parseFloat(a) - parseFloat(b));
    lines.push(
      `勾配: ${gradientEntries.length
        ? gradientEntries
          .map(([position, gradient]) => `${parseFloat(position).toFixed(1)}m: ${gradient}‰`)
          .join(' / ')
        : 'なし'}`,
    );
  }
  if (settings.heading) {
    lines.push(`向き: ${(rawTrack.rotationY * 180 / Math.PI).toFixed(2)}°`);
  }
  if (settings.id) {
    lines.push(`ID: ${trackId}`);
  }
  return lines;
}
