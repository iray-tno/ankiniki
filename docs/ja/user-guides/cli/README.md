# Ankiniki CLI — ハンズオンガイド

ターミナルから Anki フラッシュカードを作成・学習・管理するための `ankiniki` CLIツール実践ガイドです。

> **English version:** [English guide here](../../../user-guides/cli/README.md)

---

## 事前準備

CLI を使用する前に以下が必要です。

1. **Anki デスクトップアプリ**が起動していること
2. **AnkiConnect アドオン**が Anki にインストールされていること（コード: `2055492159`）
   - Anki → ツール → アドオン → アドオンを取得 → コードを入力
3. **ML サービス（任意）**（`note generate` のみ。CLI が `mlServiceUrl`（既定 `http://localhost:8000`）を直接呼びます。ほかのコマンドでは不要で、CLI は自動起動しません）
   ```bash
   # プロジェクトルートから（初回のみ: mise exec -- npm run ml-service:install）
   mise exec -- npm run ml-service:dev
   ```

---

## インストール

```bash
# プロジェクトルートから CLI をビルド
mise exec -- npm run build --workspace=@ankiniki/cli

# ビルドなしで直接実行（開発モード）
cd apps/cli
mise exec -- npm run dev -- <コマンド>

# ビルド後に実行
node apps/cli/dist/index.js <コマンド>
```

---

## クイックスタート

```bash
# 接続確認
ankiniki status
ankiniki config --show

# はじめてのカードを追加
ankiniki note add "My Deck" "クロージャとは？" "外側のスコープの変数を参照する関数"

# デッキ内のカードを表示
ankiniki note list "My Deck"

# デッキを学習する
ankiniki study "My Deck"
```

---

## コマンド概要

コマンドは **`note`**（カード操作）と **`deck`**（デッキ管理）の2グループと、単独のユーティリティコマンドに分かれています。

```
ankiniki note add        カードを作成
ankiniki note list       デッキ内のカードを一覧表示
ankiniki note edit       $EDITOR でカードを編集
ankiniki note delete     Note ID でカードを削除
ankiniki note generate   AI でファイルまたは stdin からカードを生成
ankiniki note import     CSV / JSON / Markdown から一括インポート
ankiniki note tag        マッチしたノートのタグを一括追加・削除

ankiniki deck list       デッキ一覧（カード数つき）
ankiniki deck create     デッキを作成
ankiniki deck delete     デッキとカードを削除

ankiniki media check     どのノートも使っていないメディアを一覧表示
ankiniki media clean     使っていないメディアをAnkiのゴミ箱へ移動

ankiniki export          デッキを .apkg / CSV / JSON / 交換アーカイブでエクスポート
ankiniki bundle          Anki 不要で .apkg をオフライン作成
ankiniki study           ターミナルで学習セッション
ankiniki stats           レビュー統計ダッシュボード
ankiniki sync            AnkiWeb 同期を実行
ankiniki status          Anki・ML サービス（任意）の接続確認
ankiniki config          設定管理
```

---

## `note add` — フラッシュカードを作成

```bash
ankiniki note add [デッキ名] [表面] [裏面]
```

**使用例:**

```bash
# 引数で直接指定（最速）
ankiniki note add "JavaScript" "ホイスティングとは？" "宣言をスコープの先頭に移動する動作"

# タグとモデルを指定
ankiniki note add "Rust" "所有権とは？" "各値には必ず1つの所有者がある" \
  --tags "rust,memory,ownership" \
  --model "Basic"

# デフォルトデッキを使用（config で設定済みの場合）
ankiniki note add "モナドとは？" "自己関手の圏におけるモノイド対象"

# インタラクティブモード — すべてを対話形式で入力
ankiniki note add --interactive
ankiniki note add -i
```

| オプション        | 短縮形 | 説明                              |
| ----------------- | ------ | --------------------------------- |
| `--tags <tags>`   | `-t`   | タグ（カンマ区切り）              |
| `--model <model>` | `-m`   | カードモデル（デフォルト: Basic） |
| `--interactive`   | `-i`   | 対話形式で入力                    |

---

## `note list` — デッキ内のカードを表示

```bash
ankiniki note list <デッキ名> [--limit <n>]
```

**使用例:**

```bash
ankiniki note list "JavaScript"
ankiniki note list "JavaScript" --limit 50
```

| オプション    | 短縮形 | 説明                           |
| ------------- | ------ | ------------------------------ |
| `--limit <n>` | `-l`   | 表示件数上限（デフォルト: 10） |

