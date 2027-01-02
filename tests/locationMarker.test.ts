import { describe, expect, it } from 'vitest';
import {
  parseCombinedLatitudeLongitude,
  parseLatitudeLongitude,
} from '@/lib/client/locationMarker';

describe('location marker', () => {
  it('parses valid latitude and longitude', () => {
    expect(parseLatitudeLongitude('35.627177', '139.738630')).toEqual({
      latitude: 35.627177,
      longitude: 139.73863,
    });
  });

  it('parses combined latitude and longitude input', () => {
    expect(parseCombinedLatitudeLongitude('35.623, 139.738')).toEqual({
      latitude: 35.623,
      longitude: 139.738,
    });
    expect(parseCombinedLatitudeLongitude('139.738, 35.623')).toEqual({
      latitude: 35.623,
      longitude: 139.738,
    });
    expect(parseCombinedLatitudeLongitude('35.623 139.738')).toEqual({
      latitude: 35.623,
      longitude: 139.738,
    });
    expect(parseCombinedLatitudeLongitude('35.623')).toBeUndefined();
  });

  it('rejects invalid or out-of-range coordinates', () => {
    expect(parseLatitudeLongitude('', '139')).toBeUndefined();
    expect(parseLatitudeLongitude('abc', '139')).toBeUndefined();
    expect(parseLatitudeLongitude('91', '139')).toBeUndefined();
    expect(parseLatitudeLongitude('35', '181')).toBeUndefined();
  });
});
