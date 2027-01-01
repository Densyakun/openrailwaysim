import { describe, expect, it } from 'vitest';
import {
  defaultTrackShapeColors,
  getTrackShapeColor,
  getTrackShapeType,
} from '@/lib/client/tracks/shapeColor';
import type { TrackShapeLike } from '@/lib/client/tracks/shapeColor';

const track = (overrides: Partial<TrackShapeLike>): TrackShapeLike => ({
  radius: 0,
  ...overrides,
});

describe('track shape colors', () => {
  it('classifies straight, circular and transition tracks', () => {
    expect(getTrackShapeType(track({ radius: 0 }))).toBe('straight');
    expect(getTrackShapeType(track({ radius: 200 }))).toBe('circular');
    expect(getTrackShapeType(track({ radius: 0, transitionCurves: [] }))).toBe('transition');
    expect(getTrackShapeType(track({ radius: 0, endPosition: [0, 0, 0] }))).toBe('transition');
  });

  it('uses the configured color for each shape type', () => {
    const colors = {
      straight: '#111111',
      circular: '#222222',
      transition: '#333333',
    };
    expect(getTrackShapeColor(track({ radius: 0 }), colors)).toBe('#111111');
    expect(getTrackShapeColor(track({ radius: 50 }), colors)).toBe('#222222');
    expect(getTrackShapeColor(track({ radius: 0, transitionCurves: [] }), colors))
      .toBe('#333333');
  });

  it('provides distinct default colors', () => {
    expect(new Set(Object.values(defaultTrackShapeColors)).size).toBe(3);
  });
});
