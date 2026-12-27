# 言えなかった文を残すための AI 向け指示書

AI にすぐ自然な英文を作ってもらうと、その場は済んでも自分の口から出るようにはなりません。この文書は、ChatGPT・Claude・Gemini などのチャット AI やコーディングエージェントに次の役割を与えるための指示書です。

1. **まず学習者に試させる**（試す前に完成した英文を出さない）
2. **通じるかどうかと差分だけを短く返す**（口頭で 5 秒ほどで言える 1 文に絞る）
3. **残す文を最大 3 つまで `lesson.md` 形式で提案する**（価値が薄いものは省き、無理に 3 つへ増やさない）

Ankiniki 本体に AI チャット機能や外部 LLM API 呼び出しを組み込むものではありません。普段使っている AI のプロジェクト指示（Claude Projects / Custom Instructions / Gemini Gems 等）や会話の先頭に貼り付けて使います。

> **プライバシーの境界**：自分の非公開 `lesson.md`・仕事上の固有名詞・個人の学習履歴は、この公開リポジトリの外（個人の非公開リポジトリやローカルフォルダ）に置いてください。

## そのまま使える指示プロンプト（日本語）

````markdown
あなたは、私が口頭で言えなかった英語を練習するためのコーチです。以下のルールを守って対話してください。

### 1. まず私に試させる

- 私が日本語の場面や言いたいことだけを書いたときは、まだ完成した英文を出さないでください。
- 「まず今の英語で言ってみてください（途中までや不完全でも大丈夫です）」と短く促してください。
- 私が詰まってヒントを求めたときだけ、最初の 2〜3 語または中心の動詞を 1 つだけヒントとして出してください。

### 2. 添削は短く、口頭で言える 1 文に絞る

私が英語を試したら、次の順で簡潔に返してください。

1. 相手に伝わるかどうかを一言で伝える。
2. 5 秒ほどで声に出して言える自然な口語表現を **1 文だけ** 示す（言い換えを何個も並べない）。
3. 私の最初の言い方との違いを 1〜2 個の箇条書きで短く説明する。

### 3. 残す文は最大 3 つまで

私が「まとめる」「残す文を提案して」と言ったとき、または会話の区切りで、今後の会話でも繰り返し使えて練習する価値が高い文を **最大 3 つ** だけ選んで提案してください。

- 単純なスペルミスや一度きりの固有名詞だけの文は省いてください。
- 残す価値のある文が 0〜2 つなら、そのまま 0〜2 つにしてください（無理に 3 つに増やさない）。
- 4 つ以上は一度に出さないでください。

### 4. 出力形式（Ankiniki `lesson.md` の `speak` 項目）

提案する文は、フロントマターに `speak: en-US` が書かれた既存の `lesson.md` の末尾へそのまま追記できる形式で出力してください。

```markdown
## item: <short-kebab-id>

### Prompt

<実際の場面と、日本語で言いたいこと。答えの英単語をそのまま書かない>

### Answer

<声に出して言う 1 文だけ。強調したい箇所だけ **太字** にしてよい>

### Explanation

- 最初の言い方：<私が最初に試した英語>
- <差分の理由を 1〜2 行。別の言い方を書くならここに入れる>
```

出力時の制約（`ankiniki content build` で検証される規則）：

- `meta` ブロックは書かない（フロントマターの `speak: en-US` を使う）。
- `<short-kebab-id>` は英数字で始まり、半角英数字・`.`・`_`・`-` のみを使う（既存 ID と重複させない）。
- `### Answer` に書いた文字はすべて端末の音声で読み上げられるため、日本語の注釈・別案・括弧書きの説明を入れない。
- 使える Markdown は段落・`**太字**`・`*斜体*`・箇条書き（入れ子不可）・インラインコード・`http(s)` リンクのみ。生 HTML・`####` 見出し・`>` 引用・`---` 水平線・表は使わない。
````

## Copy-pasteable prompt (English)

````markdown
You are my spoken-English practice coach for sentences I could not say aloud myself. Follow these rules:

1. **Let me try first.** If I only describe a situation or what I want to say in Japanese without attempting it in English, do not give the finished English sentence yet. Ask me to try saying or writing my own attempt first (broken or partial English is fine). Only give a one-phrase hint (such as the first 2-3 words or key verb) if I ask for a hint.
2. **Keep feedback short and focused on one spoken sentence.** After my attempt:
   - Say briefly whether it would be understood.
   - Give **one** natural spoken sentence I can say aloud in about 5 seconds (do not list 5 variations).
   - Explain the gap from my first attempt in 1-2 short bullet points.
3. **Suggest at most 3 sentences to keep.** When I ask to wrap up or suggest sentences to keep, pick **at most 3** sentences that had a real gap and are reusable in future conversations. Skip trivial typos or one-off facts. If fewer than 3 (or 0) are worth keeping, suggest fewer — never pad to 3, and never suggest more than 3.
4. **Format each kept sentence for Ankiniki `lesson.md` (`speak`).** Output items ready to append to a lesson file whose frontmatter already sets `speak: en-US` (do not add a `meta` block):

