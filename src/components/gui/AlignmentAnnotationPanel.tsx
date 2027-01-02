import { useEffect, useState } from 'react';
import { Button, ButtonGroup, Checkbox, IconButton, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import SaveIcon from '@mui/icons-material/Save';
import { useSnapshot } from 'valtio';
import { alignmentAnnotationEditorState } from '@/lib/client/alignmentAnnotationEditor';
import {
  isCenterlineReference,
  type AlignmentAnnotation,
  type AlignmentReference,
} from '@/lib/alignmentAnnotations';
import { useStoreData } from '@/lib/client/useStoreData';
import { gisState } from '@/lib/gis';
import { socket } from '../Client';
import { MessageCode, send } from '@/lib/ws';

function NumericField({
  label,
  value,
  onChange,
  signed = false,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number) => void;
  signed?: boolean;
}) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => {
    setText(value === undefined ? '' : String(value));
  }, [value]);
  const parsed = text.trim() === '' ? undefined : Number(text);
  const valid = parsed !== undefined
    && Number.isFinite(parsed)
    && (signed || parsed > 0);

  return <TextField
    label={label}
    size="small"
    value={text}
    inputMode="decimal"
    error={text.trim() !== '' && !valid}
    onChange={event => {
      const nextText = event.target.value;
      setText(nextText);
      const next = nextText.trim() === '' ? undefined : Number(nextText);
      if (next !== undefined && Number.isFinite(next) && (signed || next > 0))
        onChange(next);
    }}
  />;
}

function referenceLabel(reference: AlignmentReference | undefined) {
  if (!reference) return '未設定';
  if (isCenterlineReference(reference))
    return `${reference.centerlineOf.length}軌道の中心線`;
  return `${reference.collectionId ?? ''} / ${reference.featureIndex ?? ''}`;
}

function shapeLabel(shape: string | undefined) {
  if (shape === 'straight') return '直線';
  if (shape === 'circular') return '曲線';
  if (shape === 'transition') return '緩和曲線';
  return 'メモ';
}

