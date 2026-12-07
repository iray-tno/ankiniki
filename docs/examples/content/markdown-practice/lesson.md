---
packageId: ankiniki.example.markdown-practice
revision: 1
title: Markdown教材とコード・音声応答の例
visibility: public
license: MIT
assets:
  - assetId: practice-cue
    path: audio/cue.wav
    visibility: public
    license: MIT
---

## item: binary-search-midpoint

```meta
sourceUrl: https://example.org/ankiniki/binary-search
activities:
  - activityId: recall
    kind: recall
```

### Prompt

二分探索で中央インデックス `mid` を求めるとき、`Math.floor((left + right) / 2)` ではなく次の式を使う理由は何ですか？

```ts
export function midpoint(left: number, right: number): number {
  return left + Math.floor((right - left) / 2);
}
```

### Answer

**`left + right` のオーバーフローや精度劣化を避ける**ためです。

- 固定幅整数を使う言語（C++ / Rust / Java など）では `left + right` が上限を超え得る
- `right - left` を先に求めれば、計算途中の値も `[left, right]` の範囲に収まる

### Explanation

*境界値テスト*では `left` と `right` が両方とも大きいケースを確認すると安全です。解説の参照例：[Binary search notes](https://example.org/ankiniki/binary-search)。

## item: html-escaping-code

```meta
activities:
  - activityId: recall
    kind: recall
```

### Prompt

次の HTML と JavaScript の断片をそのまま**文字列として安全に表示**したい場合、実行やタグ解釈を防ぐために何が必要ですか？

```html
<div data-note="[sound:example.wav]">
  <script>
    console.log('literal example');
  </script>
</div>
```

### Answer

1. `<`・`>`・`&`・引用符などの特殊文字をエスケープしてテキストノードとして扱う
2. Anki 向け出力では `[sound:...]` などの角括弧ディレクティブも併せてエスケープする

### Explanation

教材の Markdown では生 HTML を許可せず、HTML やコードの例は必ずインラインコード（`<script>`）またはフェンスコードブロック内に記述します。

## item: english-greeting

```meta
bodyFormat: plain
activities:
  - activityId: spoken-response
    kind: audio-response
    promptAudioId: practice-cue
    responseSeconds: 3
```

### Prompt

合図のあとに、英語で朝の挨拶を声に出してください（**plain text** の例）。

### Answer

Good morning.

### Explanation

この音声は短い合図音です。発音の模範音声ではありません。
