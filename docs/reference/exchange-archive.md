# 交換アーカイブ（ankiniki-exchange v1）

更新日：2026-12-23。形式の定義、書き出し・読み込み時の検証（`@ankiniki/shared`の`buildExchangeArchiveFiles` / `readExchangeArchiveFiles`）、fixture、AnkiConnectからの書き出し（`ankiniki export <deck> --format archive`）、import計画の表示（`ankiniki note import <file>.zip --preview`）、計画の適用（`ankiniki note import <file>.zip`）を実装済み。実際のAnkiでの確認はまだ（[手順](../developer/manual-anki-check.md)）。

ノート内容JSONより広く、モデル定義・カードごとのデッキ所属・参照メディアを1つのzipにまとめる。[交換の契約](../design/anki-exchange.md)の「版付き交換アーカイブ」の段階にあたる。コレクションのbackupではない。

## 含むもの・含まないもの

| 含む                                                              | 含まない                              |
| ----------------------------------------------------------------- | ------------------------------------- |
| ノートのフィールド値（生のHTML文字列）、タグ、元のノートID        | 復習の予定・記憶状態・履歴            |
| モデルの種類（standard / cloze）、フィールド順、テンプレート、CSS | ノートのGUID（AnkiConnectで取れない） |
| カードID、テンプレート番号、カードごとのデッキ                    | デッキの設定（オプショングループ）    |
| フィールド・テンプレート・CSSから参照されるメディアの実体         | 参照されていないメディア              |

これらの保証は`manifest.json`の`guarantees`に固定値で書く。v1では`scheduling`、`noteGuids`、`consistentSnapshot`は常に`false`。AnkiConnectには書き出し中の状態を固定する手段がないため、複数APIの結果が同じ時点を表すとは主張しない。

## 構成

```text
manifest.json
models.json
notes.json
cards.json
media.json
media/<sha256>
```

- `manifest.json`：`format: "ankiniki-exchange"`、`formatVersion: 1`、`createdAt`（UTC）、`generator`、`source`（どこから来たか。下の表）、`guarantees`、件数、manifest以外の全ファイルのパス・SHA-256・バイト数。
- `models.json`：`name`、`kind`、`fields`（順序つき）、`templates`（`name`、`front`、`back`）、`css`。
- `notes.json`：`noteId`、`modelName`、`tags`、`fields`（フィールド名 → 保存値）。
- `cards.json`：`cardId`、`noteId`、`ord`（standardはテンプレート番号、clozeはcloze番号−1）、`deckName`。
- `media.json`：`name`（Ankiのメディアフォルダでの名前）、`sha256`、`byteLength`、`path`（`media/<sha256>`）。

JSONはUTF-8、2スペースのインデント、末尾改行。モデルは名前順、ノート・カードはID順、メディアは名前順に並べ、同じ入力から同じバイト列を作る。メディアの実体は内容ハッシュで置き、元のファイル名をzip内のパスに使わない。

### `source`

| `kind`        | 内容                                                                        |
| ------------- | --------------------------------------------------------------------------- |
| `ankiconnect` | Ankiから書き出した。AnkiConnectの版、対象デッキ、追加の検索条件を持つ       |
| `lesson`      | [教材](content-package.md)から作った。`packageId`、`revision`、デッキを持つ |

`lesson`は2026-12-26に足した。それより古い版は、知らない出どころとして拒否する。

## 書き出し

```sh
ankiniki export "Programming" programming.zip --format archive
ankiniki export "Programming" --format archive --query "tag:rust"
```

最初にAnkiConnectの版と、`apiReflect`で必要な機能（`findCards`、`cardsInfo`、`notesInfo`、`findModelsByName`、`retrieveMediaFile`）を確認する。足りなければ、どれが足りないかを示して何も読まずに止まる。書き出しはAnkiを読むだけで、ノート・モデル・メディアを変更しない。zipのエントリは固定の時刻で書き、フォルダのエントリを作らない。

## import計画

```sh
ankiniki note import programming.zip --preview
```

アーカイブを検証したうえで、接続先のAnkiを読むだけで計画を作る（`planExchangeArchiveImport`）。必要な機能（`deckNames`、`deckNamesAndIds`、`modelNames`、`findModelsByName`、`retrieveMediaFile`、`canAddNotes`）が足りなければ止まる。

