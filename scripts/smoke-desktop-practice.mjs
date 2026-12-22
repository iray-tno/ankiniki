// Practice and import preview: exercise the production renderer with the native picker and disk IPC stubbed.
// Rust tests separately verify actual filesystem access and persistence.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const read = path => readFile(new URL(`../${path}`, import.meta.url));
const fixture = 'docs/examples/content/markdown-practice';
const content = JSON.parse(await read(`${fixture}/content.json`));
const audio = [(await read(`${fixture}/audio/cue.wav`)).toString('base64')];
const plans = {};
for (const name of ['empty-collection', 'conflicts']) {
  const file = `docs/examples/exchange/import-plans/expected/${name}.json`;
  plans[name] = JSON.parse(await read(file)).plan;
}
const { app } = JSON.parse(
  await read('apps/desktop/src-tauri/tauri.conf.json')
);
const browser = await chromium.launch({ channel: 'chromium' });
try {
  const page = await browser.newPage({
    viewport: { width: 1000, height: 760 },
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const asset = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (
      url.origin !== 'http://desktop.test' ||
      !/^(index\.html|assets\/[\w-]+\.(js|css))$/.test(asset)
    ) {
      errors.push('Unexpected request');
      return route.abort();
    }
    return route.fulfill({
      body: await read(`apps/desktop/dist/renderer/${asset}`),
      contentType: asset.endsWith('js')
        ? 'text/javascript'
        : asset.endsWith('css')
          ? 'text/css'
          : 'text/html; charset=utf-8',
      headers: { 'Content-Security-Policy': app.security.csp },
    });
  });
  let saved = null;
  let fail = false;
  let invalid = false;
  let recent = [];
  let missing = false;
  let archive = 'empty-collection';
  await page.exposeFunction('mockInvoke', (command, args) => {
    switch (command) {
      case 'plugin:event|listen':
        return 1;
      case 'get_settings':
        return { theme: 'light' };
      case 'list_decks':
        throw new Error('Anki offline');
      case 'open_lesson':
        recent = [{ id: 'lesson-1', title: content.title, folder: 'sample' }];
        return { content, audio };
      case 'list_recent_lessons':
        return recent;
      case 'open_recent_lesson':
        assert.equal(args.id, 'lesson-1');
        if (missing) {
          throw 'folder';
        }
        return { content, audio };
      case 'preview_archive_import':
        if (!archive) {
          throw 'Invalid exchange archive\n- notes.json: changed';
        }
        return {
          fileName: 'deck.zip',
          createdAt: '2026-12-21T09:00:00Z',
          generator: 'ankiniki-fixture 1',
          sourceDecks: ['Programming'],
          plan: plans[archive],
        };
      case 'forget_recent_lesson':
        recent = recent.filter(lesson => lesson.id !== args.id);
        return null;
      case 'load_progress':
        return invalid ? { token: 'invalid', progress: {} } : saved;
      case 'save_progress':
        if (fail) {
          throw new Error('Storage unavailable');
        }
        assert.equal(args.token, saved?.token ?? null);
        saved = {
          token: String(Number(saved?.token ?? 0) + 1),
          progress: args.progress,
        };
        return saved.token;
      default:
        errors.push(command);
        throw new Error('Unexpected command');
    }
  });
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      invoke: window.mockInvoke,
      transformCallback: () => 1,
    };
  });
  const click = name =>
    page.getByRole('button', { name, exact: typeof name === 'string' }).click();
  const visible = text => page.getByText(text, { exact: true }).waitFor();
  const open = async () => {
    await page.goto('http://desktop.test');
    await click(saved ? /🎧 Practice/ : 'Practice offline');
    await click('教材フォルダを選択');
  };
  await open();
  await click('全問を練習');
  const card = page.getByRole('group', { name: content.title, exact: true });
  assert.equal(
    await card.evaluate(el => getComputedStyle(el).backgroundColor),
    'rgb(255, 254, 250)'
  );
  await click('答えを見る');
  await click('あいまい');
  await visible('この端末に保存しました');
  assert.equal(saved.progress.runs[0].attempts.length, 1);
  assert.ok(!JSON.stringify(saved).includes(content.title));
  await open();
  await click(/続きから/);
  await visible('問題 2 / 3');
  await click('答えを見る');
  await click('思い出せた');
  await click('問題音声を再生');
  await visible('声に出して応答してください');
  await visible('Good morning.');
  await click('思い出せた');
  await visible('振り返った問題：3問（自己評価の内訳）');
  await click('教材に戻る');
  assert.equal(saved.progress.runs.length, 1);
  assert.equal(saved.progress.runs[0].attempts.length, 3);
  await click(/見直し（1 問）/);
  await visible('問題 1 / 1');
  await click('答えを見る');
  fail = true;
  await click('思い出せた');
  await visible('保存に失敗しました。最新の自己評価は未保存です。');
  assert.equal(saved.progress.runs.length, 1);
  invalid = true;
  await open();
  await page.getByRole('alert').waitFor();
  await click('音声だけ練習');
  await visible('問題 1 / 1');
  invalid = false;
  await page.goto('http://desktop.test');
  await click(/🎧 Practice/);
  await click(/sample$/);
  await click('教材を選び直す');
  missing = true;
  await click(/sample$/);
  await page.getByText(/教材フォルダが見つかりません/).waitFor();
  await click(`${content.title} を一覧から外す`);
  await page.getByText('最近の教材').waitFor({ state: 'detached' });

  await click(/📦 Import/);
  await click('Open archive');
  await visible('No conflicts. This archive can be imported.');
  await visible('3 new, 0 blocked, 1 card to move to another deck');
  await visible('Programming::Rust');
  archive = 'conflicts';
  await click('Open archive');
  await visible(
    'This archive cannot be imported until the conflicts are resolved.'
  );
  await visible('Media "diagram.svg": a different file with this name exists');
  archive = null;
  await click('Open archive');
  await page
    .getByRole('alert')
    .getByText(/notes\.json: changed/)
    .waitFor();
  assert.equal(await page.getByText('deck.zip').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'Desktop practice, audio, resume, review, recent lessons, unavailable history and archive import preview passed.'
  );
} finally {
  await browser.close();
}