---

## `note edit` — カードを編集

クエリでノートを検索し、一覧から選んで `$EDITOR` でフィールドを編集します。

```bash
ankiniki note edit <クエリ> [--deck <デッキ名>] [--limit <n>]
```

**使用例:**

```bash
ankiniki note edit "ホイスティング"
ankiniki note edit "tag:js" --deck "JavaScript"
ankiniki note edit "added:1" --limit 5
```

---

## `note delete` — カードを削除

```bash
ankiniki note delete <noteId> [--force]
```

Note ID は `ankiniki note list <デッキ>` で確認できます。

```bash
ankiniki note list "JavaScript"
# → 1. Card ID: 1700000001
#      Front: ホイスティングとは？

ankiniki note delete 1700000001
ankiniki note delete 1700000001 --force   # 確認をスキップ
```

---

## `note generate` — AI でカードを生成

ファイルまたはパイプ経由のコンテンツから、ML サービス（任意）を使ってカードを生成します。

```bash
ankiniki note generate <ファイル>   [オプション]
ankiniki note generate --stdin      [オプション]
```

**使用例:**

```bash
# ファイルから生成（拡張子からコンテンツタイプを自動判別）
ankiniki note generate README.md --deck "Docs"
ankiniki note generate src/auth.ts --deck "Code" --lang typescript

# stdin から読み込む
cat CHANGELOG.md | ankiniki note generate --stdin --deck "Releases"
git diff HEAD~1 | ankiniki note generate --stdin --content-type code --deck "Review"

# 確認なしで全カードを追加
ankiniki note generate README.md --deck "Docs" --yes
```

| オプション              | 短縮形 | 説明                                           |
| ----------------------- | ------ | ---------------------------------------------- |
| `--stdin`               |        | stdin からコンテンツを読み込む                 |
| `--deck <deck>`         | `-d`   | 対象デッキ                                     |
| `--content-type <type>` | `-t`   | `code` / `markdown` / `text`（自動判別）       |
| `--difficulty <level>`  |        | `beginner` / `intermediate` / `advanced`       |
| `--max-cards <n>`       | `-n`   | 生成する最大カード数（デフォルト: 5）          |
| `--lang <language>`     |        | プログラミング言語のヒント（コードファイル用） |
| `--tags <tags>`         |        | 追加タグ（カンマ区切り）                       |
| `--yes`                 | `-y`   | 確認なしで全カードを追加                       |

---

## `note import` — ファイルから一括インポート

**ファイル拡張子から形式が自動判別されます**（`.csv`, `.json`, `.md`、交換アーカイブは`.zip`）。

```bash
ankiniki note import <ファイル> [オプション]
```

### 交換アーカイブ

```bash
ankiniki note import programming.zip --preview   # 計画の表示のみ
ankiniki note import programming.zip             # 計画を表示してから取り込む
```

アーカイブを検証し、importした場合に何が起きるかをAnkiへ書き込まずに表示する。モデルは新規作成・同一・食い違い（種類、フィールド順、テンプレート、CSS）、メディアは保存・同一のため省略・食い違い（同じ名前で中身が違う）、作成するデッキ、新しいノートとして作る数、所属デッキへ移すカード、Ankiが重複として拒否するノートを示す。`--preview`では何も書き込まない。

`--preview`なしでは、計画に食い違いか止まるノートが1つでもあれば何も書かずに終了コード1で止まる。なければモデルとデッキを作り、メディアを保存し（既存のファイルは上書きしない）、各ノートを生のフィールドとタグで追加し、各カードを元の所属デッキへ移す。同じアーカイブをもう一度取り込むと、ノートが重複として拒否される。途中で書き込みが失敗すると、そこで止まり、書き込み済みのものを示して終了コード1になる。書き込み済みのものは戻さない。予定・復習履歴・ノートのGUID・デッキ設定は取り込まない。

#### 既存ノートの更新

```bash
ankiniki note import programming.zip --update --preview   # 変更をすべて表示
ankiniki note import programming.zip --update             # 表示し、確認してから書き込む
ankiniki note import programming.zip --update --backup ./backups
```

`--update`を付けると、すでにあるノートを拒否せずに更新する。モデルが同一で、ノートIDが同じか、IDで見つからなければ先頭フィールドが同じものを、同じノートとみなす。値の違うフィールドだけを置き換え、足りないタグを足す。タグは消さず、既存カードのデッキと予定も変えない。当たるノートがなければ新しく作る。

