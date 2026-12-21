import { Box, Divider, Paper, Stack, Typography } from '@mui/material';
import { useSnapshot } from 'valtio';
import { performanceState } from '@/lib/client/performance';

function formatNumber(value: number, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : '-';
}

export default function PerformanceDetailPanel() {
  const {
    detailOpen,
    fps,
    frameIntervalMs,
    triangles,
    drawCalls,
    geometries,
    textures,
    longTaskMsPerSecond,
    sections,
  } = useSnapshot(performanceState);

  if (!detailOpen) return null;

  return <Paper elevation={6} sx={{
    position: 'fixed',
    top: 'calc(env(safe-area-inset-top) + 42px)',
    left: 8,
    zIndex: 1500,
    width: 'min(320px, calc(100vw - 16px))',
    maxHeight: 'calc(100dvh - 140px)',
    overflowY: 'auto',
    p: 1,
    bgcolor: 'rgba(0,0,0,0.82)',
    color: '#fff',
    pointerEvents: 'auto',
    userSelect: 'none',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: 11,
    lineHeight: 1.4,
  }}>
    <Stack spacing={0.5}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold' }}>
        <span>Performance (2s)</span>
        <span>{formatNumber(fps)} FPS</span>
      </Box>
      <div>Frame interval: {formatNumber(frameIntervalMs)} ms</div>
      <div>Triangles: {triangles.toLocaleString()} / Draw calls: {drawCalls.toLocaleString()}</div>
      <div>Geometries: {geometries} / Textures: {textures}</div>
      <div>Long tasks: {formatNumber(longTaskMsPerSecond, 0)} ms/s</div>
      <Divider sx={{ borderColor: 'rgba(255,255,255,0.2)' }} />
      {sections.length === 0
        ? <Typography variant="caption" color="#aaa">計測中...</Typography>
        : sections.map(section => <Box key={section.name} sx={{ mb: 0.25 }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {section.name}
            </span>
            <span style={{ flexShrink: 0 }}>{formatNumber(section.perFrameMs, 2)} ms/f</span>
          </Box>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', color: '#aaa', gap: 1 }}>
            <span>{formatNumber(section.callsPerSecond)} calls/s</span>
            <span>
              avg {formatNumber(section.avgCallMs, 2)} / max {formatNumber(section.maxCallMs, 2)} ms
            </span>
          </Box>
        </Box>)
      }
    </Stack>
  </Paper>;
}
