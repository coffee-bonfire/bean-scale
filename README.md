# コーヒー豆 10gチャレンジ

ビンのコーヒー豆をスプーンですくい、スケールに載った器へ **10.0〜10.3g** 入れるまでの時間を競う、物理パズル型のタイムアタックゲームです。
[クソアプリ Advent Calendar](https://qiita.com/advent-calendar) 向けに作りました。

<!-- 公開後に差し替える -->
- プレイ: https://（GitHub Pages の URL）
- 記事: https://（Qiita の URL）

## 遊び方

- マウス（スマホは指）でスプーンを動かす
- ホイール・A / D キー・画面下のボタンでスプーンを傾ける
- 器の重さが 10.0〜10.3g で「安定」したらクリア
- 入れすぎたら、器からすくってビンに戻せる
- 床やスケールに落ちた豆は灰色になり、もう拾えない
- 残りの豆を全部集めても 10g に届かなくなったら失格

### クソポイント

- 豆の重さがばらばら（大 0.18g・中 0.15g・小 0.12g、たまに割れ豆 0.07g）
- 手が震える
- 豆が滑りやすく、こぼれやすい
- スケールの数値がふらつく

## ローカルで動かす

ES Modules を使っているので、`file://` で直接開くと動きません。簡易サーバーを立てて開いてください。

```sh
python3 -m http.server
# http://localhost:8000/ を開く
```

## テスト

Node.js 標準のテストランナーを使います。npm パッケージは不要です。

```sh
node --test
```

## ファイル構成

```
├─ index.html        … 見た目（HTML・CSS）
├─ main.js           … 物理・描画・入力
├─ rules.js          … 判定ロジック（丸め・クリア/失格判定。Matter.js 非依存）
├─ rules.test.js     … rules.js の境界値テスト
└─ .github/workflows/ci.yml … テスト（node --test）と GitHub Pages への公開（ワークフロー名：Test and Deploy to GitHub Pages）
```

### 調整用の定数（main.js）

| 定数 | 内容 |
| --- | --- |
| `KINDS` | 豆の種類（大きさ・重さ・出現率） |
| `BEAN_OPT` | 豆の摩擦・反発 |
| `TREMOR` | 手の震えの強さ |
| `SPOON_ACC` | スプーンの最大加速度 |
| `SPOON` | スプーンのくぼみの幅と深さ（容量） |

## 使用ライブラリ・ライセンス

| 名前 | 用途 | ライセンス |
| --- | --- | --- |
| [Matter.js](https://github.com/liabru/matter-js) 0.19.0 | 物理演算（CDN 読み込み） | MIT |
| [M PLUS Rounded 1c](https://fonts.google.com/specimen/M+PLUS+Rounded+1c) | 本文フォント（Google Fonts） | SIL Open Font License 1.1 |
| [Share Tech Mono](https://fonts.google.com/specimen/Share+Tech+Mono) | スケール表示フォント（Google Fonts） | SIL Open Font License 1.1 |

画像素材はすべて Canvas 2D API でコードから描画しており、外部の素材は使っていません。

## 改良ネタ（後日）

### 技術
- TypeScript 化（Vite ＋ Vitest）
- 決定論的リプレイ（乱数のシードと入力を記録して再生する）
- 性能計測（豆の数・サブステップ数と FPS の関係）
- 改ざんできないランキング（サーバー側で入力を再シミュレーションして検証する）
- Matter.js を npm 経由で読み込み、バージョンを固定する

### ゲーム
- ノーマルモードとハードモードを選べるようにする
  - 変える候補：手の震え（`TREMOR`）、豆の滑りやすさ（`BEAN_OPT`）、許容幅（ハードは 10.0〜10.1g など）、スケールのふらつき、豆の数
  - ハードモードでは、ときどき障害物が飛んでくる（スプーンや器に当たって豆がこぼれる）
  - ベストタイムはモードごとに保存する
  - 共有する文面にモード名を入れる
- スマホの傾きでスプーンを操作する（DeviceOrientation）
- 縦画面専用のレイアウト（ビンを上、器を下に置く。物体の座標を作り直す必要がある）
- 目標の重さを選べるようにする（エスプレッソ用 18g、ドリップ用 15g など）
- 豆の種類（浅煎り・深煎り）で重さや滑りやすさを変える
- 「犠牲になった豆」の数をランキングにする（少ないほど上位）
- 静電気で豆がスプーンにくっつく、などのクソ要素を追加する
