# 教材パッケージ v1 / v2 と Markdown オーサリング

`ankiniki content validate <file>`で、教材manifest（v1 / v2）とローカルの音声参照を検証する。`ankiniki content build <source.md> <output.json>`で、Markdownの教材ソースからローカル音声の`byteLength`・`sha256`を自動解決したv2 manifestを生成する。Ankiやbackendは不要。Ankiへの配布は、別コマンドの[`content export`](content-apkg.md)で行う。任意のAnkiコレクション交換・復元とは異なる。

## 試す

repoのルートでビルド後に実行する。

```sh
mise exec -- npm run build:packages
mise exec -- node apps/cli/dist/index.js content validate docs/examples/content/basic-practice/content.json
mise exec -- node apps/cli/dist/index.js content validate docs/examples/content/basic-practice/content.json --public --json
mise exec -- node apps/cli/dist/index.js content build docs/examples/content/markdown-practice/lesson.md docs/examples/content/markdown-practice/content.json --public --force --json
mise exec -- node apps/cli/dist/index.js content validate docs/examples/content/markdown-practice/content.json --public --json
```

成功時は項目数・練習数・検証したasset数を返す。`--json`は教材本文やローカルの絶対パスを含まないsummaryをstdoutへ出す。失敗は終了コード1で、`--json`ならエラーのJSONをstderrへ出す。

## Manifest

[v1サンプル](../examples/content/basic-practice/content.json)、[v2 Markdownサンプル](../examples/content/markdown-practice/content.json)と、実装の[ContentPackageV1Schema / ContentPackageV2Schema / AnyContentPackageSchema](../../packages/shared/src/content-package.ts)を参照する。未知のフィールド・形式・版・練習方法は拒否する。Ankiのノート形式へ暗黙に変換しない。

| 項目            | 内容                                              |
| --------------- | ------------------------------------------------- |
| `format`        | `ankiniki-content`固定                            |
| `formatVersion` | `1`（plain専用）または`2`（明示的plain/markdown） |
| `packageId`     | 教材を継続して識別するID                          |
| `revision`      | 正の安全な整数。本文やassetの改訂時に作者が増やす |
| `title`         | 空白以外を含むタイトル                            |
| `visibility`    | `public`または`private`。全項目の公開区分         |
| `license`       | 教材の配布条件の宣言。`public`で必須              |
| `items`         | 一つ以上の学習項目                                |
| `assets`        | 音声assetの一覧。音声なしなら空配列               |

各項目は`itemId`、`prompt`、`answer`、一つ以上の`activities`を持つ。`explanation`とHTTP(S)の`sourceUrl`は任意。

- **v1 (`formatVersion: 1`)**: `prompt`・`answer`・`explanation`はプレーンテキスト文字列として保持し、前後の空白や改行を変更しない。`**文字**`やHTMLらしい文字列もそのままの文字であり、rendererがMarkdown/HTML解釈する許可ではない。v1専用consumer（`ContentPackageV1Schema`）はv2を拒否する。
- **v2 (`formatVersion: 2`)**: `prompt`・`answer`・`explanation`は`{ "format": "plain" | "markdown", "text": "..." }`の明示形式を取る。`plain`はv1同様に文字どおり扱い、`markdown`は限定されたサブセット（段落・段落内改行・`**太字**`・`*斜体*`・順序なし/順序付き箇条書き・`http(s)`リンク・インラインコード・バッククォートフェンスコードブロック）のみ許可する。生HTMLタグ・画像・見出し・引用・水平線・テーブル・タスクリスト・ネストリスト・数式ブロック・`http(s)`以外のURL scheme・未閉鎖フェンス/インラインコードはスキーマ検証時に行番号付きで拒否する。HTMLやJavaScriptの例はコードスパンまたはコードブロック内に書く。

## Markdown オーサリング (`content build`)

[lesson.md のサンプル](../examples/content/markdown-practice/lesson.md)と[パーサ実装](../../packages/shared/src/content-authoring.ts)を参照する。

- 先頭の`--- ... ---`フロントマターに`packageId`・`revision`・`title`・`visibility`・任意の`license`・任意の`assets`（`assetId`・`path`・任意の`mediaType`・`visibility`・`license`）を宣言する。`mediaType`を省略した場合は`.wav`/`.mp3`/`.m4a`/`.ogg`から解決し、`byteLength`と`sha256`は`content build`が実ファイルから自動計算する。
- 各項目は`## item: <itemId>`で明示IDを宣言する（見出し文言・順番・本文ハッシュからIDを自動生成しない）。直後の` ```meta `ブロックに必須の`activities`と任意の`bodyFormat`（既定`markdown`または`plain`）・`sourceUrl`を書く。
- 本文セクションは`### Prompt`（必須）・`### Answer`（必須）・`### Explanation`（任意）。フェンスコードブロック内の`##`や`###`は区切りとして誤認識しない。
- 構文エラー・重複ID・不明なasset・未対応構文・パス境界外参照は元ファイル名と行番号付きで失敗する。`--public`指定時はprivateなpackageやassetを読み込む前に拒否し、既存出力ファイルは`--force`なしでは上書きしない（入力ソース・音声ファイルは`--force`でも保護する）。
- ローカル音声assetを含む教材は、相対パスの整合を保つためソースMarkdownと同じディレクトリへmanifestを出力する。

