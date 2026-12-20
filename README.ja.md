# Open Railway Sim

Open Railway Sim (ORS) はオープンソースの鉄道シミュレーターです。

- Next.js アプリ

## Quick Start

1. Clone or fork `openrailwaysim`:

```sh
git clone https://github.com/Densyakun/openrailwaysim.git
```

2. Install all dependencies:

```sh
cd openrailwaysim
npm install
```

3. Run websocket server:

```sh
npm run ws
```

4. Run app:

```sh
npm run dev
```

5. 起動時にログイン画面が表示されます。接続先の WebSocket サーバー URL とパスワードを入力して「サーバーに接続」を押してください。

WebSocket サーバーを使わずに試す場合は、`npm run dev:local` で起動するか、ログイン画面で「ローカルモードで開始」を押します。

## 列車の作成

- 運転台はOtherBodyに追加することができます。OtherBodyに運転台を複数追加したい場合や、ボギーに運転台を追加したい場合は、ボギーなどにジョイントされたOtherBodyを作成してください。
- Standard Modeでは両端の車両に運転台が追加されます。

## 列車ダイヤ

- タイムゾーンはデフォルトで Asia/Tokyo になります

## その他

#### シミュレーションするもの

- 粘着式鉄道
- ラック式鉄道
- 鋼索鉄道
- 鉄輪式リニア

#### シミュレーションしないもの

- モノレール
- ゴムタイヤ、案内軌条式鉄道
- 浮上式鉄道
- 索道、ロープウェイ

### データのファイル形式と参照について

ORSでは、インターネット上にあるファイルをURLで参照します。

#### 3Dデータのファイル形式

現在、glTF（glb）のみ対応しています。

#### セーブデータをURLから読み込む

Settings パネルの「Save data URL」にセーブデータのJSONを指定すると、URLからセーブデータを読み込めます。`?save=<URL>` を付けて起動した場合も、接続後に自動で読み込みます。

```text
https://raw.githubusercontent.com/Densyakun/openrailwaysim-saves/main/yamanote.json
```

URLの読み込みは管理者モードでのみ利用できます。読み込んだURLは「URLセーブデータ候補」に追加され、次回以降は候補を選択するだけで読み込めます。

#### 複数のセーブデータで共通データを参照する

セーブデータのトップレベルに `includes` を追加すると、別のJSONファイルを共通データとして読み込めます。相対URLは読み込み元のURLを基準に解決されます。

```json
{
  "includes": [
    "./shared/stations/shinjuku.json",
    "./shared/trains/E217.json"
  ],
  "originCoordinate": [139.7, 35.691],
  "tracks": {}
}
```

`includes` は先に書いたものから順にマージされ、読み込み元のセーブデータが最後に上書きします。共通データと同一の項目は保存時に重複して書き出されないため、複数のセーブデータが同じ駅・車両データを参照できます。

セーブデータはアプリ本体とは別のリポジトリ（`openrailwaysim-saves`）で管理します。`ORS_SAVES_DIR` にそのリポジトリのパスを指定すると、サーバーとMCPはそのディレクトリを読み書きします。

```sh
git clone https://github.com/Densyakun/openrailwaysim-saves.git ../openrailwaysim-saves

# .env
ORS_SAVES_DIR=../openrailwaysim-saves
```

`ORS_SAVES_DIR` を省略した場合は `./saves` を使用します。`npm run generate:saves` も同じディレクトリに初期データを生成します。

WebSocket サーバー起動時に読み込むセーブデータは、`ORS_SAVE_NAME` で指定できます（拡張子なしのセーブ名）。省略した場合は `.current-save` に記録されたセーブデータ、なければ `default` を読み込みます。

```sh
ORS_SAVE_NAME=yamanote npm run ws
```

#### OSMから軌道の線形を生成する

`npm run generate:saves` は Overpass API から路線のリレーションを取得し、LineString の曲率から直線区間と曲線区間を判定して、直線・緩和曲線・円曲線を接続した軌道を生成します。円曲線半径は LineString への円フィットから近似し、緩和曲線長は在来線のカント・乗り心地・カント不足の変化から算出しています。

```sh
# すべての路線を生成
npm run generate:saves

# 特定の路線だけ生成
npx tsx scripts/generate-save-data.ts --line=yamanote

# OSMキャッシュを無視して再取得
npx tsx scripts/generate-save-data.ts --refresh-osm
```

OSMの取得結果は `scripts/.osm-cache/` にキャッシュされます。

### 接続パスワードとユーザー名

WebSocket サーバーには、環境変数でパスワードを設定できます。

```sh
# 接続にパスワードを要求する
CONNECTION_PASSWORD=mypassword npm run ws

# 管理パスワード（現在は予約済み、後で使用予定）
ADMIN_PASSWORD=adminpass npm run ws

# 両方設定
CONNECTION_PASSWORD=mypassword ADMIN_PASSWORD=adminpass npm run ws
```

環境変数を `.env` ファイルに記述することもできます（プロジェクトルートに配置）：

```
CONNECTION_PASSWORD=mypassword
ADMIN_PASSWORD=adminpass
```

- パスワードが設定されている場合、起動時のログイン画面でパスワードを入力します。
- パスワードが設定されていない場合、サーバーに接続すると自動的に認証されます。ユーザー名はログイン画面または Settings パネル（歯車アイコン）から変更できます。
- ユーザー名は32文字以内です。
- 接続中のユーザー一覧は Users パネル（Peopleアイコン）から確認できます。

### 接続先サーバーの指定

起動時のログイン画面、または Settings パネルの「Server URL」から、接続するWebSocketサーバーを変更できます。

- 空欄の場合は、ページを配信しているホストの `ws://<ホスト名>:8080/ws` に接続します。
- URLを確定（Enterまたはフォーカスアウト）すると再接続します。
- 入力したURLはブラウザの localStorage に保存され、次回アクセス時も使用されます。

### ローカルモード

WebSocket サーバーを起動せずに、ブラウザ内のローカルサーバーで動作確認できます。

- `npm run dev:local` で起動する
- 通常の `npm run dev` で起動し、ログイン画面で「ローカルモードで開始」を押す
- URL に `?local` を付けた場合もローカルモードで起動する
- セーブデータは保存されません（URL から読み込むことはできます）
- キャッシュがない場合、地形CSGはクライアント側で計算されます

### 地形生成について

地形の生成には、次の地図タイルを使用しています:

- [国土地理院 標高タイル（基盤地図情報数値標高モデル）](https://maps.gsi.go.jp/development/ichiran.html#dem)
