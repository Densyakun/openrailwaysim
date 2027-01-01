import type { Track } from '@/lib/tracks';

export type TrackShapeType = 'straight' | 'circular' | 'transition';

export type TrackShapeColors = {
  straight: string;
  circular: string;
  transition: string;
};

export const defaultTrackShapeColors: TrackShapeColors = {
  straight: '#ffd600',
  circular: '#2979ff',
  transition: '#00c853',
};

export type TrackShapeLike = Pick<Track, 'radius'> & {
  transitionCurves?: unknown;
  endPosition?: unknown;
};

export function getTrackShapeType(track: TrackShapeLike): TrackShapeType {
  if (track.transitionCurves !== undefined || track.endPosition !== undefined)
    return 'transition';
  if (track.radius !== 0) return 'circular';
  return 'straight';
}

export function getTrackShapeColor(
  track: TrackShapeLike,
  colors: TrackShapeColors = defaultTrackShapeColors,
): string {
  return colors[getTrackShapeType(track)];
}
