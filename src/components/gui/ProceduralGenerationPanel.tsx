import { useEffect, useState } from 'react';
import { useSnapshot } from 'valtio';
import {
  Alert, Box, Button, Divider, FormControl, FormControlLabel, InputLabel, MenuItem, Select, Stack, Switch, TextField, Typography,
} from '@mui/material';
import { store } from '@/lib/game';
import { useStoreData } from '@/lib/client/useStoreData';
import { clientState } from '@/lib/client/client';
import { proceduralJobState } from '@/lib/client/procedural';
import {
  generateSaveDataLineChoices,
  normalizeProceduralGenerationConfig,
  proceduralProcedures,
  type OsmRelationGenerationTarget,
  type ProceduralGenerationConfig,
  type ProceduralTrackGenerationSettings,
} from '@/lib/proceduralRegistry';
import { socket } from '../Client';
import { MessageCode, send } from '@/lib/ws';

const defaultBbox: [number, number, number, number] = [35.6, 139.6, 35.8, 139.8];

function updateProceduralConfig(updater: (config: ProceduralGenerationConfig) => void) {
  const next = normalizeProceduralGenerationConfig(store.data.proceduralGeneration);
  updater(next);
  const normalized = normalizeProceduralGenerationConfig(next);
  store.data.proceduralGeneration = normalized;
  if (socket && socket.readyState === WebSocket.OPEN)
    send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["proceduralGeneration"], normalized]);
}

function NumberField({
  label,
  value,
  onCommit,
  helperText,
  optional = false,
  disabled = false,
}: {
  label: string;
  value?: number;
  onCommit: (value: number | undefined) => void;
  helperText?: string;
  optional?: boolean;
  disabled?: boolean;
}) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(value === undefined ? '' : String(value));
  }, [value, focused]);

  const commit = () => {
    setFocused(false);
    const parsed = Number.parseFloat(text);
    if (!Number.isFinite(parsed)) {
      onCommit(undefined);
      return;
    }
    onCommit(parsed);
  };

  return <TextField
    label={label}
    size="small"
    fullWidth
    value={text}
    disabled={disabled}
    helperText={helperText}
    onFocus={() => setFocused(true)}
    onChange={event => setText(event.target.value)}
    onBlur={commit}
    onKeyDown={event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      }
    }}
  />;
}