計画には、変わるフィールドの前と後を表示する。書き込む前に確認を求める。`--yes`で省略でき、端末以外から実行するときは必須。同じノートの候補が複数あるときと、アーカイブの作成後にAnkiで編集されたノートがあるときは、何も書かずに止まる。後者は`--overwrite-newer`で上書きできる。詳しくは[同じノートとみなす条件](../../../reference/exchange-archive.md#既存ノートの更新)を参照。

書き込む前に、置き換える前の文章と足すタグを、このコンピューターの `~/.ankiniki/updates` に平文で記録する。記録に失敗すれば何も変えない。`note undo`で元に戻せる。

```bash
ankiniki note undo --list      # 記録した更新の一覧（新しい順）
ankiniki note undo --preview   # 最新の更新を取り消すと何が変わるか
ankiniki note undo <id>        # 表示し、確認してから書き込む（--yesで確認を省略）
```

更新した文章をその後Ankiで編集していたノートは、一覧に出して、そのまま残す。新しく作ったノートは消さない。記録はデスクトップと共通で、自動では消えない。

`--backup <フォルダ>`を付けると、書き換えるノートのデッキを予定つきの`.apkg`に保存してから更新し、保存に失敗すれば何も変えない。Ankiは同じコンピューターで動いている必要がある。文章を戻すときは、Ankiでそのファイルを開き、ノートの更新を「常に」にして取り込む。残っているカードの予定は戻らない。詳しくは[バックアップで戻るもの](../../../reference/deck-backup.md)を参照。

### JSONから既存ノートを更新

```bash
ankiniki export "English" english.json --format json
# english.json を編集する
ankiniki note import english.json --update --preview   # 変更をすべて表示
ankiniki note import english.json --update             # 表示し、確認してから書き込む
```

`--update`を付けると、`noteId`のある項目はそのノートを書き換え、ない項目は`deckName`のデッキに足す。付けなければ、すべて新しいノートになる。

- 値の違うフィールドだけを置き換える。項目に書いていないフィールドは変えない。
- タグは項目の`tags`と同じにする。**`tags`にないタグは外れる。** 書き出した後にAnkiが付けた`leech`なども外れる。外すタグは計画にすべて表示する。`tags`自体がない項目では、タグを変えない。
- 予定・復習履歴・既存カードのデッキは変えない。`deckName`を書き換えてもカードは移らない。
- そのデッキにあってファイルにないノートは、一覧に出すだけで消さない。

はっきりしない項目が1つでもあれば、何も書かない。Ankiにない`noteId`、同じ`noteId`の重複、違うモデル、知らないフィールド、Ankiが拒否する新しいノートが当たる。`--yes`、`--backup <フォルダ>`、`note undo`は[アーカイブの更新](#既存ノートの更新)と同じ。

**ファイルには書き出した日時がない。** そのため、書き出した後にAnkiで編集した文章も、ほかの違いと同じように置き換わる。編集の直前に書き出し、計画に出る変更前の文章を確かめる。ノートを足したら、`noteId`が付くようにもう一度書き出す。

### CSV

```bash
ankiniki note import cards.csv
ankiniki note import cards.csv --preview
ankiniki note import cards.csv --deck "JavaScript" --tags "imported,js"
```

```csv
Front,Back,Deck,Tags,Model
"クロージャとは？","外側のスコープの変数を参照する関数","JavaScript","js,closures","Basic"
```

### JSON

```bash
ankiniki note import cards.json
ankiniki note import cards.json --deck "Rust"
```

```json
[
  {
    "front": "所有権とは？",
    "back": "Rust では各値に必ず1つの所有者がある。",
    "deck": "Rust",
    "tags": ["rust", "memory"]
  }
]
```

### Markdown

```bash
ankiniki note import cards.md
ankiniki note import cards.md --preview
```

```markdown
---
deck: Programming::TypeScript
tags: [typescript, types]
---

## ユニオン型とは？

**Front:** ユニオン型とは何ですか？
**Back:** 複数の型のいずれかを取れる型。`A | B` のように書く。
```

### 共通オプション

| オプション           | 短縮形 | 説明                                    |
| -------------------- | ------ | --------------------------------------- |
| `--format <fmt>`     | `-f`   | 形式を強制: `csv` / `json` / `markdown` |
| `--deck <デッキ>`    |        | デフォルトデッキ                        |
| `--model <モデル>`   |        | カードモデル（デフォルト: Basic）       |
| `--tags <タグ>`      |        | 追加タグ（カンマ区切り）                |
| `--preview`          | `-p`   | ドライラン（実際にはインポートしない）  |
| `--delimiter <文字>` | `-d`   | CSV 区切り文字（デフォルト: `,`）       |
| `--mapping <json>`   |        | CSV カスタム列マッピング                |

---

## `note tag` — タグの一括管理

AnkiConnect クエリにマッチするノートにタグをまとめて追加・削除します。

```bash
ankiniki note tag <クエリ> --add <タグ> [--remove <タグ>] [--deck <デッキ名>] [--yes]
```

**使用例:**

```bash
# デッキ内の全ノートにタグを付ける
ankiniki note tag "deck:Japanese" --add "n+1,active"

# タグを一括リネーム
ankiniki note tag "tag:old-tag" --remove "old-tag" --add "new-tag" --yes

# 今週追加したノートにタグを付ける
ankiniki note tag "added:7" --add "this-week" --yes
```

---

## `deck` — デッキ管理

```bash
ankiniki deck list
ankiniki deck create "Programming::TypeScript"
ankiniki deck delete "古いデッキ"
ankiniki deck delete "古いデッキ" --force
```

> `deck delete` はデッキ内の**すべてのカードも削除**します。デフォルトで確認プロンプトが表示されます。

---

## `export` — デッキをエクスポート

```bash
ankiniki export <デッキ名> [出力先] [--format apkg|csv|json|archive] [--query <クエリ>] [--include-sched]
```

| 形式      | 説明                                                                     |
| --------- | ------------------------------------------------------------------------ |
| `apkg`    | Anki パッケージ — Anki に直接インポート可（デフォルト）                  |
| `csv`     | スプレッドシート向け（全フィールド + タグ）                              |
| `json`    | ノートオブジェクトの JSON 配列                                           |
| `archive` | 交換アーカイブ（.zip）：ノート、モデル、カードごとのデッキ、参照メディア |

**使用例:**

```bash
ankiniki export "JavaScript"                              # → JavaScript.apkg
ankiniki export "JavaScript" --format csv                 # → JavaScript.csv
ankiniki export "JavaScript" --format json                # → JavaScript.json
ankiniki export "JavaScript" notes.apkg --include-sched
ankiniki export "JavaScript" --format csv --query "tag:hard"
ankiniki export "JavaScript" --format archive             # → JavaScript.zip
```

`--include-sched`を付けた`apkg`は、デッキの[バックアップ](../../../reference/deck-backup.md)になる。フィルターデッキに移っているカードは入らず、その枚数を警告する。

デッキは名前どおりのものとそのサブデッキだけが対象で、`*`と`_`はワイルドカードにならない。`--query`は`or`を含んでいても、そのデッキの中だけを絞り込む。`note edit`と`note tag`の`--deck`も同じ。

`archive`は[交換アーカイブ](../../../reference/exchange-archive.md)を書き出す。フィールドの生の値、モデルのフィールド・テンプレート・CSS、カードごとのデッキ（選んだノートの別デッキのカードも含む）、参照されるメディアを含む。予定・復習履歴・ノートのGUID・デッキ設定は含まない。参照メディアが見つからないとき、またはAnkiConnectに必要な機能がないときは、何も書かずに失敗する。`note import <file>.zip`で取り込める（先に計画だけ見るときは`--preview`）。

---

## `content split-audio` — 録音を短い音声に切り分ける

```bash
ankiniki content split-audio track.mp3 clips --preview         # 見つかった部分を一覧表示
ankiniki content split-audio track.mp3 clips                   # 部分ごとに1ファイル
ankiniki content split-audio track.mp3 clips --clips 1+2,3,4+5 # 選んでつなげる
```

無音で区切られた部分を見つけ、`clips/track-01.mp3`、`track-02.mp3`…に保存する。[教材](../../../reference/content-package.md)の`audio-response`の問いと答えに使える。対応形式はMP3だけ。音声は圧縮し直さずに写すので、切れ目は指定した位置から1フレーム（24〜72ミリ秒）以内でずれる。Ankiもffmpegも要らない。

| オプション           | 既定  | 説明                                     |
| -------------------- | ----- | ---------------------------------------- |
| `--preview`          |       | 何も書かずに、部分とファイルを一覧表示   |
| `--threshold <dB>`   | `-42` | これより小さい音を無音とみなす。0が最大  |
| `--min-silence <秒>` | `0.4` | これより短い無音では区切らない           |
| `--pad-before <秒>`  | `0.3` | 各部分の前に残す長さ                     |
| `--pad-after <秒>`   | `0.4` | 各部分の後に残す長さ                     |
| `--clips <一覧>`     |       | 保存する部分の番号。`+`でつなげる        |
| `--force`            |       | 既存のファイルを置き換える               |
| `--json`             |       | JSONで出力。失敗は標準エラーにJSONで出力 |

言葉が欠けたり部分が見つからなかったりするときは、しきい値を下げる（`-50`）。雑音で部分がつながるときは上げる（`-35`）。公開できない録音は、公開リポジトリに入れない。

---

## `content draft-audio` — 録音から教材の下書きを作る

```bash
ankiniki content split-audio track.mp3 clips --clips 1+2,3,4+5,6
ankiniki content draft-audio clips --package-id my.drills.unit-1
# clips/lesson.md を読んで直してから
ankiniki content push clips/lesson.md --deck "English::Drills"
```

音声2つごとに`audio-response`の項目を1つ作り、`clips/lesson.md`に書く。ファイル名の順に、問い・答え・問い・答え…と並べておく。文章は、手元のPCで動く音声認識が書く。**あくまで下書き**で、人名などをよく間違えるので、覚える前にすべて読んで確かめる。

**最初に一度だけ、音声認識を入れる**（約300MB。入っていなければ、CLIがフォルダを埋めたコマンドを表示する）。

```bash
npm install --prefix ~/.ankiniki/speech @huggingface/transformers@4.4.0
```

最初の実行で、huggingface.coからモデル（約250MB）をダウンロードする。音声はPCの外に送らない。2回目からはオフラインで動く。

| オプション                 | 既定                           | 説明                                                   |
| -------------------------- | ------------------------------ | ------------------------------------------------------ |
| `--package-id <id>`        |                                | 必須。カードを作ったあとは変えない                     |
| `--title <文>`             | フォルダ名                     | 教材の題名                                             |
| `--single`                 |                                | 音声1つを1項目にする（聞いて、同じことを言う）         |
| `--prompt <文>`            | `Listen and respond.`          | 問いの音声と一緒に出す文                               |
| `--response-seconds <秒>`  | `3`                            | 答えるまでの時間。0は制限なし                          |
| `--compare <フォルダ>`     |                                | 同じ内容の別の読み上げ。聞き取りが違った所を一覧にする |
| `--corrections <ファイル>` | フォルダの`corrections.json`   | `{ "聞こえた文": "正しい文" }`。毎回適用する           |
| `--language <コード>`      | `en`                           | 音声の言語                                             |
| `--model <名前>`           | `onnx-community/whisper-small` | ONNX形式のWhisperモデル                                |
| `--threads <数>`           | `1`                            | 使うCPUスレッド数                                      |
| `--speech-dir <フォルダ>`  | `~/.ankiniki/speech`           | 音声認識とモデルの置き場所                             |
| `--force`                  |                                | `lesson.md`を置き換える。**手で直した内容も消える**    |
| `--json`                   |                                | JSONで出力。失敗は標準エラーにJSONで出力               |

聞き取った文は音声の隣の`transcripts.json`に残るので、2回目は速い。作り直しても残したい直しは`corrections.json`に書く。1つの音声は30秒まで。項目のIDはファイル名から決まるので、名前を変えると別のカードになる。

---

## `content push` — 教材をAnkiに送る

```bash
ankiniki content push lesson.md --deck "English::Speaking" --preview
ankiniki content push lesson.md --deck "English::Speaking"
```

[教材](../../../reference/content-package.md)の新しい項目を教材の順に足し、変わった項目は前後を見せてから文章を置き換える（`--yes`で確認を省略）。学習の予定は変わらない。教材から消した項目は、名前を挙げるだけで消さない。Ankiが動いている必要がある。Ankiなしで学習するには、`content export lesson.md lesson.zip`で作ったファイルを、デスクトップの **On this computer** に足す。

---

## `media` — 使っていないメディアを見つけて消す

```bash
ankiniki media check          # 使っていない教材の音声と、見つからないファイルを一覧表示
ankiniki media clean          # 一覧を見せ、確認してから消す
ankiniki media check --all    # 教材の音声だけでなく、すべてのファイルを見る
```

教材の音声を変えて送り直すと、前の音声がAnkiに残る。既定では、教材の音声（`ankiniki-*`）だけを対象にし、開いているプロファイルのすべてのノートとノートタイプを調べる。`clean`の確認は`--yes`で省略でき、`check --json`はJSONで出力する。

消したファイルはAnkiのメディアのゴミ箱に入る。空にするまでは、Ankiの **ツール > メディアをチェック**（Check Media）から戻せる。次の同期で、AnkiWebとほかの端末からも消える。

`--all`のときは、一覧をよく見てから答える。名前がどこかに出てくれば使用中とみなすので、使っていないファイルが残ることはある。`_`で始まるファイルとLaTeXの画像は、一覧に出さない。`{{Word}}.mp3`のようにテンプレートで名前を組み立てるファイル（そのノートタイプは警告する）と、まだ追加していないノートだけが使うファイルは、使っていても一覧に出る。

---

## `restore` — デッキのバックアップを戻す

```bash
ankiniki restore rust-deck.apkg --preview       # 何が戻るかを表示
ankiniki restore rust-deck.apkg                 # 表示し、確認してから取り込む
ankiniki restore rust-deck.apkg --open-in-anki  # Ankiの画面で設定を選ぶ
```

Ankiにもうないノートが、学習予定と復習履歴ごと戻る。残っているノートは、文章も予定も今のまま。ただし、ファイルのほうが新しい編集なら文章だけ置き換わる。残っているカードの予定を巻き戻す方法はない。変えた文章を戻すには、更新のあとなら[`note undo`](#既存ノートの更新)を使う。それ以外は`--open-in-anki`で開き、ノートの更新を「常に」にする。Ankiは同じコンピューターで動いている必要がある。`--yes`で確認を省略でき、端末以外から実行するときは必須。詳しくは[バックアップで戻るもの](../../../reference/deck-backup.md)を参照。

---

## `stats` — レビュー統計

```bash
ankiniki stats                     # 全体ダッシュボード
ankiniki stats --brief             # 1行サマリー（ステータスバー向け）
ankiniki stats --deck "JavaScript" # 特定デッキに絞り込み
```

---

## `sync` — AnkiWeb 同期

```bash
ankiniki sync
```

Anki 内蔵の「同期」ボタンと同じ動作。AnkiWeb アカウントが Anki に設定されている必要があります。

---

## `config` — 設定管理

```bash
ankiniki config --show
ankiniki config --set defaultDeck=JavaScript
ankiniki config --edit
ankiniki config --reset
```

| キー             | デフォルト値            | 説明                                 |
| ---------------- | ----------------------- | ------------------------------------ |
| `ankiConnectUrl` | `http://localhost:8765` | AnkiConnect API のエンドポイント     |
| `mlServiceUrl`   | `http://localhost:8000` | ML サービス（generate のみで使用）   |
| `defaultDeck`    | `Default`               | デッキ未指定時に使用するデッキ名     |
| `defaultModel`   | `Basic`                 | モデル未指定時に使用するカードモデル |
| `debugMode`      | `false`                 | 詳細ログ出力                         |

設定は `~/.ankiniki.json` に保存されます。

---

## よくあるワークフロー

### コーディング中にその場でカードを追加する

```bash
ankiniki note add "Rust" \
  "Option::unwrap_or_else は何をする？" \
  "値を返す。値がなければクロージャを呼んでフォールバック値を計算する。" \
  --tags "rust,option"
```

### 読書ノートを一括インポート

```bash
ankiniki note import study-notes.md --preview
ankiniki note import study-notes.md
```

### PR の差分から AI でカードを生成

```bash
git diff main | ankiniki note generate --stdin --content-type code --deck "Review" --yes
```

### ターミナルで毎日のレビュー

```bash
ankiniki study "Programming" --count 10 --random
```

### デッキをバックアップ

```bash
ankiniki export "Programming::Rust" rust-deck.apkg --include-sched
```

### タグを一括リネーム

```bash
ankiniki note tag "deck:Japanese" --remove "todo" --add "done" --yes
```

---

## トラブルシューティング

| 問題                                             | 解決策                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------- |
| `Cannot connect to Anki`                         | Anki デスクトップが起動しているか、AnkiConnect がインストールされているか確認 |
| `Deck does not exist`                            | `ankiniki deck create "<name>"` でデッキを作成するか、デッキ名のスペルを確認  |
| `Import failed: Failed to communicate with Anki` | Anki と AnkiConnect が起動しているか、`ankiConnectUrl` が正しいか確認         |
| `Model does not exist`                           | Anki デスクトップの設定でモデル名を確認するか、`Basic` を使用                 |

AnkiConnect の動作確認: ブラウザで `http://localhost:8765` を開くとバージョン番号が表示されます。