export default function AlignmentAnnotationPanel() {
  const { isAdding, editingIndex, anchor, pending } = useSnapshot(alignmentAnnotationEditorState);
  const rawAnnotations = useStoreData('alignmentAnnotations');
  const annotations = (rawAnnotations ?? []) as AlignmentAnnotation[];
  const { selectedFeatures } = useSnapshot(gisState);
  const selectedFeature = selectedFeatures[0];

  const savePending = () => {
    if (!pending || (!pending.memo.trim() && !pending.shape)) return;
    const saved: AlignmentAnnotation = {
      kind: 'memo',
      selector: {
        ...pending.selector,
        fromStation: pending.startStation,
        toStation: pending.endStation,
      },
      station: pending.startStation,
      shape: pending.shape,
      radius: pending.radius,
      radiusMode: pending.radiusMode,
      radiusReference: pending.radiusReference,
      referenceRadius: pending.referenceRadius,
      radiusOffset: pending.referenceRadius !== undefined
        ? undefined
        : pending.radiusOffset,
      direction: pending.direction,
      transitionLength: pending.transitionLength,
      beginRadius: pending.beginRadius,
      endRadius: pending.endRadius,
      memo: pending.memo.trim(),
    };
    const next = [...annotations];
    if (editingIndex !== undefined) next[editingIndex] = saved;
    else next.push(saved);
    send(socket, MessageCode.FROM_CLIENT_SET_PROP, [['alignmentAnnotations'], next]);
    alignmentAnnotationEditorState.pending = undefined;
    alignmentAnnotationEditorState.anchor = undefined;
    alignmentAnnotationEditorState.editingIndex = undefined;
  };

  const startEditing = (index: number, annotation: AlignmentAnnotation) => {
    if (annotation.kind !== 'memo') return;
    const fromStation = annotation.selector.fromStation ?? annotation.station ?? 0;
    const toStation = annotation.selector.toStation ?? annotation.station ?? fromStation;
    alignmentAnnotationEditorState.isAdding = false;
    alignmentAnnotationEditorState.anchor = undefined;
    alignmentAnnotationEditorState.editingIndex = index;
    alignmentAnnotationEditorState.pending = {
      selector: { ...annotation.selector },
      startStation: Math.min(fromStation, toStation),
      endStation: Math.max(fromStation, toStation),
      startCoordinate: [0, 0],
      endCoordinate: [0, 0],
      shape: annotation.shape,
      radius: annotation.radius,
      radiusMode: annotation.radiusMode ?? 'track',
      radiusReference: annotation.radiusReference,
      referenceRadius: annotation.referenceRadius,
      radiusOffset: annotation.radiusOffset,
      direction: annotation.direction,
      transitionLength: annotation.transitionLength,
      beginRadius: annotation.beginRadius,
      endRadius: annotation.endRadius,
      memo: annotation.memo,
    };
  };

  const setPending = (values: Partial<NonNullable<typeof pending>>) => {
    if (!alignmentAnnotationEditorState.pending) return;
    Object.assign(alignmentAnnotationEditorState.pending, values);
  };

  return <Paper sx={{ p: 1, mt: 1, pointerEvents: 'auto', userSelect: 'none' }}>
    <Typography variant="subtitle2" gutterBottom>線形注釈</Typography>
    <Typography variant="caption" color="text.secondary">
      追加: 線分の始点→終点をクリック / 編集: 一覧の鉛筆アイコン
    </Typography>
    <Stack spacing={1}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Checkbox
          checked={isAdding}
          onChange={(event) => {
            alignmentAnnotationEditorState.isAdding = event.target.checked;
            if (!event.target.checked) {
              alignmentAnnotationEditorState.anchor = undefined;
              alignmentAnnotationEditorState.pending = undefined;
              alignmentAnnotationEditorState.editingIndex = undefined;
            }
          }}
        />
        <Typography variant="body2">線分をクリックして区間注釈を追加</Typography>
      </Stack>
      {isAdding && !anchor && <Typography variant="caption" color="text.secondary">
        注釈を付けたい線分の始点をクリックしてください。
      </Typography>}
      {isAdding && anchor && <Stack spacing={0.5}>
        <Typography variant="caption" color="text.secondary">
          始点: {anchor.station.toFixed(1)}m（{anchor.selector.collectionId} / {anchor.selector.featureIndex}）
        </Typography>
        <Typography variant="caption" color="text.secondary">
          同じ線分の終点をクリックしてください。
        </Typography>
        <Button
          size="small"
          variant="outlined"
          onClick={() => {
            alignmentAnnotationEditorState.anchor = undefined;
          }}
        >
          始点をやり直す
        </Button>
      </Stack>}
      {pending && <Stack spacing={1}>
        <Typography variant="subtitle2">
          {editingIndex !== undefined ? '注釈を編集' : '新しい注釈'}
        </Typography>
        <Typography variant="caption">
          {pending.selector.collectionId} / {pending.selector.featureIndex}
        </Typography>
        <Stack direction="row" spacing={1}>
          <NumericField
            label="始点 (m)"
            value={pending.startStation}
            onChange={value => setPending({
              startStation: value,
              selector: {
                ...pending.selector,
                fromStation: value,
                toStation: pending.endStation,
              },
            })}
          />
          <NumericField
            label="終点 (m)"
            value={pending.endStation}
            onChange={value => setPending({
              endStation: value,
              selector: {
                ...pending.selector,
                fromStation: pending.startStation,
                toStation: value,
              },
            })}
          />
        </Stack>
        <ButtonGroup size="small">
          {(
            [
              ['straight', '直線'],
              ['circular', '曲線'],
              ['transition', '緩和曲線'],
            ] as const
          ).map(([shape, label]) =>
            <Button
              key={shape}
              variant={pending.shape === shape ? 'contained' : 'outlined'}
              onClick={() => {
                alignmentAnnotationEditorState.pending!.shape =
                  pending.shape === shape ? undefined : shape;
              }}
            >
              {label}
            </Button>
          )}
        </ButtonGroup>
        {(pending.shape === 'circular' || pending.shape === 'transition') && (
          <ButtonGroup size="small">
            {(['left', 'right'] as const).map(direction =>
              <Button
                key={direction}
                variant={pending.direction === direction ? 'contained' : 'outlined'}
                onClick={() => {
                  alignmentAnnotationEditorState.pending!.direction =
                    pending.direction === direction ? undefined : direction;
                }}
              >
                {direction === 'left' ? '左カーブ' : '右カーブ'}
              </Button>
            )}
          </ButtonGroup>
        )}
        {pending.shape === 'circular' && <Stack spacing={1}>
          <ButtonGroup size="small">
            {(
              [
                ['track', 'この軌道の半径'],
                ['reference', '基準線基準'],
              ] as const
            ).map(([mode, label]) =>
              <Button
                key={mode}
                variant={(pending.radiusMode ?? 'track') === mode ? 'contained' : 'outlined'}
                onClick={() => setPending({
                  radiusMode: mode,
                  radiusReference: mode === 'reference'
                    ? pending.radiusReference
                    : undefined,
                })}
              >
                {label}
              </Button>
            )}
          </ButtonGroup>
          {(pending.radiusMode ?? 'track') === 'track'
            ? <NumericField
              label="曲線半径 R (m)"
              value={pending.radius}
              onChange={value => setPending({ radius: value })}
            />
            : <Stack spacing={0.5}>
              <NumericField
                label="基準線の曲線半径 R (m)"
                value={pending.referenceRadius}
                onChange={value => setPending({
                  referenceRadius: value,
                  radiusOffset: undefined,
                })}
              />
              <Typography variant="caption" color="text.secondary">
                基準線: {referenceLabel(pending.radiusReference)}
              </Typography>
              <Button
                size="small"
                variant="outlined"
                disabled={!selectedFeature}
                onClick={() => setPending({
                  radiusReference: selectedFeature
                    ? {
                      collectionId: selectedFeature.featureCollectionId,
                      featureIndex: selectedFeature.featureIndex,
                    }
                    : undefined,
                })}
              >
                選択中の地物を基準線に設定
              </Button>
              <Button
                size="small"
                variant="outlined"
                disabled={new Set(selectedFeatures.map(feature =>
                  `${feature.featureCollectionId}\0${feature.featureIndex}`
                )).size < 2}
                onClick={() => {
                  const unique = new Map(selectedFeatures.map(feature => [
                    `${feature.featureCollectionId}\0${feature.featureIndex}`,
                    {
                      collectionId: feature.featureCollectionId,
                      featureIndex: feature.featureIndex,
                    },
                  ]));
                  if (unique.size < 2) return;
                  setPending({
                    radiusReference: { centerlineOf: [...unique.values()] },
                  });
                }}
              >
                選択中の複数地物の中心を基準線に設定
              </Button>
              <Typography variant="caption" color="text.secondary">
                基準線となる地物がない場合は、複数の地物を選択して中心線を基準にできます。
              </Typography>
            </Stack>}
        </Stack>}
        {pending.shape === 'transition' && <Stack spacing={1}>
          <NumericField
            label="緩和曲線長 (m)"
            value={pending.transitionLength}
            onChange={value => setPending({ transitionLength: value })}
          />
          <NumericField
            label="始点半径 (m)"
            value={pending.beginRadius ?? undefined}
            onChange={value => setPending({ beginRadius: value })}
          />
          <NumericField
            label="終点半径 (m)"
            value={pending.endRadius ?? undefined}
            onChange={value => setPending({ endRadius: value })}
          />
          <Typography variant="caption" color="text.secondary">
            半径を空欄にするとその側は直線（曲率0）になります。
          </Typography>
        </Stack>}
        <TextField
          size="small"
          label="メモ（任意）"
          value={pending.memo}
          onChange={(event) => {
            alignmentAnnotationEditorState.pending!.memo = event.target.value;
          }}
        />
        <Stack direction="row" spacing={1}>
          <Button
            size="small"
            variant="contained"
            startIcon={<SaveIcon />}
            disabled={!pending.memo.trim() && !pending.shape}
            onClick={savePending}
          >
            {editingIndex !== undefined ? '更新' : '保存'}
          </Button>
          <Button
            size="small"
            variant="outlined"
            onClick={() => {
              alignmentAnnotationEditorState.pending = undefined;
              alignmentAnnotationEditorState.editingIndex = undefined;
            }}
          >
            キャンセル
          </Button>
        </Stack>
      </Stack>}
      {annotations.length > 0 && <Stack spacing={0.5}>
        <Typography variant="body2">保存済み注釈: {annotations.length}件</Typography>
        {annotations.map((annotation, index) => {
          if (annotation.kind !== 'memo') return null;
          const fromStation = annotation.selector.fromStation;
          const toStation = annotation.selector.toStation;
          const radiusText = annotation.shape === 'circular'
            ? annotation.radiusMode === 'reference'
              ? annotation.referenceRadius
                ? `基準線 R=${annotation.referenceRadius}m`
                : annotation.radiusOffset !== undefined
                  ? `基準線${annotation.radiusOffset >= 0 ? '+' : ''}${annotation.radiusOffset}m`
                  : '半径未設定'
              : annotation.radius ? `R=${annotation.radius}m` : '半径未設定'
            : '';
          return <Stack key={index} direction="row" spacing={0.5} alignItems="center">
            <Typography variant="caption" sx={{ flex: 1 }}>
              [{shapeLabel(annotation.shape)}]
              {fromStation !== undefined && toStation !== undefined
                ? ` ${fromStation.toFixed(1)}m～${toStation.toFixed(1)}m`
                : ''}
              {radiusText ? ` ${radiusText}` : ''}
              {` ${annotation.memo || '（メモなし）'}`}
            </Typography>
            <Tooltip title="注釈を編集">
              <IconButton
                size="small"
                aria-label="注釈を編集"
                onClick={() => startEditing(index, annotation)}
              >
                <EditIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="注釈を削除">
              <IconButton
                size="small"
                color="error"
                aria-label="注釈を削除"
                onClick={() => {
                  const next = annotations.filter((_, itemIndex) => itemIndex !== index);
                  send(socket, MessageCode.FROM_CLIENT_SET_PROP, [['alignmentAnnotations'], next]);
                }}
              >
                <DeleteIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>;
        })}
      </Stack>}
    </Stack>
  </Paper>;
}
