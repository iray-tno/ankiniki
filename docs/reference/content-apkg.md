# 教材からAnkiへの配布

更新日：2026-10-15。

`content export`は[教材v1 / v2](content-package.md)から、モデル・カード・参照音声を含む単独のAnkiデッキpackageを生成する。Ankiやbackendの起動は不要。CLIはmiseで指定されたNode.js 24.19を使う。

## 試す

repoのルートで実行する。

```sh
mise exec -- npm run build:packages
mise exec -- node apps/cli/dist/index.js content export docs/examples/content/basic-practice/content.json practice.apkg --modified-at 2026-10-14T12:00:00Z --public --json
```

サンプルは4ノート・4カード・1音声を生成する。成功時のJSONはstdout、失敗時のJSONはstderrで終了コード1。音声の欠落、サイズ・ハッシュ不一致、未対応形式などは出力前に拒否する。

入力は`content.json`のほか、もとの`lesson.md`でもよい。出力名を`.zip`にすると、`.apkg`の代わりに[交換アーカイブ](exchange-archive.md#教材から作るアーカイブ)を作る。

| オプション            | 意味                                                |
| --------------------- | --------------------------------------------------- |
| `--modified-at <utc>` | 必須。教材を配布する版の変更時刻。UTCの秒単位で指定 |
| `--deck <name>`       | デッキ名。既定は`Ankiniki::<packageId>`             |
| `--public`            | 教材と全assetの公開区分・配布条件の宣言を確認       |
| `--force`             | 既存の出力ファイルを置き換える                      |
| `--json`              | 機械処理用summaryを出力                             |

例の日付はサンプル版の時刻。自分の教材では、その版に固定する実際の変更時刻を使う。1980年以降、未来でない`YYYY-MM-DDTHH:mm:ssZ`のみ受け付ける。再生成で現在時刻を自動採用しない。

既存ファイルは通常上書きしない。`--force`でも入力manifest・音声、リンク、ディレクトリは置き換えない。出力名は`.apkg`で終わる通常のデッキ名にする。`collection.apkg`や`.colpkg`は受け付けない。Ankiでは`collection.apkg`がコレクション復元として特別扱いされるため（[公式のexport説明](https://docs.ankiweb.net/manual/exporting)）。出力先のディレクトリは事前に作成する。

`--public`は宣言の検証で、権利の判定や公開アップロードは行わない。指定しなければprivate教材もローカルで生成できる。個人用教材の入力・生成物は外部のprivate repoやローカルに置く。

## Ankiへの写像

- 一つのactivityから一つのノート・カードを作る。専用モデル`Ankiniki Content v1`は`ContentId`、`Front`、`Back`の3フィールドと`Practice`テンプレートを持つ。
- 問いは表、答え・解説・教材名・packageId・revision・宣言された配布条件・任意の出典URLは裏に置く。v1およびv2の`plain`本文は`<pre class="content-text">`でリテラル出力し、v2の`markdown`本文は限定サブセット（段落・強調・箇条書き・`http(s)`リンク・インラインコード・コードブロック）を安全なHTMLへ変換する。どちらの経路でもテキスト・コード・属性値はHTML特殊文字・フィールド区切り・Ankiの`[sound:...]`等の角括弧ディレクティブをエスケープする。
- v1とv2は同じ専用モデル`Ankiniki Content v1`および同一のGUID規則を使うため、既存のv1教材を同じIDのままv2 Markdownへ改訂した場合もAnki上で同じノートとして更新できる。
- `speak`には、言語ごとの専用モデル（`Ankiniki Speak v1 (en_US)`など）を使う。フィールドは`ContentId`、`Prompt`、`Answer`、`Explanation`、`Seconds`、`Source`。裏面の`{{tts en_US:Answer}}`で、Ankiが動く端末の音声が答えだけを読み上げる。音声ファイルは入らない。教材を毎日足してもほかのノートが変わらないように、revisionはノートに書かない。配布条件の宣言か出典URLがあれば`Source`に入る。
- `audio-response`は表に問題音声、裏に任意の模範音声を付ける。応答時間は表に目安として表示する。自動待機や時間制御、録音、採点は実装していない。
- 音声名は内容のSHA-256と形式から決める。同一内容・形式はまとめ、参照される音声だけを同梱する。未参照assetも入力検証の対象。改訂後の古い音声を利用者のAnkiから自動削除しない。

教材identityの`packageId/itemId/activityId`から安定したGUIDを作る。本文・revision・並び順・デッキ名・生成時刻をGUIDに混ぜない。モデル・フィールド・テンプレートにも固定identityを持たせる。同じ教材・変更時刻・実行環境での再生成は同じバイト列になる。

生成物のnote/card IDは配布用であり、利用者のコレクションのIDではない。個人profile、復習履歴、学習予定、デッキ設定presetを入力から取り込まない。生成するカードは未学習状態。

## 教材更新と学習者の編集

同じ教材を改訂する場合は、既存のpackage/item/activity IDを保ち、`revision`と`--modified-at`を進める。同じ版の再生成では同じ時刻を使う。`revision`だけを増やしてもAnkiの更新時刻は進まない。

Ankiの標準importでは、ノート更新に変更時刻・モデル構成・import設定が関係する。新しい学習者の編集は保持されるが、それより新しい配布版は編集を置き換え得る。フィールド単位の衝突解決は行わない。古い版への巻き戻しや、利用者がモデル構成・identityを変更した場合の更新は保証しない。[Ankiのpackage更新仕様](https://docs.ankiweb.net/manual/importing/packaged-decks)を参照。

Anki 26.9.3の標準import処理で、重複のない再import、本文・音声の更新、編集時刻による競合、学習予定と復習履歴の維持を確認した。[検証条件と再確認手順](../developer/content-apkg-verification.md)を参照。AnkiMobile・AnkiDroidやGUIでの実再生は今回の検証範囲に含まない。

## 改訂の確認 (`content diff`)

`ankiniki content diff <old> <new>`は、配布済みmanifestと改訂後manifestを`itemId`・`itemId/activityId`・`assetId`で比較し、追加・削除・変更とその項目名を出す。本文やローカルの絶対パスは出力しない。オフラインで動き、AnkiやGit操作は行わない。入力は`content.json`のみで、Markdownソースは先に`content build`する。

```sh
git show v1:lessons/content.json > old.json
mise exec -- node apps/cli/dist/index.js content diff old.json lessons/content.json --public --json
```

両方ともスキーマ検証するが、音声は宣言された`byteLength`・`sha256`等で比較し実ファイルは読まない。Git履歴から取り出した旧manifestに音声がなくてもよい。新manifestの音声は`content validate`で確認する。

| 重大度  | code                                         | 内容                                                                             |
| ------- | -------------------------------------------- | -------------------------------------------------------------------------------- |
| error   | `package-id-changed`                         | 全GUIDが変わり、学習者には別のノート群として入る                                 |
| error   | `item-renamed` / `activity-renamed`          | 削除されたIDと同じ内容のIDが追加された。GUIDが変わり、旧ノートは更新されなくなる |
| error   | `revision-not-incremented`                   | 内容が変わったのに`revision`が同じ                                               |
| error   | `revision-decreased`                         | `revision`が下がった                                                             |
| error   | `not-public`                                 | `--public`指定時、新manifestの教材・assetが公開宣言を満たさない                  |
| warning | `item-removed` / `activity-removed`          | 学習者のコレクションに残ったノートは更新されなくなる                             |
| warning | `visibility-narrowed` / `visibility-widened` | 教材・assetの公開区分が変わった。public化は公開の承認を確認する                  |
| warning | `license-changed`                            | 教材・assetの配布条件の宣言が追加・変更・削除された                              |

`revision`・`formatVersion`・assetの`path`だけの変更は内容の変更とみなさない。v1の文字列とv2の`plain`は同じ本文として比較する。rename判定は本文と練習定義が完全に一致する場合だけで、同時に本文も変えた場合は削除と追加として報告する。

終了コードは、`--fail-on`（既定`error`、`warning`、`never`）の重大度以上のfindingがあれば2、なければ0。入力の読み込み・検証に失敗した場合は1で、`--json`ならエラーのJSONをstderrへ出す。レポートのJSONは終了コード0・2のどちらでもstdoutへ出す。`--modified-at`は比較しないため、配布時に時刻も進めること。

## 他の入口との違い

このコマンドは教材を配るためのもの。既存`bundle`のFront/Back作成や、Ankiから取得した任意フィールドの[JSON交換](../design/anki-exchange.md)とは別の入口を使う。任意のAnkiモデル・コレクション全体の復元、AnkiWeb sync、独自SRSは追加していない。
