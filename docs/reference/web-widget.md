# 公開 Web バンドルと記事埋め込みウィジェット

承認済みの公開教材（[v1 / v2 `content.json`](content-package.md)）から、同じ `revision` の静的 Web データ（`lesson.json`）・Anki `.apkg`・検証済み公開音声アセットを一括生成し、アカウントやサーバー不要で記事内へ埋め込める仕組みです。

## 公開 Web バンドルの生成 (`content export-web`)

```sh
mise exec -- npm run build:packages
mise exec -- node apps/cli/dist/index.js content export-web \
  docs/examples/content/markdown-practice/content.json \
  temp/web-bundle \
  --modified-at 2026-10-15T12:00:00Z \
  --json
```

| オプション               | 意味                                                                           |
| ------------------------ | ------------------------------------------------------------------------------ |
| `--modified-at <utc>`    | 必須。`YYYY-MM-DDTHH:mm:ssZ`（1980 年以降・未来不可）                          |
| `--deck <name>`          | 同梱 `.apkg` のデッキ名（既定は `Ankiniki::<packageId>`）                      |
| `--apkg-name <filename>` | 出力する `.apkg` ファイル名（既定 `<packageId>.apkg`、`collection.apkg` 不可） |
| `--force`                | 出力先ディレクトリ内の既存生成物を上書き                                       |
| `--json`                 | 機械処理用 summary を stdout へ出力（失敗時は stderr、終了コード 1）           |

### 公開ゲートと出力ファイル

`content export-web` は公開専用コマンドです。パッケージまたは参照アセットに `visibility: "public"` と `license` の宣言がない場合は、ファイルを 1 バイトも書き出さずに失敗します。個人の復習履歴やローカル絶対パスも出力に含まれません。

出力ディレクトリには以下が生成されます：

- `lesson.json`: [WebContentBundleSchema](../../packages/shared/src/content-web-bundle.ts)（`format: "ankiniki-web-bundle"`, `formatVersion: 1`）。トップレベルの `packageId`・`revision`・`title`・`license`・`modifiedAt` が埋め込み `content` および同梱 `.apkg`（`path`・`byteLength`・`sha256`）と一致することを検証済み。
- `<apkg-name>`: [`content export`](content-apkg.md) と同じ決定論的パイプラインで生成した、同一 `revision` の Anki デッキパッケージ。
- `<asset.path>`: SHA-256 とバイト長を検証済みの公開音声アセット。

## 共有セッション層とウィジェット

- **状態管理（`@ankiniki/learning`）**: UI やブラウザに依存しない純粋なセッション状態機械（[session.ts](../../packages/learning/src/session.ts)）と、教材とは別にローカル履歴を保存するアダプタ（[storage.ts](../../packages/learning/src/storage.ts)）を提供します。
  - 自己評価は「思い出せた / あいまい / もう一度」の 3 段階とし、客観的な正答率や SRS スケジュールとしては表示しません。
  - ブラウザ保存は `ankiniki:practice:v1:<profileId>:<packageId>` キーで origin 単位の `localStorage` を使い、保存が拒否・失敗してもセッション自体は止まらず未保存である旨を明示します。
- **共有 UI（`@ankiniki/learning-ui`）**: `SessionControls`・`SessionSummary`・`PracticeSession`・`ArticlePracticeWidget` を `@hozo/core` プリミティブのみで実装しています。同じページに複数配置しても状態は独立します。

```tsx
import { WebContentBundleSchema } from '@ankiniki/shared';
import { ArticlePracticeWidget } from '@ankiniki/learning-ui';
import rawBundle from './lesson.json';

const bundle = WebContentBundleSchema.parse(rawBundle);

<ArticlePracticeWidget
  bundle={bundle}
  apkgBaseUrl='/lessons/binary-search/'
  activityKinds={['recall']}
/>;
```

MDX と静的 HTML（JavaScript 無効時にも記事本文と `.apkg` ダウンロードリンクが読める構成）のサンプルは [docs/examples/web-article/](../examples/web-article/README.md) を参照してください。

## 現在の制約

- 音声の実再生・応答待ちタイマー（`AudioPractice`）は未実装です（後続 #124）。
- 履歴の外部サイト・Anki・別端末への自動同期は行いません。
- MDX は信頼するサイトリポジトリのビルド時に処理する前提であり、Ankiniki 本体が任意のユーザー提供 MDX を実行する経路は持ちません。