- モデル：同名がなければ作成、あれば種類・フィールド順・テンプレート（名前と表裏）・CSSがすべて同じときだけ一致とする。違いがあれば食い違いとして列挙し、そのモデルのノートは止める。名前だけで互換と見なさない。
- メディア：同名がなければ保存、あればSHA-256で比べて同一なら省略、違えば食い違い。上書きしない。
- デッキ：カードの所属デッキのうち、ないものを作成。
- ノート：常に新しいノートとして作る（元のIDでupdateしない）。最初のカード（`ord`が最小）のデッキに追加し、ほかのカードは所属デッキへ移す計画にする。既存モデルと一致したノートは`canAddNotes`で確認し、重複や空の先頭フィールドで拒否されるものを止める。まだないデッキを渡すと必ず拒否されるので、そのときは既定のデッキ（ID 1。名前は変えられる）で確認する。重複はコレクション全体で調べられるため、答えは変わらない。作成予定のモデルのノートは確認できない。

食い違いか止まるノートがあれば`canApply: false`、CLIは終了コード1。zipは1 GiBを超えると展開前に拒否し、フォルダのエントリは無視する。

## 適用

```sh
ankiniki note import programming.zip
```

CLIは計画を作って表示し、`canApply`のときだけ適用する（`applyExchangeArchiveImport`）。`canApply: false`の計画は受け付けない。書き込む前に`apiReflect`で必要な機能（`createModel`、`createDeck`、`storeMediaFile`、`addNote`、`notesInfo`、`cardsInfo`、`changeDeck`）を確認する。

1. 作成予定のモデルを、フィールド順・テンプレート（名前と表裏）・CSS・clozeかどうかのとおりに作る。
2. 作成予定のデッキを作る。
3. 保存予定のメディアを`deleteExisting: false`で保存する。Ankiが別の名前で保存した（計画後に同名のファイルができた）ときは失敗とする。
4. ノートごとに、最初のカードのデッキへ生のフィールドとタグで追加し、Ankiが作ったカードを`ord`で対応づけて、ほかのカードを所属デッキへ移す。Ankiが作ったカードの`ord`がアーカイブと違うときは警告として報告する（テンプレートの条件や、clozeの番号から作られるカード）。

最初に失敗した書き込みで止まり、そこまでに作ったモデル・デッキ・メディア・ノート・移したカードを返す。取り消しはしない。計画から適用までの間にAnkiが変わったときは、Anki自身の拒否（同名モデル、重複ノート）と保存名の確認でだけ気づく。

## 既存ノートの更新

`planExchangeArchiveUpdate` / `applyExchangeArchiveUpdate` は、アーカイブのノートに当たるものがAnkiにあれば更新し、なければ取り込みと同じ規則で作る。CLIでは`note import <file>.zip --update`。デスクトップでは **Import** の画面で選ぶ。どちらも変更の前後を表示し、確認してから書き込む。モデルとメディアは更新しない。食い違いがあれば取り込みと同じく止まる。

### 同じノートとみなす条件

AnkiConnectはノートのGUIDを返さないので、次の順で決める。どちらも、モデルが名前だけでなく定義まで一致していることが前提。

1. ノートIDが同じ。書き出した元のコレクションに戻すときに当たる。
2. IDでは見つからず、先頭フィールドの値が同じ。別のコレクションへ取り込んだノートに当たる。HTMLを含む値をそのまま比べる（Unicodeの合成の違いだけは無視する）。

候補が2つ以上あるとき、1つのノートにアーカイブの複数のノートが当たるとき、IDで決まるノートと先頭フィールドで決まるノートが違うときは、選ばずに止める（`ambiguous`）。IDが違い、先頭フィールドも変えたノートは、別のノートとして新しく作る。

### 変えるもの、変えないもの

- 値の違うフィールドだけを、アーカイブの値に置き換える。
- アーカイブにあってノートにないタグを足す（大文字と小文字は区別しない）。タグは消さない。
- カードの所属デッキ、予定、復習履歴、アーカイブにないノートは変えない。clozeの番号などを変えてカードの`ord`がアーカイブと食い違えば、警告する。