IDは英数字で始まる英数字・`.`・`_`・`-`の組み合わせ。`itemId`は教材内、`activityId`は項目内、`assetId`は教材内で一意にする。`contentActivityKey`は`packageId/itemId/activityId`を返す。本文・改訂番号をidentityに混ぜない。Anki note/card IDとは別の識別子であり、GUIDへの対応は[配布仕様](content-apkg.md)で定義する。

## 練習方法

- `recall`：`activityId`と`kind`を持つ通常の問い・答え。
- `audio-response`：上記に加えて、`promptAudioId`、0以上の有限値の`responseSeconds`、任意の`answerAudioId`。音声IDはmanifestのassetを参照する。
- `speak`（v2のみ）：`Prompt`の場面を見て、`Answer`を声に出して言う。`lang`（`en-US`のように地域まで）と、0以上の有限値の`responseSeconds`（言い始めるまでの目安。0は目安なし）を持つ。答えは端末の音声が読み上げるので、音声ファイルは要らない。別の言い方や理由は`Explanation`に書く。`Answer`に書いたものは、すべて読み上げられる。

v1は音源の部分区間、録音、採点、予定計算、任意の実行コードを含まない。CLIは再生や応答待ちを実行せず、定義と参照を検証する。

## 音声asset

長いMP3は、[`content split-audio`](../ja/user-guides/cli/README.md)で無音ごとに切り分けられる。切り分けた音声からは、`content draft-audio`で教材の下書きを作れる。

各assetは`assetId`、`kind: "audio"`、`path`、`mediaType`、`byteLength`、`sha256`、`visibility`、任意の`license`を持つ。public assetのlicenseは必須で、教材の宣言から自動で引き継がない。

`mediaType`は`audio/wav`、`audio/mpeg`、`audio/mp4`、`audio/ogg`から選ぶ。`byteLength`は正の安全な整数、`sha256`は小文字16進数64桁。CLIは全宣言assetの実ファイル・サイズ・SHA-256を確認する。未参照assetも検証対象。形式のデコードや各端末での再生可否までは保証しない。

`path`はmanifestの実ファイルがあるディレクトリからの相対パスで、区切りは`/`。絶対パス、URL、`..`、空の区間、Windows予約名、制御文字、URL解釈を変える文字などは使えない。パスの重複は大文字・小文字を区別せず検出する。音声ファイルを辿った実パスが教材ディレクトリ外にある場合も拒否する。

## 声に出して言う練習だけの教材

フロントマターに`speak: en-US`を書くと、`meta`ブロックのない項目はすべて`speak`の練習になる。`responseSeconds`は省略すると5秒。練習のIDは`speak`になる。

```markdown
---
packageId: my.english
revision: 1
title: 言えなかった英語
visibility: private
speak: en-US
---

## item: think-for-a-second

### Prompt

会議で、すぐに答えられない質問をされた。

「少し考えさせてください」

### Answer

Let me think about that for a second.

### Explanation

- 最初の言い方：Please give me time to think.
```

[サンプル](../examples/content/speaking/lesson.md)。AI にまず自分で試させたうえで残す文を最大 3 つこの形式で提案させるプロンプトは[AI 向け指示書](speaking-ai-instructions.md)に置いている。`meta`ブロックを書いた項目では、`bodyFormat`や`sourceUrl`だけを足すことも、`activities`で別の練習方法にすることもできる。`content build`の出力では、項目ごとに練習方法が書き出される。

`speak`を知らない古い版は、この教材を拒否する。通常の問い・答えとして表示することはない。

## 公開区分と個人データ

通常の検証はprivate教材も受け取る。`--public`は教材と全assetが明示的にpublicで配布条件が宣言されていることを追加検証する。未指定の区分や配布条件を推測せず、private依存があれば失敗する。このオプションは宣言を確認するもので、公開アップロードは行わない。

公開教材と個人用教材は別manifestにする。公開fixtureは自作資料のみとし、個人用の本文・音声は別のprivate repoやローカルに置く。manifestに個人の復習履歴・録音・profile・コレクションIDを追加すると、未知の項目として拒否される。

同じ教材からの[APKG配布](content-apkg.md)は実装済み。次は短い練習セッション。[用途・設計](../design/content-and-learning.md)に開発順序と完了条件を置く。
