import { proxy } from 'valtio';

export type LocationMarker = {
  latitude: number;
  longitude: number;
};

export const locationMarkerState = proxy<{
  marker?: LocationMarker;
}>({});

export function parseLatitudeLongitude(latitudeText: string, longitudeText: string) {
  const latitude = Number(latitudeText.trim());
  const longitude = Number(longitudeText.trim());
  if (!latitudeText.trim() || !longitudeText.trim()) return undefined;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  if (latitude < -90 || latitude > 90) return undefined;
  if (longitude < -180 || longitude > 180) return undefined;
  return { latitude, longitude };
}

export function parseCombinedLatitudeLongitude(text: string) {
  const parts = text
    .trim()
    .split(/[,\uFF0C\s]+/)
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length !== 2) return undefined;
  const first = Number(parts[0]);
  const second = Number(parts[1]);
  if (!Number.isFinite(first) || !Number.isFinite(second)) return undefined;
  const isValidLatitude = (value: number) => -90 <= value && value <= 90;
  const isValidLongitude = (value: number) => -180 <= value && value <= 180;
  if (isValidLatitude(first) && isValidLongitude(second))
    return { latitude: first, longitude: second };
  if (isValidLongitude(first) && isValidLatitude(second))
    return { latitude: second, longitude: first };
  return undefined;
}