### 新しい編集を守る

ノートの最終編集（`notesInfo`の`mod`）がアーカイブの作成日時より後なら、フィールドを置き換えずに止める（`newer-in-anki`）。AnkiConnectが`mod`を返さないときや、作成日時が実在しない日付（13月など）のときも止める（`age-unknown`）。`overwriteNewer`を指定したときだけ上書きする。タグを足すだけなら止めない。

この確認でわかるのは、アーカイブを作った後の編集だけである。書き出す前に両方のコレクションで別々に編集していると、Anki側の編集はアーカイブの値で置き換わる。計画には置き換える前と後の値をすべて含めるので、適用する前に確かめる。

更新は[取り消せる](#更新の取り消し)。加えて、CLIの `--backup <フォルダ>` とデスクトップの **Import** では、書き換えるノートのデッキを先に[バックアップ](deck-backup.md)できる。

### 適用

新しく作るものを先に書き、そのあとノートを1つずつ更新する。更新の直前に読み直し、置き換えるフィールドが計画のときと違えば書かずに止まる。書いた後にも読み直し、値が入っていなければ失敗とする。AnkiConnectは、ノートをAnkiのブラウザで開いていると、更新せずに成功を返すことがあるため。最初の失敗で止まり、書いたものは戻さない。

### 更新の取り消し

`createUpdateRecord`は、置き換えるフィールドの前後の値と、足すタグを記録する。書き込みを始める前に `~/.ankiniki/updates/<日時>.json`（`ANKINIKI_UPDATES_PATH`で変更可）へ保存し、保存できなければ更新しない。ノートの文章が平文で残り、自動では消えない。

`planUpdateUndo` / `applyUpdateUndo` は、記録と今のAnkiをノートごとに比べる。更新がどこまで進んだかの記録は要らない。

| 記録したフィールドの今の値 | 扱い                                                   |
| -------------------------- | ------------------------------------------------------ |
| 更新後の値と同じ           | 更新前の値に戻す                                       |
| 更新前の値と同じ           | 何もしない（書き込まれなかったか、すでに戻した）       |
| どちらとも違う             | 更新後に編集されたとみなし、そのノートには何も書かない |

足したタグは、今も付いていれば外す。外したタグ（[JSONからの更新](../ja/user-guides/cli/README.md#jsonから既存ノートを更新)だけが外す）は、今なければ付け直す。タグを外した更新の記録は`version: 2`で、`tagsRemoved`を持つ。`version: 1`しか知らないアプリが読むと、タグを戻さないまま取り消し済みにしてしまうため。ほかのフィールドとタグへの、その後の編集は残る。フィールドとタグは`updateNote`で一度に書く。`removeTags`は、版によって子のタグ（`a::b`）まで外すため使わない。新しく作ったノート・モデル・デッキ・メディアは消さない。clozeの番号を戻しても、更新で増えたカードはAnkiに残る（Ankiの「空のカード」で消せる）。

記録のfixtureは[`update-records`](../examples/exchange/update-records/undo.json)。CLIの`note undo`と、デスクトップの **Import** にある **Past updates of existing notes** から使う。どちらも同じフォルダを読み書きするので、CLIでの更新をデスクトップで取り消すことも、その逆もできる。Rustでは`update_undo`と`anki_connect::{plan_undo_with, apply_undo}`。

## 単位とメディア

単位はノート。指定デッキのカードから対象ノートを決め、そのノートのカードは別デッキにあっても実際の所属デッキと一緒に含める。

参照メディアとして次を集める。URLスキーム（`https:`、`data:`など）付きの参照は対象外。HTMLエンティティとURLエンコードは解いて名前にする。

- フィールド：`[sound:名前]`と、`img`・`audio`・`video`・`source`・`track`・`embed`・`object`の`src`/`data`属性。
- ノートが使うモデルのテンプレートとCSS：上記に加え、CSSの`url()`と、引用符などで区切られた`_`始まりのファイル名（Ankiがテンプレート用として残すファイル）。

メディア名は1つのパス区切りを含まない名前に限る（`/`、`\`、NUL、`.`、`..`、前後の空白は不可）。

## 検証

書き出し時も読み込み時も、問題をすべて列挙して失敗する。一部だけのアーカイブを作らない。

- 形式名と版を最初に確認し、他の形式や未対応の版は内容を推測せずに拒否する。
- どのJSONでも、未定義のキーは拒否する。
- manifestに載ったファイルの欠落、バイト数・SHA-256の不一致、manifestに載っていないファイル、`media.json`に説明のない`media/`のファイル、件数の不一致を拒否する。
- 次の内容の不整合を拒否する。
  - モデル・ノート・カード・メディアの重複
  - 未定義のモデルを使うノート
  - モデルとフィールドの集合が一致しないノート
  - カードのないノート
  - 存在しないノートを指すカード
  - standardモデルでテンプレート数を超える`ord`
  - どのノートも使わないモデル
  - 参照されているのに含まれないメディア、含まれているのに参照されないメディア

TypeScript版ではSHA-256を呼び出し側が渡す（`@ankiniki/shared`はブラウザでも使うため、Nodeの`crypto`に依存しない）。

## デスクトップでの書き出し

デスクトップの **Export** でデッキと保存先を選ぶ。集める内容と止まる条件は「書き出し」と同じで、検索語は指定できない。全部を集めて検証し終えてからファイルを置き換えるので、失敗しても前のファイルは変わらない。中身の合計が取り込みの上限（1 GiB）を超えるときは書き出さない。

## デスクトップでの取り込み

デスクトップの **Import** で`.zip`を選ぶと、CLIの`--preview`と同じ計画を表示する。Rust側がzipを検証し、AnkiConnectの読み取り操作だけを使って計画を作る。zipのサイズと展開後の合計は、それぞれ1 GiBまで。

計画に食い違いも止まるノートもなければ、その画面から取り込める。書き込む内容、順序、失敗したときの扱いは「適用」と同じ。書き込む直前にzipとAnkiを読み直し、次のどれかが計画の表示から変わっていれば、何も書かずに新しい計画を表示する。

- アーカイブの内容（manifestを比べる。全ファイルのSHA-256を含む）
- AnkiConnectの接続先
- 計画

すでにAnkiにあるノートの扱いは、画面で選ぶ。はじめは「変えない」で、1件でもあれば取り込みを止める。「更新する」にすると「既存ノートの更新」の規則で計画を作り直し、置き換えるフィールドの前後の全文と、足すタグをすべて表示する。書き込む前に確認を求める。アーカイブより新しい編集を上書きする選択は、それで止まったノートがあるときだけ表示し、次に開くアーカイブには引き継がない。

接続できないなど、書き込みを始める前の失敗では何も書かれず、同じ計画のまま再試行できる。取り込み中は別の画面に移ってもよいが、アプリを閉じるとそこで止まり、結果は表示されない。

## Rustの実装

`crates/ankiniki-core`の`archive::build_archive_files` / `read_archive_files`は、同じ形式を組み立て・検証する。zip化とファイル入出力は含まない。デスクトップの取り込みで使っている。CLIはTypeScript版を使う。

同じ入力からは、TypeScript版とバイト単位で同じファイルを作る。そのため、次の点はJavaScriptの規則に合わせる。

- 名前の並びはUTF-16のコード単位の順。
- `fields`のキーは、`"1"`のような配列の添字にあたる名前を数値順で先に書き、残りは元の順で書く。フィールドの順序は`models.json`の`fields`が決めるので、意味は変わらない。
- 空白の扱いとURLのデコードは、`\s`・`trim()`・`decodeURIComponent`に合わせる。

エラーの文面は実装ごとに異なることがある。文字列に単独のサロゲート（対になっていないUTF-16の片割れ）を含むJSONは、Rustでは表せないため拒否する。

`import_plan::plan_import`は、TypeScript版の`planExchangeArchiveImport`と同じ計画を作る。Ankiを読むのは呼び出し側で、モデル定義、メディアのSHA-256、デッキ名、既定のデッキの名前を`TargetState`にまとめて渡す。重複の確認が必要なノートは`notes_to_check`が返すので、`canAddNotes`の結果を同じ順で渡す。調べていないメディアがある場合や、結果の数が合わない場合は、計画を作らずエラーにする。

`update_plan::plan_update`は、`planExchangeArchiveUpdate`と同じ更新の計画を作る。渡すのは、import計画と、`matching_models`が返すモデルの全ノート。

`anki-connect` featureを有効にすると、AnkiConnectのクライアントと、それを使う計画（`anki_connect::plan_import_with`、`plan_update_with`）・適用（`apply_import`、`apply_update`）、書き出す内容の読み取り（`anki_connect::collect_archive`）が加わる。featureなしではHTTPに依存しない。デスクトップはこのfeatureを使う。

## 教材から作るアーカイブ

`ankiniki content export <lesson.md> <file>.zip --deck "English::Speaking"`は、教材を交換アーカイブにする。Ankiは要らない。できたファイルは、デスクトップの **On this computer** に足してAnkiなしで学習することも、`note import --update` や **Import** の画面でAnkiに入れることもできる。

- Ankiが動いていれば、`ankiniki content push <lesson.md> --deck "English::Speaking"`で直接送れる。新しい項目を足し、文章が変わったノートは前後を見せて確認してから書き換える（`--preview`、`--yes`、`--backup <フォルダ>`）。書き換えは[取り消せる](#更新の取り消し)。教材から消した項目はAnkiに残し、名前を挙げる。Ankiでカードの見た目を変えていても、フィールドが同じならそのまま使う。
- ノートとカードのIDは、教材・項目・練習のIDだけから決める。文章を直したり項目を足したりして作り直しても、同じノートとして扱われ、進み具合が残る。
- 作成日時は、`--modified-at`がなければ作った時刻になる。新しいアーカイブだけが、前の文章を置き換える。
- 先頭フィールドの`ContentId`は教材の中でのIDなので、AnkiにはノートIDでなくこれで見つかる。
- `content push`は、新しいノートを教材の順に足す。Ankiは新しいカードを足した順に出す（デッキの設定で変えられる）。すでにあるカードの順番は変えない。
- アーカイブの中では、ノートはID順に並ぶ。`.zip`を`note import`やデスクトップで入れると、教材の順にはならない。

## fixture

[`docs/examples/exchange/basic-archive`](../examples/exchange/basic-archive/input.json)：表裏2枚のカードが別デッキに入るBasic、cloze 2つのCloze、日本語名のモデル（CSSから`_code.css`を参照）、前後空白・HTML・空値・タグなし、画像・音声参照を含む。音声は教材fixtureの自作`cue.wav`を共有する。

[`docs/examples/exchange/interop-edge-cases`](../examples/exchange/interop-edge-cases/input.json)：2つの実装がずれやすい値を集めたもの。絵文字と半角カナの並び順、数字のフィールド名、制御文字、特殊な空白、エンティティやURLエンコードを含むメディア参照、同じ中身のメディアを含む。

[`docs/examples/exchange/import-plans`](../examples/exchange/import-plans/conflicts.json)：import計画のシナリオ。上のアーカイブと、Ankiにあるもの（モデル定義、メディア、デッキ、重複として断るノート）を書く。`expected/`には、TypeScript版が`canAddNotes`に渡したノートと計画を記録してある。書き直すときは、下のコマンドのファイル名を`anki-exchange-plan.test.ts`に変える。

[`docs/examples/exchange/update-plans`](../examples/exchange/update-plans/updates.json)：更新計画のシナリオ。import計画のシナリオ1つに、Ankiにあるノート（`notesInfo`の答え）と`overwriteNewer`を加える。`expected/`はTypeScript版の計画で、`anki-exchange-update.test.ts`で書き直す。

[`docs/examples/exchange/lesson-archive`](../examples/exchange/lesson-archive/expected/manifest.json)：[声に出して言う教材の例](../examples/content/speaking/lesson.md)から作ったアーカイブ。`content-archive.test.ts`で書き直す。Rustのテストは、これを読んで学習する。

アーカイブのfixtureは、どちらも`expected/`にTypeScript版が書いた正解のファイル一式を置き、TypeScriptとRustの両方のテストが、組み立てた結果とバイト単位で比べる。形式を意図して変えたときは、`packages/shared`で次を実行して書き直し、差分を確認する。

```sh
UPDATE_EXCHANGE_EXPECTED=1 mise exec -- npx vitest run src/__tests__/anki-exchange-archive.test.ts
```
