import * as THREE from 'three';
import { useState } from 'react';
import { Button, Stack, TextField, Typography } from '@mui/material';
import { useSnapshot } from 'valtio';
import type { Position } from 'geojson';
import {
  locationMarkerState,
  parseCombinedLatitudeLongitude,
  parseLatitudeLongitude,
} from '@/lib/client/locationMarker';
import { useStoreData } from '@/lib/client/useStoreData';
import { getRelativePosition } from '@/lib/gis';
import { getTerrainHeightAt } from '@/lib/terrain';
import { setCameraTargetPosition } from '@/lib/client/camera';

export default function CoordinateJumpPanel() {
  const { marker } = useSnapshot(locationMarkerState);
  const originCoordinate = useStoreData('originCoordinate') as Position;
  const terrains = useStoreData('terrains');
  const [latitude, setLatitude] = useState(
    marker ? marker.latitude.toString() : '',
  );
  const [longitude, setLongitude] = useState(
    marker ? marker.longitude.toString() : '',
  );
  const combinedParsed = parseCombinedLatitudeLongitude(latitude)
    ?? parseCombinedLatitudeLongitude(longitude);
  const parsed = parseLatitudeLongitude(latitude, longitude) ?? combinedParsed;
  const updateInput = (field: 'latitude' | 'longitude', value: string) => {
    if (field === 'latitude') setLatitude(value);
    else setLongitude(value);
  };
  const applyCombined = (text: string) => {
    const combined = parseCombinedLatitudeLongitude(text);
    if (!combined) return false;
    setLatitude(combined.latitude.toString());
    setLongitude(combined.longitude.toString());
    return true;
  };

  const jump = () => {
    if (!parsed) return;
    if (combinedParsed) {
      setLatitude(parsed.latitude.toString());
      setLongitude(parsed.longitude.toString());
    }
    const coordinate: Position = [parsed.longitude, parsed.latitude];
    const relative = getRelativePosition(coordinate, originCoordinate);
    const terrainHeight = getTerrainHeightAt(
      new THREE.Vector3(relative.x, 0, relative.z),
      originCoordinate,
      terrains as never,
    );
    locationMarkerState.marker = {
      latitude: parsed.latitude,
      longitude: parsed.longitude,
    };
    setCameraTargetPosition(
      new THREE.Vector3(relative.x, terrainHeight ?? relative.y, relative.z),
      true,
    );
  };

  return <Stack spacing={1}>
    <Typography variant="subtitle2">経緯度から移動</Typography>
    <Stack direction="row" spacing={1}>
      <TextField
        label="緯度"
        size="small"
        value={latitude}
        inputMode="decimal"
        error={latitude.trim() !== ''
          && !parseLatitudeLongitude(latitude, '0')
          && !parseCombinedLatitudeLongitude(latitude)}
        onChange={event => updateInput('latitude', event.target.value)}
        onPaste={event => {
          const text = event.clipboardData.getData('text');
          if (applyCombined(text)) event.preventDefault();
        }}
        onBlur={event => {
          applyCombined(event.target.value);
        }}
        sx={{ flex: 1 }}
      />
      <TextField
        label="経度"
        size="small"
        value={longitude}
        inputMode="decimal"
        error={longitude.trim() !== ''
          && !parseLatitudeLongitude('0', longitude)
          && !parseCombinedLatitudeLongitude(longitude)}
        onChange={event => updateInput('longitude', event.target.value)}
        onPaste={event => {
          const text = event.clipboardData.getData('text');
          if (applyCombined(text)) event.preventDefault();
        }}
        onBlur={event => {
          applyCombined(event.target.value);
        }}
        sx={{ flex: 1 }}
      />
    </Stack>
    {latitude.trim() !== '' && longitude.trim() !== '' && !parsed && (
      <Typography variant="caption" color="error">
        緯度は-90～90、経度は-180～180の範囲で入力してください。
      </Typography>
    )}
    <Stack direction="row" spacing={1}>
      <Button
        size="small"
        variant="contained"
        disabled={!parsed}
        onClick={jump}
      >
        移動
      </Button>
      <Button
        size="small"
        variant="outlined"
        disabled={!marker}
        onClick={() => {
          locationMarkerState.marker = undefined;
        }}
      >
        マーカーを消去
      </Button>
    </Stack>
    {marker && <Typography variant="caption" color="text.secondary">
      表示中: 緯度 {marker.latitude.toFixed(6)} / 経度 {marker.longitude.toFixed(6)}
    </Typography>}
  </Stack>;
}
