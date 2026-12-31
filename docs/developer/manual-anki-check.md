# 実際のAnkiとデスクトップでの確認

自動テストは偽のAnkiConnectと、模擬したTauriコマンドだけを使う。この手順では、使い捨てのAnkiプロファイルと実際のデスクトップアプリで次を確かめる。

- 交換アーカイブの書き出しと取り込み（CLI、デスクトップ）
- デスクトップの基本操作（デッキ、カード作成、学習、ノートの検索と編集、設定）
- Ankiなしの教材練習（音声、再起動後の再開）

コマンドはPowerShellで、リポジトリの直下から実行する。

> **注意**：普段のプロファイルでは行わない。AnkiConnectは、そのとき開いているプロファイルに書き込む。確認用プロファイルではAnkiWebにログインせず、同期もしない。

## 1. 準備

1. 依存関係とCLIをビルドする。デスクトップには[Rustなどの前提](environment.md)も必要。

   ```powershell
   mise exec -- npm run setup
   ```

2. 普段のプロファイルをバックアップする（Ankiの「ファイル」→「バックアップを作成」）。
3. Ankiの「ファイル」→「プロファイルの切り替え」で、空のプロファイル `ankiniki-a` と `ankiniki-b` を作り、`ankiniki-a` を開く。
4. AnkiConnect（`2055492159`）が入っていることを確かめる。アドオンは全プロファイル共通。
5. 接続先と、開いているプロファイルを確かめる。作ったばかりなので、デッキは既定の1つだけのはず。**ほかのデッキが出たら、ここで止める。**

   ```powershell
   mise exec -- node apps/cli/dist/index.js config --show
   ```

   ```powershell
   mise exec -- node apps/cli/dist/index.js deck list
   ```

6. テスト用アーカイブを作る。公開fixtureから `seed.zip`、`conflict.zip`、`update.zip`、`extra.zip` を `temp/manual-check/` に書き出す。Ankiには接続しない。

   ```powershell
   mise exec -- npx tsx scripts/manual-anki-check.mjs make temp/manual-check
   ```

プロファイルを切り替えるたびに、`deck list` で開いているプロファイルを確かめる。

## 2. CLIで取り込んで書き出す（`ankiniki-a`）

### 2-1. 計画の表示

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/seed.zip --preview
```

- [ ] モデル3件、メディア3件、デッキ4件、ノート3件が新規、移すカードが1枚と表示される。
- [ ] Ankiには何も増えていない。

### 2-2. 取り込み

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/seed.zip
```

- [ ] `Import complete.` と表示され、警告（⚠️）がない。

Ankiのブラウザで `"deck:Ankiniki Check*"` を検索し、カードを見る。

- [ ] カードは5枚。Basicの表裏2枚は、`Ankiniki Check::Basics` と `Ankiniki Check Review::Reversed` に分かれている。
- [ ] Clozeのカードが2枚あり、プレビューで図が出る。
- [ ] 日本語名のノートタイプのカードで、日本語とコードが崩れず、裏面で合図音が鳴る。
- [ ] 「ツール」→「メディアをチェック」で、足りないファイルがない。

### 2-3. 書き出して比べる

```powershell
mise exec -- node apps/cli/dist/index.js export "Ankiniki Check" temp/manual-check/from-a.zip --format archive
```

```powershell
mise exec -- npx tsx scripts/manual-anki-check.mjs compare temp/manual-check/seed.zip temp/manual-check/from-a.zip
```

- [ ] `Note types`、`Media`、`Notes` がすべて `OK`。

比べるのは、モデル（フィールド順、テンプレート、CSS）、メディアの中身、ノートのフィールドとタグ、各カードのデッキ。ID、作成日時、タグの順番は比べない。`NG` のときは両方の値が表示されるので、そのまま記録する。Ankiが保存時に値を整えている可能性もあり、直すかどうかは結果を見て決める。

### 2-4. 重複と食い違い

同じアーカイブをもう一度取り込む。

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/seed.zip
```

- [ ] ノート3件が `blocked` になり、`Nothing was written.` で止まる。

中身の違うモデルと図を含むアーカイブを見る。

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/conflict.zip --preview
```

- [ ] `Ankiniki Check Basic (and reversed card)` に `CSS differs`、`diagram.svg` に `a different file with this name exists` と表示される。

### 2-5. 既存ノートの更新

`update.zip` は、Basicのノートの裏面とタグだけを変えたもの。作成日時は `make` を実行した時刻なので、先に作り直す。