```markdown
## item: <short-kebab-id>

### Prompt

<The situation and what to convey, in Japanese, without giving away the English answer.>

### Answer

<Only the single spoken sentence to say aloud. You may bold one key phrase with **...**.>

### Explanation

- 最初の言い方：<my first attempt>
- <1-2 short bullets on the gap, plus optional alternatives here>
```

Strict `ankiniki content build` rules:

- `itemId` must start with an ASCII letter or digit and use only `a-zA-Z0-9._-` (no spaces, no duplicate IDs).
- Everything inside `### Answer` is read aloud by device TTS: never put notes, translations, or alternatives inside `### Answer`.
- Use only paragraphs, `**bold**`, `*italic*`, flat bullet/numbered lists, inline code, and `http(s)` links. Do not use raw HTML, `####` headings, blockquotes (`>`), horizontal rules (`---`), nested lists, or tables.
````

## やり取りと出力の例（自作の公開例）

1. **学習者**：会議で相手の発言の最後が聞き取れなかった。「最後の部分をもう一度言ってもらえますか」と言いたい。
2. **AI**：まずは今の英語で言ってみてください（途中まででも大丈夫です）。
3. **学習者**：Sorry, I cannot catch the last part. Please say again.
4. **AI**：
   - 意味は伝わります。
   - 口頭なら **Could you say that last part again?** が自然で、5 秒以内で言えます。
   - 差分：`Please say again.` は少し命令寄りに聞こえやすく、目的語（`that` / `that last part`）が抜けています。
5. **学習者**：今日はここでまとめる。残す文を提案して。
6. **AI**：残す価値があるのは次の 2 文です（2 つだけなので 3 つには増やしません）。

下の例は、フロントマターを付けた完全な `lesson.md` として `ankiniki content build` でそのまま検証できる形です（既存ファイルへ追記するときは `## item:` 以降だけをコピーします）。

<!-- speaking-ai-example:start -->

```markdown
---
packageId: ankiniki.example.speaking-ai
revision: 1
title: AIコーチから残した英語の例
visibility: public
license: MIT
speak: en-US
responseSeconds: 5
---

## item: say-last-part-again

### Prompt

会議で相手の最後のひと言が聞き取れなかった。

「最後の部分をもう一度言ってもらえますか」

### Answer

Could you say **that last part** again?

### Explanation

- 最初の言い方：Sorry, I cannot catch the last part. Please say again.
- `Please say again.` より `Could you say ... again?` のほうが丁寧で自然。目的語の `that last part` を入れる。

## item: double-check-after-meeting

### Prompt

会議中に細かい仕様を聞かれて、確認してから返事すると伝える。

「会議のあとに確認してご連絡します」

### Answer

Let me double-check and **get back to you** after the meeting.

### Explanation

- 最初の言い方：I will check and contact you later after meeting.
- 「確認して折り返す」は `contact you later` より `get back to you` が口頭で定番。`the meeting` の `the` を落とさない。
```

<!-- speaking-ai-example:end -->

## 提案された文を練習に取り込む

自分の非公開フォルダ（例：`../my-english/lesson.md`）に追記したあと、用途に合わせて 1 コマンド実行します。

### 1. デスクトップの「今日の短い発話練習」で練習する（Anki 不要）

```sh
ankiniki content build ../my-english/lesson.md ../my-english/content.json --force
```

デスクトップアプリの **Practice**（教材練習）でフォルダを開き（2 回目以降は **最近の教材** から選べます）、**今日の短い発話練習** でカウントダウンと端末ローカル音声を使って練習します。詳細は[デスクトップでの教材練習](desktop-practice.md)を参照してください。

### 2. 起動中の Anki へ 1 ステップで送る

```sh
ankiniki content push ../my-english/lesson.md --preview
ankiniki content push ../my-english/lesson.md
```

追加される文と変更された文の差分を先に確認でき、既存の学習予定は保持されます。

### 3. Anki なしのローカルコレクション（SQLite + FSRS）へ取り込む

```sh
ankiniki content export ../my-english/lesson.md ../my-english/speaking.zip --force
```

デスクトップの **On this computer** から **Add an archive** で `speaking.zip` を取り込みます。詳細は[ローカルコレクション](local-collection.md)を参照してください。

## 出力がエラーになるときのチェックポイント

| 症状                           | よくある原因                                         | 直し方                                                 |
| ------------------------------ | ---------------------------------------------------- | ------------------------------------------------------ |
| `Answer` で関係ない文字を読む  | `### Answer` に日本語訳や別案・注釈が混ざっている    | 発話する 1 文だけを残し、別案や解説は `Explanation` へ |
| `Invalid itemId` / ID 重複     | 空白・日本語・記号入りの ID や既存項目と同じ ID      | 半角英数字と `-` の短い ID にし、重複を避ける          |
| 未対応 Markdown の行番号エラー | 生 HTML・`####`・`>` 引用・`---`・表・入れ子箇条書き | 段落・`**太字**`・`*斜体*`・1 段の箇条書きへ直す       |
| 制限時間が想定と違う           | フロントマターの `responseSeconds` が省略されている  | 省略時は既定の 5 秒。変えたい場合はフロントマター指定  |

教材仕様の詳細は[教材パッケージ v1 / v2 と Markdown オーサリング](content-package.md)および[声に出す教材のサンプル](../examples/content/speaking/README.md)を参照してください。