export default function ProceduralGenerationPanel() {
  const config = useStoreData("proceduralGeneration");
  const { isAdmin, localMode } = useSnapshot(clientState);
  const job = useSnapshot(proceduralJobState);
  const [procedureId, setProcedureId] = useState(proceduralProcedures[0]?.id ?? '');
  const [procedureOptions, setProcedureOptions] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(
      (proceduralProcedures[0]?.options ?? []).map(option => [option.id, option.defaultValue]),
    ),
  );
  const [relationIdsText, setRelationIdsText] = useState(
    config.target?.relationIds.join(', ') ?? '',
  );
  const [relationIdsFocused, setRelationIdsFocused] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState('');

  useEffect(() => {
    if (!relationIdsFocused)
      setRelationIdsText(config.target?.relationIds.join(', ') ?? '');
  }, [config.target?.relationIds, relationIdsFocused]);

  const selectedProcedure = proceduralProcedures.find(procedure => procedure.id === procedureId);
  const target = config.target;
  const bbox = target?.bbox ?? defaultBbox;
  const tracks = config.settings?.tracks ?? {};
  const terrain = config.settings?.terrain ?? {};
  const buildings = config.settings?.buildings ?? {};
  const targetLine = config.options?.line;
  const targetLineLabel = targetLine
    ? generateSaveDataLineChoices.find(choice => choice.value === targetLine)?.label ?? targetLine
    : undefined;
  const hasTarget = !!target && target.relationIds.length > 0;

  const commitRelationIds = () => {
    setRelationIdsFocused(false);
    const relationIds = relationIdsText
      .split(/[,\s]+/)
      .map(value => Number.parseInt(value, 10))
      .filter(value => Number.isInteger(value) && 0 < value);
    updateProceduralConfig(next => {
      if (!relationIds.length) {
        next.target = undefined;
        return;
      }
      const currentBbox = next.target?.bbox ?? defaultBbox;
      next.target = {
        type: "osm-relation",
        relationIds,
        bbox: [...currentBbox] as [number, number, number, number],
      };
    });
  };

  const updateTargetBbox = (index: number, value: number | undefined) => {
    if (value === undefined) return;
    updateProceduralConfig(next => {
      const current = next.target ?? {
        type: "osm-relation" as const,
        relationIds: [],
        bbox: [...defaultBbox] as [number, number, number, number],
      };
      const nextBbox = [...current.bbox] as [number, number, number, number];
      nextBbox[index] = value;
      next.target = { ...current, bbox: nextBbox };
    });
  };

  const updateTracks = (patch: Partial<ProceduralTrackGenerationSettings>) => {
    updateProceduralConfig(next => {
      next.settings = {
        ...next.settings,
        tracks: { ...next.settings?.tracks, ...patch },
      };
    });
  };

  const updateTerrain = (patch: { enabled?: boolean; sampleIntervalMeters?: number }) => {
    updateProceduralConfig(next => {
      next.settings = {
        ...next.settings,
        terrain: { ...next.settings?.terrain, ...patch },
      };
    });
  };

  const updateBuildings = (patch: { enabled?: boolean }) => {
    updateProceduralConfig(next => {
      next.settings = {
        ...next.settings,
        buildings: { ...next.settings?.buildings, ...patch },
      };
    });
  };

  const handleProcedureChange = (id: string) => {
    setProcedureId(id);
    const procedure = proceduralProcedures.find(value => value.id === id);
    setProcedureOptions(Object.fromEntries(
      (procedure?.options ?? []).map(option => [option.id, option.defaultValue]),
    ));
  };

  const openJsonEditor = () => {
    setJsonText(JSON.stringify(
      normalizeProceduralGenerationConfig(store.data.proceduralGeneration),
      null,
      2,
    ));
    setJsonError('');
    setJsonOpen(true);
  };

  const applyJsonEditor = () => {
    try {
      const parsed = JSON.parse(jsonText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('JSON オブジェクトを入力してください');
      const source = parsed as Record<string, unknown>;
      const normalized = normalizeProceduralGenerationConfig(parsed);
      if (source.target && !normalized.target)
        throw new Error('target には relationIds と bbox（南<北、西<東）を正しく指定してください');
      store.data.proceduralGeneration = normalized;
      if (socket && socket.readyState === WebSocket.OPEN)
        send(socket, MessageCode.FROM_CLIENT_SET_PROP, [["proceduralGeneration"], normalized]);
      setJsonError('');
      setJsonOpen(false);
    } catch (error) {
      setJsonError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleRunProcedure = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN || !procedureId) return;
    send(socket, MessageCode.FROM_CLIENT_PROCEDURAL_JOB_REQUEST, {
      procedure: procedureId,
      options: procedureOptions,
    });
  };

  return <Box>
    <Typography variant="caption" fontWeight="bold">手続き型データ生成</Typography>

    <Stack spacing={0.75} sx={{ mt: 0.75 }}>
      <Typography variant="caption" fontWeight="bold" color="primary">ターゲット（OSMリレーション）</Typography>
      <Typography variant="caption" color="text.secondary">
        路線名ではなく OSM relation ID で指定します。bbox は [南, 西, 北, 東] の緯度経度です。
      </Typography>
      <TextField
        label="OSM Relation IDs"
        size="small"
        fullWidth
        value={relationIdsText}
        placeholder="例: 123456, 789012"
        helperText="カンマ区切り。複数指定した場合、先頭が基準線形、2番目が対向・複線用です。"
        onFocus={() => setRelationIdsFocused(true)}
        onChange={event => setRelationIdsText(event.target.value)}
        onBlur={commitRelationIds}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commitRelationIds();
          }
        }}
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.75 }}>
        <NumberField label="南 (south)" value={bbox[0]} onCommit={value => updateTargetBbox(0, value)} />
        <NumberField label="西 (west)" value={bbox[1]} onCommit={value => updateTargetBbox(1, value)} />
        <NumberField label="北 (north)" value={bbox[2]} onCommit={value => updateTargetBbox(2, value)} />
        <NumberField label="東 (east)" value={bbox[3]} onCommit={value => updateTargetBbox(3, value)} />
      </Box>

      <Divider />
      <Typography variant="caption" fontWeight="bold" color="primary">軌道の生成設定</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.75 }}>
        <NumberField label="軌間 (mm)" value={tracks.gaugeMm} onCommit={value => updateTracks({ gaugeMm: value })} />
        <NumberField label="設計速度 (km/h)" value={tracks.designSpeedKmh} onCommit={value => updateTracks({ designSpeedKmh: value })} />
        <NumberField label="最大曲線半径 (m)" optional value={tracks.maxCurveRadius} onCommit={value => updateTracks({ maxCurveRadius: value })} />
        <NumberField label="最小曲線半径 (m)" optional value={tracks.minCurveRadius} onCommit={value => updateTracks({ minCurveRadius: value })} />
        <NumberField label="最小曲線長 (m)" optional value={tracks.minCurveLength} onCommit={value => updateTracks({ minCurveLength: value })} />
        <NumberField label="最小緩和曲線長 (m)" optional value={tracks.minCurveArcLength} onCommit={value => updateTracks({ minCurveArcLength: value })} />
      </Box>

      <Divider />
      <Typography variant="caption" fontWeight="bold" color="primary">地形・建物データの生成設定</Typography>
      <FormControlLabel
        control={<Switch checked={terrain.enabled === true} onChange={event => updateTerrain({ enabled: event.target.checked })} />}
        label="地形データを生成する"
      />
      <NumberField
        label="地形サンプリング間隔 (m)"
        value={terrain.sampleIntervalMeters}
        helperText="路線に沿って標高タイルを取得する間隔"
        onCommit={value => updateTerrain({ sampleIntervalMeters: value })}
      />
      <FormControlLabel
        control={<Switch checked={buildings.enabled === true} onChange={event => updateBuildings({ enabled: event.target.checked })} />}
        label="沿線の建物データを取得する"
      />
      <Typography variant="caption" color="text.secondary">
        建物の形状（階高・基礎・バリエーション等）は Feature collections の建物設定で変更できます。
      </Typography>
      <Typography variant="caption" color="text.secondary">
        これらの設定はセーブデータの proceduralGeneration に保存されます（Save でファイルへ書き出し）。
      </Typography>

      <Divider />
      <Typography variant="caption" fontWeight="bold" color="primary">手動編集（JSON）</Typography>
      {!jsonOpen
        ? <Button size="small" variant="outlined" onClick={openJsonEditor}>JSONで編集</Button>
        : <>
          <TextField
            multiline
            minRows={10}
            maxRows={20}
            fullWidth
            value={jsonText}
            onChange={event => setJsonText(event.target.value)}
            error={!!jsonError}
            helperText={jsonError || 'proceduralGeneration の内容を直接編集できます'}
            sx={{ '& textarea': { fontFamily: 'monospace', fontSize: 11 } }}
          />
          <Stack direction="row" spacing={0.5}>
            <Button size="small" variant="contained" onClick={applyJsonEditor}>適用</Button>
            <Button size="small" variant="outlined" onClick={() => setJsonOpen(false)}>キャンセル</Button>
          </Stack>
        </>
      }

      <Divider />
      <Typography variant="caption" fontWeight="bold" color="primary">実行</Typography>
      {(!isAdmin || localMode) && (
        <Typography variant="caption" color="text.secondary">
          {localMode ? 'サーバー接続時に利用できます' : '実行には管理者モードが必要です'}
        </Typography>
      )}
      <Typography variant="caption" color={hasTarget ? 'text.secondary' : 'error.main'}>
        {hasTarget
          ? `対象: relation [${target!.relationIds.join(', ')}], bbox [${target!.bbox.join(', ')}]${targetLineLabel ? ` / 雛形: ${targetLineLabel}` : ''}`
          : 'ターゲットが未設定です'}
      </Typography>
      <FormControl size="small" fullWidth>
        <InputLabel>手続き</InputLabel>
        <Select
          label="手続き"
          value={procedureId}
          onChange={event => handleProcedureChange(event.target.value)}
          disabled={localMode || job.status === 'running'}
        >
          {proceduralProcedures.map(procedure => (
            <MenuItem key={procedure.id} value={procedure.id}>{procedure.title}</MenuItem>
          ))}
        </Select>
      </FormControl>
      {selectedProcedure?.options.map(option => option.type === 'select'
        ? <FormControl key={option.id} size="small" fullWidth>
          <InputLabel>{option.label}</InputLabel>
          <Select
            label={option.label}
            value={String(procedureOptions[option.id] ?? option.defaultValue)}
            onChange={event => setProcedureOptions(current => ({ ...current, [option.id]: event.target.value }))}
            disabled={localMode || job.status === 'running'}
          >
            {option.choices.map(choice => <MenuItem key={choice.value} value={choice.value}>{choice.label}</MenuItem>)}
          </Select>
        </FormControl>
        : <FormControlLabel
          key={option.id}
          control={<Switch
            checked={Boolean(procedureOptions[option.id] ?? option.defaultValue)}
            onChange={event => setProcedureOptions(current => ({ ...current, [option.id]: event.target.checked }))}
            disabled={localMode || job.status === 'running'}
          />}
          label={option.label}
        />)}
      <Button
        size="small"
        variant="contained"
        onClick={handleRunProcedure}
        disabled={localMode || !isAdmin || !hasTarget || job.status === 'running'}
      >
        {job.status === 'running' ? '実行中...' : '実行'}
      </Button>
      {job.status !== 'idle' && (
        <Alert severity={job.status === 'failed' ? 'error' : job.status === 'completed' ? 'success' : 'info'}>
          {job.message || job.status}
        </Alert>
      )}
      {job.logs.length > 0 && (
        <Box component="pre" sx={{
          m: 0,
          p: 0.75,
          maxHeight: 140,
          overflow: 'auto',
          bgcolor: 'rgba(255,255,255,0.06)',
          fontFamily: 'monospace',
          fontSize: 10,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}>
          {job.logs.slice(-20).join('\n')}
        </Box>
      )}
    </Stack>
  </Box>;
}
