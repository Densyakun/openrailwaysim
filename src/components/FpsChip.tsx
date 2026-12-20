import Chip from '@mui/material/Chip';
import { useSnapshot } from 'valtio';
import { performanceState } from '@/lib/client/performance';

export default function FpsChip() {
  const { fps, detailOpen } = useSnapshot(performanceState);
  const color = fps >= 50 ? '#69f0ae' : fps >= 30 ? '#ffd740' : '#ff5252';

  return <Chip
    size="small"
    label={`${fps.toFixed(0)} FPS`}
    onClick={() => { performanceState.detailOpen = !detailOpen; }}
    title="クリックで処理時間の内訳を表示"
    sx={{
      pointerEvents: 'auto',
      bgcolor: detailOpen ? 'rgba(0,0,0,0.75)' : '#00000080',
      color,
      border: `1px solid ${color}88`,
      cursor: 'pointer',
      fontVariantNumeric: 'tabular-nums',
      '&:hover': { bgcolor: '#000000a0' },
      '& .MuiChip-label': { color },
    }}
  />;
}
