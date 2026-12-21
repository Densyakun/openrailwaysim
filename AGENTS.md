# AGENTS.md

## 開発方針

- 本プロジェクトは GitHub のイシュー／マイルストーンベースで開発する。
- 実装を始める前に、対応する GitHub イシューを確認し、目的・完了条件・関連イシューを把握すること。
- コミットおよびプルリクエストでは、対応するイシュー番号を参照する（例: `Refs #123`, `Closes #123`）。
- イシューに沿った自動実装を求められた場合は `github-issue-implement` スキルに従うこと。
- 実装中に判明した仕様変更や追加作業は、必要に応じて GitHub イシューへ記録する。

## OSMデータ取得・周辺線路生成の再利用

セーブデータ生成時の OSM 取得・周辺線路生成は `scripts/generate-save-data.ts` に実装されている。他の路線・機能で再利用する場合は、同じ処理を複製せず、以下の関数と方針を使うこと。

### 実行方法

```sh
# 山手線のセーブデータを生成（キャッシュ利用）
npx tsx scripts/generate-save-data.ts --line=yamanote

# OSMキャッシュを無視して再取得
npx tsx scripts/generate-save-data.ts --line=yamanote --refresh-osm

# セーブ名を指定
npx tsx scripts/generate-save-data.ts --line=yamanote --save-name=yamanote-test
```

- 出力先は環境変数 `ORS_SAVES_DIR`（未指定は `./saves`）。
- OSM キャッシュは `scripts/.osm-cache/`、地形キャッシュは `scripts/.terrain-cache/`。
- 周辺線路のキャッシュ名は `yamanote-surrounding-railways-1km`。
- Overpass API の取得は `lib/osm.ts` の `fetchOsm` を使用する。
- 地形CSGキャッシュは `scripts/generate-terrain-csg-cache.ts` で別途生成する（時間がかかるため必要な場合のみ）。

### 周辺OSMデータの収集方針

- 対象路線の座標から1km拡張した bbox を作り、その範囲の鉄道を一括取得する。
- Overpass クエリは生ジオメトリを保持するため `out geom` を使う。
- 鉄道ウェイは `way["railway"~"^(rail|light_rail|subway|tram|monorail)$"]`、プラットホームは `way["railway"="platform"]`、駅は `node["railway"="station"]` を取得する。
- OSM の座標は簡略化せずそのままインポートする。
- 対象路線の本線から1km以内にある feature だけを残す。
- 本線リレーションのメンバー way は OSM way ID で除外する。
- 本線と完全に重なる非サービス線路は、座標の点対線分距離で除外する（`yard` / `siding` / `spur` / `crossover` は渡り線等のため残す）。
- 周辺線路は線路名で分類せず、最寄りの対象駅ごとに `yamanote-surrounding-railways-<stationId>` のような FeatureCollection に分類する。
- 駅・建物は別 FeatureCollection（`yamanote-surrounding-stations`, `yamanote-buildings`）にまとめる。

### 再利用可能な関数

現在は `scripts/generate-save-data.ts` 内の非export関数。他モジュールから使う場合は共通化・export してから利用する。

- `expandCoordinateBbox(coordinates, marginMeters)`: 座標群から距離マージン付き bbox を作る。
- `createLineProximity(lines)`: 対象線形への近傍判定（点対線分距離・グリッド探索）を作る。
- `isFeatureNearLine(feature, proximity, maxDistance)`: feature が対象線形から指定距離以内か判定する。
- `isFeatureCoveredByLine(feature, proximity, tolerance)`: feature 全体が対象線形に重なっているか判定する。
- `getOsmWayId(feature)`: `way/<id>` 形式から OSM way ID を取得する。
- `findNearestStation(feature, stations)`: feature の最寄り駅を取得する。
- `loadCachedOsm(name, query)`: Overpass 結果を `scripts/.osm-cache/<name>.json` にキャッシュして返す。
- `mergeOsmFeatures(responses, kind)`: OSM要素を Feature に変換し、ID単位で重複排除する。
- `loadTerrainAlongCoordinates(coordinates, interval)`: 沿線の地形タイルをキャッシュ付きで取得する。
- `lib/osm.ts` の `fetchOsm` / `osmToGeoJSON`: 既存の汎用OSM取得・GeoJSON変換。

### 他路線へ適用するときの変更点

- 対象路線の座標（本線の外回り・内回りなど）を渡す。
- 除外対象の本線リレーションから way ID セットを作る。
- FeatureCollection の分類に使う駅一覧を渡す。
- 周辺距離（既定1km）とキャッシュ名を路線ごとに分ける。
- 取得後に、本線リレーションの way が周辺コレクションに残っていないこと、周辺線路が駅ごとに分類されていること、生ジオメトリが保持されていることを確認する。
- 変更後は `npx eslint scripts/generate-save-data.ts` と `npm test` を実行する。
