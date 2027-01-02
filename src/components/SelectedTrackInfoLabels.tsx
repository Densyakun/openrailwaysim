import { Html } from '@react-three/drei';
import { useSnapshot } from 'valtio';
import { useStoreData } from '@/lib/client/useStoreData';
import { tracksState } from '@/lib/client/tracks/store';
import { getSelectedTrackInfoLines } from '@/lib/client/tracks/info';
import { tracksSubMenuState } from './gui/TracksSubMenu';
import { guiState } from '@/lib/client/gui';
import { getPosition } from '@/lib/tracks';
import type { Track, TransitionCurve } from '@/lib/tracks';

export default function SelectedTrackInfoLabels() {
  const { selectedTrackIds } = useSnapshot(tracksState);
  const { selectedTab } = useSnapshot(guiState);
  const { selectedTrackInfoSettings } = useSnapshot(tracksSubMenuState);
  const tracks = useStoreData('tracks');

  if (selectedTab !== 'tracks' || !selectedTrackIds.length) return null;

  return <>
    {selectedTrackIds.map(trackId => {
      const rawTrack = tracks[trackId] as unknown as
        | (Track & Partial<TransitionCurve>)
        | undefined;
      if (!rawTrack) return null;
      const track = rawTrack as Track;
      const lines = getSelectedTrackInfoLines(
        trackId,
        rawTrack,
        selectedTrackInfoSettings,
      );
      if (!lines.length) return null;
      const position = getPosition(track, track.length / 2);
      const labelPosition: [number, number, number] = [
        position.x,
        position.y + Math.max(4, Math.min(30, track.length * 0.05)),
        position.z,
      ];

      return <Html
        key={trackId}
        position={labelPosition}
        center
        zIndexRange={[5, 0]}
        style={{ pointerEvents: 'none' }}
      >
        <div style={{
          padding: '4px 6px',
          borderRadius: 4,
          border: '1px solid rgba(255,255,255,0.4)',
          background: 'rgba(0,0,0,0.78)',
          color: '#fff',
          font: '11px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          whiteSpace: 'nowrap',
          maxWidth: 320,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          pointerEvents: 'none',
          userSelect: 'none',
        }}>
          {lines.map((line, index) =>
            <div key={index}>{line}</div>
          )}
        </div>
      </Html>;
    })}
  </>;
}