```powershell
mise exec -- npx tsx scripts/manual-anki-check.mjs make temp/manual-check
```

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/update.zip --update
```

- [ ] 更新1件、変更なし2件と、裏面の前後、追加するタグ `updated` が表示され、確認を求められる。
- [ ] `y` と答えると `Updated 1 note(s)` と表示され、警告がない。
- [ ] Ankiでノートの裏面とタグが変わり、カードのデッキと予定は変わっていない。

同じノートの裏面をAnkiのブラウザで書き換え、別のノートを選んでから、同じコマンドをもう一度実行する。

- [ ] `edited in Anki after the archive was created` と表示され、書き換えた文章が残っている。`AnkiConnect does not say when it was edited` と出たら、AnkiConnectの版を記録する。

書き換えたノートをAnkiのブラウザで開いたまま、上書きを試す。

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/update.zip --update --overwrite-newer --yes
```

- [ ] 更新されるか、`Anki did not store the new text` で止まる。どちらになったかを記録する。

### 2-6. 更新前のバックアップ

`make` をもう一度実行して `update.zip` を作り直し、Ankiでそのノートの裏面を「戻したい文章」に変えてから更新する。変えたばかりのノートなので `--overwrite-newer` が要る。

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/update.zip --update --overwrite-newer --yes --backup temp/manual-check/backups
```

- [ ] デッキ名と `.apkg` のパスが表示され、そのファイルがある。続いて `Updated 1 note(s)` と出る。
- [ ] Ankiでその `.apkg` を開き、ノートの更新を「常に」にして取り込むと、裏面が「戻したい文章」に戻る。

### 2-7. 更新の取り消し

2-6の更新のすぐあとに、次を実行する。2-6で `.apkg` を取り込んで裏面を戻していたら、2-6の更新だけをもう一度行う。

```powershell
mise exec -- node apps/cli/dist/index.js note undo
```

- [ ] 変わる裏面の前後と、外すタグ `updated` が表示され、確認を求められる。
- [ ] `y` と答えると `Changed 1 note(s) back` と表示され、Ankiで裏面が「戻したい文章」に戻り、タグ `updated` だけが外れている。カードのデッキと予定は変わっていない。
- [ ] `note undo --list` で、その更新に `undone` が付いている。

もう一度2-6の更新を行い、Ankiのブラウザで裏面を書き換え、別のノートを選んでから `note undo` を実行する。

- [ ] `edited in Anki after the update (Back)` と表示され、書き換えた文章が残っている。

### 2-7b. JSONからの更新

```powershell
mise exec -- node apps/cli/dist/index.js export <デッキ名> temp/manual-check/notes.json --format json
```

`notes.json` で、1件の裏面を変え、タグを1つ消して1つ足す。その項目を複製し、`noteId` の行を消して、先頭フィールドと `deckName`（まだないデッキ名）を変える。

```powershell
mise exec -- node apps/cli/dist/index.js note import temp/manual-check/notes.json --update
```

- [ ] 更新1件、追加1件と、裏面の前後、外すタグと足すタグ、`(new deck)` が表示され、確認を求められる。
- [ ] `y` と答えると `Updated 1 note(s), added 1 note(s)` と表示される。Ankiで裏面とタグが変わり、カードのデッキと予定は変わっていない。
- [ ] `note undo` で裏面とタグが元に戻る。足したノートは残る。

### 2-7c. 使っていないメディア

Ankiのメディアフォルダに、`ankiniki-old.mp3` という名前で適当な音声ファイルを置く。

```powershell
mise exec -- node apps/cli/dist/index.js media check
mise exec -- node apps/cli/dist/index.js media clean
```

- [ ] `check` に `ankiniki-old.mp3` とサイズが表示される。ノートが使っている音声は出ない。
- [ ] `clean` で `y` と答えると、そのファイルだけがメディアフォルダから消える。
- [ ] Ankiのメディアのチェックから、消したファイルを戻せる。

### 2-8. バックアップを戻す

2-6で書いた `.apkg` を使う。先に、更新したノートのカードを1回復習し、`ankiniki export <デッキ名> temp/manual-check/restore.apkg --include-sched` で書き出してから、Ankiのブラウザでそのノートを削除する。

```powershell
mise exec -- node apps/cli/dist/index.js restore temp/manual-check/restore.apkg
```

- [ ] Ankiにないノートが1件と表示され、確認を求められる。
- [ ] `y` と答えると `1 note(s) came back` と表示され、Ankiのカード情報に復習の履歴と期日が戻っている。
- [ ] もう一度実行すると `Nothing to restore` と出る。
- [ ] `--open-in-anki` を付けると、Ankiの取り込み画面が開く。

## 3. デスクトップで取り込む（`ankiniki-b`）

Ankiを `ankiniki-b` に切り替え、`deck list` で既定のデッキだけであることを確かめてから起動する。初回はRustのビルドに時間がかかる。

```powershell
mise exec -- npm run dev -w apps/desktop
```

### 3-1. Ankiを閉じた状態から再試行

1. **Settings** の **Test Connection** で接続を確かめる。
2. **Import** の **Open archive** で `temp/manual-check/from-a.zip` を選ぶ。
   - [ ] ノート3件、モデル3件、メディア3件、デッキ4件が新規と表示される。
3. Ankiを終了し、**Import 3 notes into Anki** を押す。
   - [ ] 接続エラーが出て、計画とボタンは残る。
4. Ankiを `ankiniki-b` で起動し直す。**プロファイルを確かめてから**、もう一度 **Import 3 notes into Anki** を押す。
   - [ ] `Import finished: 3 notes added.` と表示され、`Warnings` がない。
   - [ ] **Decks** に取り込んだデッキが出る。

書き出して、`ankiniki-a` のものと比べる。

```powershell
mise exec -- node apps/cli/dist/index.js export "Ankiniki Check" temp/manual-check/from-b.zip --format archive
```

```powershell
mise exec -- npx tsx scripts/manual-anki-check.mjs compare temp/manual-check/from-a.zip temp/manual-check/from-b.zip
```

- [ ] すべて `OK`。

デスクトップの **Export** でも書き出す。デッキに `Ankiniki Check` を選び、`temp/manual-check/desktop-b.zip` に保存する。

- [ ] 3ノート、5カード、3ノートタイプ、3メディアと表示される。

```powershell
mise exec -- npx tsx scripts/manual-anki-check.mjs compare temp/manual-check/from-b.zip temp/manual-check/desktop-b.zip
```

- [ ] すべて `OK`。

### 3-2. 食い違いと、表示後の変更

1. **Open archive** で `conflict.zip` を選ぶ。
   - [ ] 食い違いが一覧に出て、取り込みのボタンは出ない。
2. **Open archive** で `extra.zip` を選ぶ。まだ取り込まない。
   - [ ] ノート3件だけが新規で、モデルとメディアは同じと表示される。
3. 計画を表示したまま、CLIで同じファイルを取り込む。

   ```powershell
   mise exec -- node apps/cli/dist/index.js note import temp/manual-check/extra.zip
   ```

4. デスクトップに戻り、**Import 3 notes into Anki** を押す。
   - [ ] 「表示後に変わったので書き込まなかった」という意味の英語の案内が出て、ノート3件が `blocked` の新しい計画に変わる。
   - [ ] Ankiのノートは増えていない（ブラウザで `"deck:Ankiniki Check*"` を検索して10枚）。

### 3-3. 既存ノートの更新

2-5と同じく、先に `make` で `update.zip` を作り直す。

1. **Update them from the archive, and add the rest** を選び、**Open archive** で `update.zip` を選ぶ。
   - [ ] `1 note to update` と、裏面の前後、追加するタグ `updated` が表示される。3-2で足したノートは出ない。
2. **Do not change them; stop if the archive has any** に切り替える。
   - [ ] ノート3件が `blocked` になり、書き込むボタンが消える。**Update them…** に戻すと、元の計画に戻る。
3. **Update 1 note in Anki** を押し、確認で「いいえ」にあたるほうを選ぶ。
   - [ ] 何も変わらず、計画とボタンが残る。
4. もう一度押し、「はい」にあたるほうを選ぶ。フォルダを選ぶ画面は閉じる。
   - [ ] 何も変わらず、計画とボタンが残る。
5. もう一度押し、「はい」のあとに `temp/manual-check/backups` を選ぶ。
   - [ ] デッキ名と `.apkg` のパスが表示され、そのファイルがある。
   - [ ] `Import finished: 0 notes added, 1 updated.` と表示され、`Warnings` がない。
   - [ ] Ankiでノートの裏面とタグが変わり、カードのデッキと予定は変わっていない。
6. 同じノートの裏面をAnkiのブラウザで書き換え、別のノートを選んでから、**Open archive** で `update.zip` を開き直す。
   - [ ] `edited in Anki after the archive was created` と表示され、書き込むボタンは出ない。
7. **Also overwrite notes edited in Anki after the archive was created** を選ぶ。まだ書き込まない。
   - [ ] 書き換えた文章が **Now** に、アーカイブの文章が **New** に出る。
8. `update.zip` を開き直す。
   - [ ] 上書きの選択は外れていて、また止まる。

### 3-4. 更新の取り消し

3-3の更新のあとに続ける。3-3の6でノートの裏面を書き換えているので、先に手で `update.zip` の文章へ戻すか、もう一度更新してから始める。

1. **Import** の **Past updates of existing notes** で、いちばん上の **Undo…** を押す。
   - [ ] CLIで行った2-7の更新も一覧に出ている。
   - [ ] 変わる裏面の前後と、外すタグが表示される。
2. **Change 1 note back** を押し、「はい」にあたるほうを選ぶ。
   - [ ] `1 note changed back.` と表示され、Ankiで裏面とタグが元に戻る。一覧では `(undone)` になる。

## 4. デスクトップの基本操作（`ankiniki-b`）

1. **Decks** でデッキ `Ankiniki Check Desktop` を作る。
   - [ ] デスクトップとAnkiの両方に出る。
2. **New Card** でそのデッキを選び、表・裏・タグ2つを入れて保存する。
   - [ ] `Card saved` と表示され、Ankiのブラウザで同じ内容が見える。
   - 保存には `Basic` という名前のノートタイプを使う。Ankiの表示言語によって別の名前になっていて失敗したときは、エラーの文面を記録する。
3. **Decks** でそのデッキの **Study** を押す。
   - [ ] 作ったばかりのカードが `New` の印つきで表示される。文字の大きさや中央寄せはAnkiの復習画面と同じになる。
   - [ ] Ankiで裏表を逆にするノートタイプ、穴埋め、画像つきのノートを1件ずつこのデッキに足して **Study** を開き直すと、どれもAnkiと同じ面・同じ見た目で出る。
   - [ ] `\(\frac{a}{b}\)` と `\[\sum_{i=1}^n i\]` を入れたノートが、Ankiと同じ数式で出る。
   - [ ] 音声つきのノート（`[sound:…]`）を足して開き直すと、表示した面の音声が自動で鳴り、🔊のボタンで聞き直せる。裏面では、`{{FrontSide}}` で出る表の音声は自動では鳴らない。
   - [ ] Ankiのデッキオプションで音声の自動再生を切って **Study** を開き直すと、ボタンを押すまで鳴らない。
   - [ ] `{{tts ja_JP:Front}}`（Ankiの言語コード）をテンプレートに入れたノートタイプのカードで、その言語の声が読み上げる。🔊のボタンで止められ、聞き直せる。声が入っていない言語では、その旨が表示される。
   - [ ] サブデッキを作って別のオプションを割り当て、自動再生をそのサブデッキだけ変えて親デッキを学習すると、カードごとに入っているデッキの設定に従う。
   - [ ] **Settings** でテーマを **Dark** にすると、カードもAnkiのダークテーマと同じ配色で出る。`.nightMode` の指定があるノートタイプでは、その色になる。
   - [ ] **Decks** でこのデッキの **Back up** を押してフォルダを選ぶと、`.apkg` のパスが表示される。使い捨ての空のプロファイルに取り込むと、予定と復習履歴も戻る。
   - [ ] 書き出した `.apkg` のノートを1件Ankiで削除し、**Decks** の **Restore a backup** で選ぶと、`1 note not in Anki` と表示される。**Restore 1 note** で、ノートが予定と復習履歴ごと戻る。
4. **Show Answer**、**Again** の順に押す。ほかのカードにも答えていく。
   - [ ] **Again** のカードが、押し直しなしでもう一度出る（1分たつか、ほかのカードがなくなったとき）。`New` の印は消えている。
   - 続けて **Good** で答え、`Session complete!` が出るまで進める。
   - [ ] Ankiのカード情報に、答えた回数だけ復習が増え、カードが新規ではなくなる。
   - [ ] Ankiのデッキ一覧で、そのデッキの残りの新規の数が、答えた新規カードの枚数だけ減っている。
5. **Notes** でデッキ `Ankiniki Check Desktop` を選んで **Search** を押し、作ったノートを開く。
   - [ ] 表・裏・タグが、Ankiのブラウザと同じ内容で表示される。
6. 裏の文章とタグを変え、**Save to Anki** を押す。
   - [ ] `Saved to Anki.` と表示され、Ankiのブラウザでも裏とタグだけが変わっている。
   - [ ] カード情報の期日と復習の回数は変わっていない。
7. ノートを開いたまま、Ankiのブラウザで裏の文章を変え、ブラウザを閉じる。デスクトップで裏を別の文章にして **Save to Anki** を押す。
   - [ ] 読み込み後に変わったので書き込まなかったという英語の案内が出て、Ankiの文章はそのまま残る。
   - [ ] **Reload from Anki** で、Ankiで変えた文章に変わる。
8. Ankiのブラウザで同じノートを選び、編集欄を開いたままにする。デスクトップで裏を変えて **Save to Anki** を押す。
   - [ ] 保存できないという案内が出て、Ankiの文章はそのまま残る。または、保存されてAnkiの表示も新しい文章になる。どちらになったかを記録する。
9. **Settings** でテーマを変えて保存し、アプリを再起動する。
   - [ ] テーマが残っている。
10. メニューの **New Card**（Ctrl+N）と **Review Cards**（Ctrl+Shift+Enter）を試す。
    - [ ] それぞれの画面に移る。

メニューの **Sync with Anki** は、AnkiWebと同期するので使わない。

## 5. Ankiなしの教材練習

Ankiを終了してからデスクトップを起動する。仕様は[デスクトップでの教材練習](../reference/desktop-practice.md)を参照。

1. デッキの読み込みに失敗した画面で **Practice offline** を押す。
2. **教材フォルダを選択** で `docs/examples/content/markdown-practice` を開く。
   - [ ] フォルダ選択の画面が開き、教材が表示される。
3. **全問を練習** で1問目に答え、自己評価を選ぶ。
   - [ ] 「この端末に保存しました」と表示される。
4. アプリを終了して起動し直し、**最近の教材** から同じ教材を開いて **続きから** を押す。
   - [ ] 2問目から始まる。
5. 音声の問題で **問題音声を再生** を押し、合図音を聞く。もう一度再生し、途中で **停止** を押す。
   - [ ] 音が鳴り、停止できる。
6. **教材を選び直す** から `docs/examples/content/speaking` を開き、**今日の短い発話練習** を押す。
   - [ ] 制限時間のカウントダウンが始まり、**言えた・答えを見る**（または時間切れ）で答えが開いて端末のローカル英語音声で読み上げられる。
   - [ ] **答えを聞く**・**読み上げを停止**・**もう一度声に出す** と自己評価ができ、アプリを再起動しても直前の保存状態から続けられる。
   - [ ] 停止後にやり直すと、応答待ちのあとに答えが表示され、自己評価できる。
7. フォルダが変わっていないことを確かめる。

   ```powershell
   git status --short docs/examples/content
   ```

   - [ ] 何も表示されない。

## 6. Ankiなしの学習

Ankiを終了したまま続ける。仕様は[独自コレクション](../reference/local-collection.md)を参照。

1. **On this computer** の **Add an archive** で、2で書き出したアーカイブ（または `make` が作った `.zip`）を選ぶ。
   - [ ] 追加したノートの数と、デッキの一覧が表示される。
2. デッキの **Study** を押し、最後まで答える。
   - [ ] カードの見た目、画像、音声が、Ankiの復習画面と同じになる。
   - [ ] **Again** のカードが、もう一度出る。
3. アプリを再起動して、同じデッキを開く。
   - [ ] 答えたカードは出ず、残りの数が合っている。
4. 同じアーカイブをもう一度追加する。
   - [ ] `0 notes added` と表示され、進み具合は変わらない。
5. **Save a copy** で保存する。
   - [ ] 保存先が表示され、そのファイルがある。

## 7. 後片付け

1. Ankiで `ankiniki-a` と `ankiniki-b` を削除する。**削除は取り消せない。** 名前を確かめてから行う。
2. 普段のプロファイルを開き、いつものデッキがあることを確かめる。
3. `temp/manual-check/` は不要なら消す。`temp/` はGitの対象外。

## 結果の記録

次の表を埋めて、Issueに書く。うまくいかなかった項目は、節の番号、画面やコマンドの出力、期待との違いを添える。出力に含まれるユーザー名入りのパスは消す。普段のプロファイルの内容は書かない。

| 項目                      | 値  |
| ------------------------- | --- |
| 確認日                    |     |
| コミット                  |     |
| OS                        |     |
| Ankiの版と表示言語        |     |
| AnkiConnectの更新日       |     |
| 2. CLIの往復              |     |
| 3. デスクトップの取り込み |     |
| 4. 基本操作               |     |
| 5. 教材練習               |     |
| 6. Ankiなしの学習         |     |

実際のAnkiで通ったら、`todos.md` と[交換アーカイブの仕様](../reference/exchange-archive.md)の「未確認」の記述を直す。
