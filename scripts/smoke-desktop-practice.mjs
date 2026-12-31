// Practice, study, note editing, archive import and export: exercise the production renderer with the native picker and disk IPC stubbed.
// Rust tests separately verify actual filesystem access and persistence.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const read = path => readFile(new URL(`../${path}`, import.meta.url));
const fixture = 'docs/examples/content/markdown-practice';
const content = JSON.parse(await read(`${fixture}/content.json`));
const speakingContent = JSON.parse(
  await read('docs/examples/content/speaking/content.json')
);
const audio = [(await read(`${fixture}/audio/cue.wav`)).toString('base64')];
const plans = {};
for (const name of ['empty-collection', 'conflicts']) {
  const file = `docs/examples/exchange/import-plans/expected/${name}.json`;
  const create = JSON.parse(await read(file)).plan;
  const { canApply } = create;
  plans[name] = { create, updates: [], unchanged: [], blocked: [], canApply };
}
const updatePlans = {};
for (const name of ['updates', 'blocked', 'overwrite-newer']) {
  const file = `docs/examples/exchange/update-plans/expected/${name}.json`;
  updatePlans[name] = JSON.parse(await read(file));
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
  let activeLesson = { content, audio, folder: 'sample' };
  let fail = false;
  let invalid = false;
  let recent = [];
  let missing = false;
  let archive = 'empty-collection';
  let previewId = 0;
  const importOnly = { update: false, overwriteNewer: false };
  const update = { update: true, overwriteNewer: false };
  const preview = (name, mode = importOnly) => ({
    id: ++previewId,
    fileName: 'deck.zip',
    createdAt: '2026-12-21T09:00:00Z',
    generator: 'ankiniki-fixture 1',
    sourceDecks: ['Programming'],
    mode,
    plan: mode.update ? updatePlans[name] : plans[name],
  });
  const written = {
    modelsCreated: ['Cloze'],
    decksCreated: ['Programming::Rust'],
    mediaStored: ['cue.wav'],
    notesAdded: [{ sourceNoteId: 1, noteId: 2 }],
    cardsMoved: 1,
    warnings: [],
    notesUpdated: [],
  };
  const answers = [];
  const replans = [];
  const note = (noteId, front, tags = ['kept']) => ({
    noteId,
    modelName: 'Basic',
    fields: [
      { name: 'Front', value: front },
      { name: 'Back', value: '<b>A</b>' },
    ],
    tags,
    cards: 1,
  });
  // 51 notes, so the last one is on a second page.
  const notePage = ({ query, offset }) => ({
    notes: query.startsWith('nid:')
      ? [note(51, 'From Anki')]
      : offset === 0
        ? Array.from({ length: 50 }, (_, i) =>
            note(51 - i, `<i>Note ${51 - i}</i>`)
          )
        : [note(2, 'again'), note(1, '<img src="last.png">')],
    total: query.startsWith('nid:') ? 1 : 51,
  });
  let decks = null;
  const exports = [];
  const searches = [];
  const edits = [];
  const confirms = [];
  const backups = [];
  const undos = [];
  const restores = [];
  const local = [];
  let updates = [];
  const { plan: undoPlan } = JSON.parse(
    await read('docs/examples/exchange/update-records/undo.json')
  );
  let studyCards = [];
  const recorded = [];
  let answerFails = false;
  let autoplay = true;
  let studySounds = null;
  let dueAgain = () => null;
  const mediaReads = [];
  const pixel =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await page.exposeFunction('mockInvoke', (command, args) => {
    switch (command) {
      case 'plugin:event|listen':
        return 1;
      case 'get_settings':
        return { theme: 'light', studySessionSize: 20 };
      case 'list_decks':
        if (!decks) {
          throw new Error('Anki offline');
        }
        return decks;
      case 'study_cards':
        assert.deepEqual(args, { deck: 'Programming', limit: 20 });
        return {
          cards: studyCards,
          due: 1,
          new: studyCards.length - 1,
          sounds: studySounds ?? {
            1: { question: ['q.wav'], answer: ['a.wav', null], autoplay },
          },
        };
      case 'answer_card':
        if (answerFails) {
          throw 'This card no longer exists in Anki';
        }
        recorded.push([args.cardId, args.ease]);
        return dueAgain();
      case 'card_media':
        mediaReads.push(args.name);
        return args.name.startsWith('gone')
          ? null
          : args.name.endsWith('.wav')
            ? audio[0]
            : pixel;
      case 'search_notes':
        searches.push([args.deck, args.query, args.offset, args.limit]);
        return notePage(args);
      case 'edit_note':
        return edits.shift()(args);
      case 'plugin:dialog|message':
        return confirms.shift();
      case 'export_archive':
        assert.equal(args.deck, 'Programming');
        assert.match(args.createdAt, /^\d{4}-.*Z$/);
        return exports.shift()();
      case 'open_lesson':
        recent = [
          {
            id: 'lesson-1',
            title: activeLesson.content.title,
            folder: activeLesson.folder,
          },
        ];
        return { content: activeLesson.content, audio: activeLesson.audio };
      case 'list_recent_lessons':
        return recent;
      case 'open_recent_lesson':
        assert.equal(args.id, 'lesson-1');
        if (missing) {
          throw 'folder';
        }
        return { content: activeLesson.content, audio: activeLesson.audio };
      case 'preview_archive_import':
        if (!archive) {
          throw 'Invalid exchange archive\n- notes.json: changed';
        }
        return preview(archive, args.mode);
      case 'replan_archive_import':
        assert.equal(args.id, previewId);
        return replans.shift()(args.mode);
      case 'back_up_deck':
        assert.equal(args.deck, 'Programming');
        assert.match(args.stamp, /^\d{4}-\d\d-\d\d_\d{6}$/);
        return backups.shift()();
      case 'back_up_previewed_notes':
        assert.equal(args.id, previewId);
        return backups.shift()();
      case 'local_decks':
      case 'local_import':
      case 'local_next':
      case 'local_answer':
      case 'local_media':
      case 'local_back_up': {
        const [expected, answer] = local.shift() ?? [];
        assert.equal(command, expected);
        return answer(args);
      }
      case 'preview_restore':
      case 'apply_restore':
      case 'open_restore_in_anki':
        return restores.shift()(command, args);
      case 'list_updates':
        return updates;
      case 'preview_update_undo':
        assert.equal(args.id, 'u1');
        return undoPlan;
      case 'undo_update':
        assert.deepEqual([args.id, args.plan], ['u1', undoPlan]);
        assert.match(args.now, /^\d{4}-.*Z$/);
        return undos.shift()();
      case 'apply_archive_import':
        assert.equal(args.id, previewId);
        assert.match(args.now, /^\d{4}-.*Z$/);
        updates = [
          {
            id: 'u1',
            createdAt: '2026-12-25T01:02:03.456Z',
            source: 'deck.zip',
            notes: 5,
            undoneAt: null,
          },
        ];
        return answers.shift()();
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
  // An error keeps the preview; a changed Anki shows a new plan instead.
  const importNotes = 'Import 3 notes into Anki';
  answers.push(() => {
    throw 'Cannot connect to AnkiConnect';
  });
  await click(importNotes);
  await visible('Cannot connect to AnkiConnect');
  answers.push(() => ({ status: 'changed', preview: preview('conflicts') }));
  await click(importNotes);
  await page.getByText(/changed since the preview/).waitFor();
  assert.equal(
    await page.getByRole('button', { name: importNotes }).count(),
    0
  );
  // The result survives leaving the screen while the import runs.
  await click('Open archive');
  let finish;
  const running = new Promise(resolve => (finish = resolve));
  answers.push(() => running);
  await click(importNotes);
  assert.ok(
    await page.getByRole('button', { name: 'Importing…' }).isDisabled()
  );
  await click(/🎧 Practice/);
  finish({ status: 'applied', result: written });
  await click(/📦 Import/);
  await visible('Import finished: 1 note added.');
  assert.equal(
    await page.getByRole('button', { name: importNotes }).count(),
    0
  );
  await click('Open archive');
  answers.push(() => ({
    status: 'applied',
    result: {
      ...written,
      warnings: ['note 1: different cards'],
      failure: { step: 'note', item: 'note 3', message: 'no collection' },
    },
  }));
  await click(importNotes);
  await visible('Import stopped at adding "note 3": no collection');
  await visible('note 1: different cards');
  assert.equal(answers.length, 0);
  archive = 'conflicts';
  await click('Open archive');
  await visible(
    'This archive cannot be imported until the conflicts are resolved.'
  );
  await visible('Media "diagram.svg": a different file with this name exists');

  // Existing notes: every change is shown, and confirmed before writing.
  const keep = page.getByLabel(/^Do not change them/);
  const bringUpToDate = page.getByLabel(/^Update them from the archive/);
  const overwrite = page.getByLabel(/^Also overwrite notes edited in Anki/);
  replans.push(() => {
    throw 'This AnkiConnect cannot plan an archive update';
  });
  await bringUpToDate.click();
  await visible('This AnkiConnect cannot plan an archive update');
  assert.ok(await keep.isChecked());
  assert.equal(await overwrite.count(), 0);
  replans.push(mode => {
    assert.deepEqual(mode, update);
    return preview('blocked', mode);
  });
  await bringUpToDate.click();
  await visible(
    'Note 1700000000002: edited in Anki after the archive was created'
  );
  await visible('0 new, 3 blocked, 0 cards to move to another deck');
  assert.equal(await page.getByRole('button', { name: /^Update/ }).count(), 0);
  replans.push(mode => {
    assert.deepEqual(mode, { update: true, overwriteNewer: true });
    return preview('overwrite-newer', mode);
  });
  await overwrite.click();
  await visible('2 notes to update, 1 unchanged');
  await visible('typed later');
  assert.ok(await overwrite.isChecked());

  // Overwriting is not carried over to the next archive.
  archive = 'updates';
  await click('Open archive');
  await visible('Update 2 notes and import 1 note');
  assert.equal(await overwrite.count(), 0);
  assert.deepEqual(
    await page
      .locator('.note-update')
      .first()
      .locator('del, ins')
      .allInnerTexts(),
    [
      '}}.',
      '::memory management}} and {{c2::borrowing}}.\n<img src="diagram.svg">',
    ]
  );
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/update.png`,
      fullPage: true,
    });
  }
  confirms.push('No');
  await click('Update 2 notes and import 1 note');
  await page
    .getByRole('button', { name: 'Update 2 notes and import 1 note' })
    .waitFor();
  assert.equal(confirms.length, 0);
  // Without a backup, nothing is written.
  confirms.push('Yes', 'Yes');
  backups.push(
    () => null,
    () => {
      throw 'Disk full';
    }
  );
  await click('Update 2 notes and import 1 note');
  await page.waitForFunction(
    () =>
      ![...document.querySelectorAll('button')].some(
        button => button.textContent === 'Importing…'
      )
  );
  await click('Update 2 notes and import 1 note');
  await visible('The backup failed, so nothing was changed. Disk full');
  assert.equal(confirms.length + backups.length, 0);
  const backup = {
    deck: 'Programming',
    path: 'C:\\backups\\Programming-2026-12-24_130509.apkg',
    missingCards: 1,
  };
  backups.push(() => [backup]);
  confirms.push('Yes');
  answers.push(() => ({
    status: 'applied',
    result: {
      ...written,
      notesUpdated: [{ sourceNoteId: 2, noteId: 2 }],
      failure: { step: 'update', item: 'note 3', message: 'changed in Anki' },
    },
  }));
  await click('Update 2 notes and import 1 note');
  await visible('Import stopped at updating "note 3": changed in Anki');
  await visible('1 added, 1 updated');
  await visible(backup.path);
  await visible('Not in this file: 1 card in a filtered deck.');
  assert.equal(answers.length + replans.length + confirms.length, 0);

  // Undoing shows both texts, asks, and never writes anything else.
  await click('Undo…');
  await visible('3 notes to change back, 2 already as before, 2 left alone');
  await visible('Note 2: edited in Anki after the update (Back)');
  await visible('Note 3: no longer in Anki');
  await visible('Tags to put back: Gone');
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/undo.png`,
      fullPage: true,
    });
  }
  undos.push(() => ({ status: 'changed', plan: undoPlan }));
  confirms.push('Yes');
  await click('Change 3 notes back');
  await page.getByText(/^Anki changed since this was shown/).waitFor();
  undos.push(() => {
    updates[0].undoneAt = '2026-12-25T02:00:00Z';
    return { status: 'applied', result: { undone: [1, 5, 6] } };
  });
  confirms.push('Yes');
  await click('Change 3 notes back');
  await visible('3 notes changed back.');
  await page.getByText(/5 notes from deck\.zip \(undone\)/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Undo…' }).count(), 0);
  assert.equal(undos.length + confirms.length, 0);

  archive = null;
  await click('Open archive');
  await page
    .getByRole('alert')
    .getByText(/notes\.json: changed/)
    .waitFor();
  assert.equal(await page.getByText('deck.zip', { exact: true }).count(), 0);

  await click(/📤 Export/);
  await page.getByRole('alert').getByText('Anki offline').waitFor();
  const exportButton = page.getByRole('button', { name: 'Export archive' });
  assert.ok(await exportButton.isDisabled());
  decks = ['Default', 'Programming'];
  await click(/🎧 Practice/);
  await click(/📤 Export/);
  await page.locator('#export-deck').selectOption('Programming');
  exports.push(
    () => {
      throw 'Referenced media files are missing\n- cue.wav';
    },
    () => null,
    () => ({
      fileName: 'Programming.zip',
      notes: 3,
      cards: 5,
      models: 3,
      media: 3,
    })
  );
  await exportButton.click();
  await page
    .getByRole('alert')
    .getByText(/- cue\.wav/)
    .waitFor();
  await exportButton.click();
  await page.getByRole('alert').waitFor({ state: 'detached' });
  await exportButton.click();
  await visible(
    'Saved Programming.zip: 3 notes, 5 cards, 3 note types, 3 media files.'
  );
  // HTML as Anki 26.09 renders it: CSS first, then the template.
  const style =
    '<style>.card { color: rgb(1, 2, 3); background: url("_bg.png") }</style>';
  const studyCard = (cardId, type, question, answer) => ({
    cardId,
    type,
    queue: type,
    due: 1,
    ord: 1,
    fields: { Back: { value: 'typed <b>x</b>', order: 1 } },
    question: style + question,
    answer: `${style}${question}\n\n<hr id=answer>\n\n${answer}`,
  });
  const hint =
    `<a class=hint href="#" onclick="this.style.display='none';return false;" draggable=false>\nBack</a>\n` +
    '<div id="hint1" class=hint style="display: none">secret</div>';
  studyCards = [
    studyCard(
      1,
      2,
      '[anki:play:q:0]Q1<img src="a%20b.png"><img src="https://example.com/x.png"><script>document.body.textContent = "ran"</script>',
      '[anki:play:a:0]A1[anki:play:a:1]<img src="gone.png" onerror="document.body.textContent = 1">'
    ),
    studyCard(
      2,
      0,
      '<span class="cloze" data-cloze="two" data-ordinal="2">[...]</span> and one',
      '<span class="cloze" data-ordinal="2">two</span>'
    ),
    studyCard(3, 0, `Q3 [anki:play:q:0] [[type:Back]]${hint}`, '[[type:Back]]'),
    {},
  ];
  await click(/📚 Decks/);
  const backUp = page.getByRole('button', { name: 'Back up' }).nth(1);
  backups.push(
    () => [backup],
    () => {
      throw 'Anki could not export the deck "Programming"';
    }
  );
  await backUp.click();
  const backupPath = page.locator('code:visible', { hasText: backup.path });
  await backupPath.waitFor();
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/backup.png` });
  }
  await backUp.click();
  await visible(
    'The backup failed. Anki could not export the deck "Programming"'
  );
  assert.equal(await backupPath.count(), 0);

  // Restoring shows what comes back, asks first, and can hand over to Anki.
  const restorable = plan => ({ id: 7, fileName: 'b.apkg', plan });
  const plan = { missing: [1, 2], updated: [3], kept: [4] };
  restores.push(() => restorable(plan));
  await click('Restore a backup');
  await visible('2 notes not in Anki: back with scheduling and review history');
  await visible('1 note left as now, with their text and scheduling');
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/restore.png`,
    });
  }
  confirms.push('Yes');
  restores.push((command, args) => {
    assert.deepEqual([command, args.id], ['apply_restore', 7]);
    return { status: 'changed', preview: restorable({ ...plan, updated: [] }) };
  });
  await click('Restore 3 notes');
  await page.getByText(/so nothing was imported/).waitFor();
  confirms.push('Yes');
  restores.push(() => ({ status: 'applied', restored: 2, missing: [] }));
  await click('Restore 2 notes');
  await visible('Backup imported: 2 notes came back.');
  restores.push(
    () => restorable(null),
    command => assert.equal(command, 'open_restore_in_anki')
  );
  await click('Restore a backup');
  await page.getByText(/Only Anki can tell/).waitFor();
  await click('Open in Anki');
  await visible("Continue in Anki's import dialog.");
  assert.equal(restores.length + confirms.length, 0);

  const played = () => mediaReads.filter(name => name.endsWith('.wav'));
  const side = title => page.frameLocator(`iframe[title="${title}"]`);
  const shows = (title, text) =>
    side(title).locator('#qa').filter({ hasText: text }).waitFor();
  await click(/📚 Decks/);
  await page.getByRole('button', { name: 'Study', exact: true }).nth(1).click();
  await shows('Question', '🔊Q1');
  await page.getByRole('button', { name: '🔊 Stop' }).waitFor();
  await visible('Today: 1 due, 3 new');
  assert.equal(await page.getByText('New', { exact: true }).count(), 0);
  const body = side('Question').locator('body');
  assert.equal(await body.getAttribute('class'), 'card card2');
  const look = await body.evaluate(el => {
    const { color, backgroundImage } = getComputedStyle(el);
    return { color, backgroundImage };
  });
  assert.equal(look.color, 'rgb(1, 2, 3)');
  assert.match(look.backgroundImage, /^url\("data:image\/png;base64,/);
  assert.equal(
    await side('Question')
      .locator('img')
      .first()
      .evaluate(async img => (await img.decode(), img.naturalWidth)),
    1
  );
  // Dark cards get Anki's classes and colors, which outrank a plain .card rule.
  const setTheme = theme =>
    page.evaluate(name => {
      document.documentElement.dataset.theme = name;
    }, theme);
  await setTheme('dark');
  await side('Question').locator('.card2.nightMode.night_mode').waitFor();
  const colors = await body.evaluate(el => {
    const { color, backgroundColor } = getComputedStyle(el);
    return { color, backgroundColor };
  });
  assert.deepEqual(colors, {
    color: 'rgb(252, 252, 252)',
    backgroundColor: 'rgb(44, 44, 44)',
  });
  assert.equal(
    await side('Question').locator('html').getAttribute('class'),
    'night-mode'
  );
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/study-dark.png`,
    });
  }
  // The new frame does not play the audio again.
  assert.deepEqual(played(), ['q.wav']);
  await setTheme('light');
  await side('Question').locator('.card2:not(.nightMode)').waitFor();
  // The card is cut off from the app, and Tauri's commands with it.
  assert.equal(
    await page.locator('iframe.card-frame').getAttribute('sandbox'),
    ''
  );
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/study.png` });
  }
  await click('Show Answer');
  await shows('Answer', '🔊1Q1');
  await shows('Answer', '🔊2A1🔊3');
  // Only the answer's own audio plays by itself, the question's on request.
  await page.getByRole('button', { name: '🔊2 Stop' }).waitFor();
  await page.getByRole('button', { name: '🔊2 Play' }).waitFor();
  assert.deepEqual(played(), ['q.wav', 'a.wav']);
  await click('🔊1 Play');
  await page.getByRole('button', { name: '🔊1 Stop' }).waitFor();
  assert.ok(await page.getByRole('button', { name: '🔊3 Play' }).isDisabled());
  assert.deepEqual(played(), ['q.wav', 'a.wav', 'q.wav']);
  assert.deepEqual(
    new Set(mediaReads),
    new Set(['a b.png', '_bg.png', 'gone.png', 'q.wav', 'a.wav'])
  );

  // "Again" brings the card back once it is due, before the remaining cards.
  dueAgain = () => Date.now() - 1;
  await click('Again');
  await shows('Question', 'Q1');
  await visible('Cards left: 3');
  await click('Show Answer');
  dueAgain = () => Date.now() + 10 * 60 * 1000;
  await click('Good');
  await shows('Question', '[...] and one');
  await visible('New');
  // An answer Anki refused is neither counted nor skipped silently.
  answerFails = true;
  await click('Show Answer');
  await shows('Answer', 'two');
  await click('Good');
  await page
    .getByRole('alert')
    .getByText(/no longer exists/)
    .waitFor();
  await shows('Answer', 'two');
  await click('Skip this card');
  answerFails = false;
  await shows('Question', 'Q3 🔊');
  assert.ok(await page.getByRole('button', { name: '🔊 Play' }).isDisabled());
  assert.equal(await side('Question').getByText('[[type').count(), 0);
  const hinted = side('Question').locator('details');
  assert.equal(await hinted.getAttribute('open'), null);
  await hinted.getByText('Back').click();
  assert.equal(await hinted.getAttribute('open'), '');
  await click('Show Answer');
  await shows('Answer', 'typed x');
  dueAgain = () => Date.now() + 60 * 60 * 1000;
  await click('Hard');
  // Nothing else is left, so a card due within 20 minutes comes early.
  await shows('Question', 'Q1');
  assert.equal(await page.getByText('New', { exact: true }).count(), 0);
  await click('Show Answer');
  dueAgain = () => null;
  await click('Good');
  await visible('4 answers, 2 correct.');
  await visible('Still learning, due later today: 1.');
  assert.deepEqual(recorded, [
    [1, 1],
    [1, 3],
    [3, 2],
    [1, 3],
  ]);
  // Speech, with voices of its own: the test browser has none.
  await page.evaluate(() => {
    const voice = (name, lang, localService = true) => ({
      name,
      lang,
      localService,
    });
    const voices = [
      voice('Online', 'ja-JP', false),
      voice('Microsoft Ayumi - Japanese (Japan)', 'ja-JP'),
      voice('Microsoft Haruka - Japanese (Japan)', 'ja-JP'),
      voice('Microsoft Zira', 'en-US'),
    ];
    window.spoken = [];
    window.SpeechSynthesisUtterance = class {
      constructor(text) {
        this.text = text;
      }
    };
    const synthesis = new EventTarget();
    let loaded = false;
    Object.assign(synthesis, {
      getVoices: () => (loaded ? voices : []),
      speak: utterance => {
        const { text, voice, rate } = utterance;
        window.spoken.push([text, voice.name, rate]);
        window.finishSpeech = () => utterance.onend();
      },
      cancel: () => window.spoken.push('cancel'),
    });
    Object.defineProperty(window, 'speechSynthesis', { value: synthesis });
    setTimeout(() => {
      loaded = true;
      synthesis.dispatchEvent(new Event('voiceschanged'));
    }, 100);
  });
  const speech = (html, lang, voices = []) => ({
    html,
    lang,
    voices,
    speed: 0.5,
  });
  const spoken = () => page.evaluate(() => window.spoken.splice(0));
  studySounds = {
    5: {
      question: [
        speech(
          '<b>a</b> &eacute; [...]<br>b[sound:x.mp3]<style>p</style>',
          'en_GB'
        ),
        speech('日本', 'ja_JP', ['Apple_Otoya', 'Microsoft_Haruka']),
      ],
      answer: [speech('x', 'fr_FR')],
      autoplay: true,
    },
  };
  studyCards = [
    studyCard(5, 2, 'Say [anki:play:q:0][anki:play:q:1]', '[anki:play:a:0]'),
  ];
  await click('Reload');
  await page.getByRole('button', { name: '🔊1 Stop' }).waitFor();
  await page.waitForFunction(() => window.spoken.length === 1);
  assert.deepEqual(await spoken(), [['a é blank b', 'Microsoft Zira', 0.5]]);
  await page.evaluate(() => window.finishSpeech());
  await page.waitForFunction(() => window.spoken.length === 1);
  await page.getByRole('button', { name: '🔊2 Stop' }).click();
  await page.getByRole('button', { name: '🔊2 Play' }).waitFor();
  assert.deepEqual(await spoken(), [
    ['日本', 'Microsoft Haruka - Japanese (Japan)', 0.5],
    'cancel',
  ]);
  await click('Show Answer');
  await visible('No voice for "fr_FR" is installed.');
  assert.deepEqual(await spoken(), []);
  await click('Good');

  // Formulas, with the texts that must be left alone or fail on their own.
  studyCards = [
    studyCard(
      4,
      2,
      'Math \\(\\frac{a}{b}\\) \\(x < [...]\\)<code>\\(code\\)</code>'.replace(
        '<',
        '&lt;'
      ) + '\\[\\ce{H2O}\\text{ 日本語 }\\sum_{i=1}^n i\\] \\(\\frac{a}\\)',
      ''
    ),
  ];
  await click('Reload');
  await shows('Question', 'Math');
  const formulas = side('Question').locator('mjx-container');
  assert.equal(await formulas.count(), 4);
  assert.equal(await formulas.locator('svg').count(), 4);
  assert.equal(await side('Question').locator('[display="true"]').count(), 1);
  await shows('Question', '\\(code\\)');
  await formulas.filter({ hasText: '日本語' }).waitFor();
  const size = await formulas.first().boundingBox();
  assert.ok(size.width > 5 && size.width < 60 && size.height > 15);
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/math.png` });
  }

  await click('Show Answer');
  await click('Good');

  // The deck's options can turn automatic playback off.
  studyCards = [studyCard(1, 2, '[anki:play:q:0]Q1', '')];
  autoplay = false;
  studySounds = null;
  const before = played().length;
  await click('Reload');
  await shows('Question', '🔊Q1');
  assert.equal(played().length, before);
  await click('🔊 Play');
  await page.getByRole('button', { name: '🔊 Stop' }).click();
  await page.getByRole('button', { name: '🔊 Play' }).waitFor();
  assert.equal(played().length, before + 1);

  studyCards = [];
  await click(/🎧 Practice/);
  await click(/📚 Decks/);
  await page.getByRole('button', { name: 'Study', exact: true }).nth(1).click();
  await visible('No cards to study');

  await click(/🔎 Notes/);
  await page.locator('#notes-deck').selectOption('Programming');
  await page.getByLabel('Search notes').fill('tag:kept');
  await page.getByLabel('Search notes').press('Enter');
  await visible('50 of 51 notes');
  await visible('Note 51');
  await click('Show more');
  await visible('51 of 51 notes');
  await visible('<img src="last.png">');
  assert.equal(
    await page.getByRole('button', { name: 'Show more' }).count(),
    0
  );
  assert.deepEqual(searches, [
    ['Programming', 'tag:kept', 0, 50],
    ['Programming', 'tag:kept', 50, 50],
  ]);
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/notes.png` });
  }

  // Only the changed parts are sent, with the state they were based on.
  await click(/^Note 51/);
  const front = page.getByLabel('Front', { exact: true });
  const saveNote = page.getByRole('button', { name: 'Save to Anki' });
  assert.equal(await front.inputValue(), '<i>Note 51</i>');
  assert.ok(await saveNote.isDisabled());
  await page.getByLabel(/^Tags/).fill('kept  new');
  edits.push(args => {
    assert.deepEqual(args, {
      noteId: 51,
      edit: {
        fields: [],
        tags: { before: ['kept'], after: ['kept', 'new'] },
      },
    });
    return note(51, '<i>Note 51</i>', ['kept', 'new']);
  });
  await saveNote.click();
  await visible('Saved to Anki.');
  assert.ok(await saveNote.isDisabled());

  // Unsaved edits survive a refused save and a view change.
  await front.fill('Mine');
  edits.push(args => {
    assert.deepEqual(args.edit, {
      fields: [{ name: 'Front', before: '<i>Note 51</i>', after: 'Mine' }],
    });
    throw 'This note changed in Anki after it was loaded (Front). Nothing was written.';
  });
  await saveNote.click();
  await page
    .getByRole('alert')
    .getByText(/Nothing was written/)
    .waitFor();
  await click(/🎧 Practice/);
  await click(/🔎 Notes/);
  assert.equal(await front.inputValue(), 'Mine');
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/note.png` });
  }
  confirms.push('No');
  await click('Back to results');
  assert.equal(await front.inputValue(), 'Mine');
  confirms.push('Yes');
  await click('Reload from Anki');
  await page.waitForFunction(
    () => document.getElementById('note-field-0').value === 'From Anki'
  );
  assert.deepEqual(searches.at(-1), [null, 'nid:51', 0, 1]);
  await click('Back to results');
  await visible('From Anki');
  assert.equal(edits.length + confirms.length, 0);
  // Studying without Anki, from an empty collection.
  local.push(['local_decks', () => []]);
  await click(/💻 On this computer/);
  await visible('No decks yet.');
  local.push(['local_import', () => null]);
  await click('Add an archive');
  const localDeck = { name: 'Programming', cards: 2, new: 2, learning: 0 };
  local.push(
    [
      'local_import',
      () => ({
        fileName: 'deck.zip',
        added: 2,
        updated: 0,
        unchanged: 0,
        older: 1,
      }),
    ],
    [
      'local_decks',
      ({ clock }) => {
        assert.ok(clock.now > 0 && Number.isInteger(clock.utcOffset));
        return [
          { ...localDeck, review: 0 },
          { ...localDeck, name: 'Programming::Rust', cards: 1, review: 0 },
        ];
      },
    ]
  );
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      button => button.textContent === 'Add an archive' && !button.disabled
    )
  );
  await click('Add an archive');
  await visible(
    'deck.zip: 2 notes added, 0 updated, 0 unchanged, 1 left alone because they are newer here.'
  );
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/local-decks.png`,
    });
  }
  local.push(['local_back_up', ({ name }) => `C:\\copies\\${name}`]);
  await click('Save a copy');
  await page
    .getByText(/^Copy saved: .*ankiniki-local-\d{4}-\d\d-\d\d_\d{6}\.db$/)
    .waitFor();

  const localCard = {
    cardId: 5,
    version: 0,
    ord: 0,
    state: 'new',
    question: '<style>.card{color:teal}</style>local front <img src="a.png">',
    answer: '<style></style>local back [anki:play:a:0]',
    fields: {},
    sounds: { question: [], answer: ['a.wav'] },
    due: [{ minutes: 1 }, { minutes: 6 }, { minutes: 10 }, { days: 8 }],
  };
  const left = { new: 2, learning: 0, review: 0 };
  local.push(
    [
      'local_next',
      args => {
        assert.equal(args.deck, 'Programming');
        return { card: localCard, left };
      },
    ],
    [
      'local_media',
      args => {
        assert.deepEqual([args.cardId, args.name], [5, 'a.png']);
        return pixel;
      },
    ]
  );
  await click('Study Programming');
  await visible('Left today: 2 new, 0 learning, 0 to review');
  await page
    .frameLocator('iframe[title="Question"]')
    .getByText('local front')
    .waitFor();
  local.push(['local_media', () => audio[0]]);
  await click('Show answer');
  await page
    .frameLocator('iframe[title="Answer"]')
    .getByText('local back')
    .waitFor();
  await page.getByText('8 days').waitFor();
  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.SCREENSHOT_DIR}/local-study.png`,
    });
  }
  // Trying again after an error sends the same event.
  const events = [];
  const saved5 = fails => args => {
    events.push(args.event);
    assert.deepEqual([args.cardId, args.version, args.rating], [5, 0, 3]);
    assert.ok(Number.isInteger(args.takenMs) && args.clock.now > 0);
    if (fails) {
      throw 'database is locked';
    }
  };
  local.push(['local_answer', saved5(true)]);
  await click(/^Good/);
  await page.getByText(/^database is locked/).waitFor();
  local.push(
    ['local_answer', saved5(false)],
    [
      'local_next',
      () => ({ card: null, left: { new: 0, learning: 1, review: 0 } }),
    ]
  );
  await click(/^Good/);
  await visible('Nothing to study now');
  await visible('Cards still in learning come back later today.');
  assert.equal(events.length, 2);
  assert.equal(events[0], events[1]);
  local.push(['local_decks', () => []]);
  await click('Back to the decks');
  await visible('No decks yet.');
  assert.equal(local.length, 0);

  // Short daily speaking session: countdown -> answer + local TTS -> self-rate.
  activeLesson = { content: speakingContent, audio: [], folder: 'speaking' };
  saved = null;
  fail = false;
  await spoken();
  await click(/🎧 Practice/);
  await click('教材フォルダを選択');
  await visible('今日の短い発話練習（3 問）');
  await click('今日の短い発話練習（3 問）');
  await visible('制限時間内に声に出して答えてください');
  await click('言えた・答えを見る');
  await visible('Let me think about that for a second.');
  await page.waitForFunction(() =>
    window.spoken.some(entry => Array.isArray(entry))
  );
  const firstSpoken = (await spoken()).filter(entry => Array.isArray(entry));
  assert.deepEqual(firstSpoken, [
    ['Let me think about that for a second.', 'Microsoft Zira', 1],
  ]);
  await page.evaluate(() => window.finishSpeech());
  await visible(
    '時間内に応答できました。答えと音声を確認して自己評価してください'
  );
  await click('思い出せた');
  await visible('この端末に保存しました');

  // Item 2 auto-starts its countdown and strips Markdown emphasis before TTS.
  await visible('問題 2 / 3');
  await visible('制限時間内に声に出して答えてください');
  await click('言えた・答えを見る');
  await page.waitForFunction(() =>
    window.spoken.some(entry => Array.isArray(entry))
  );
  const secondSpoken = (await spoken()).filter(entry => Array.isArray(entry));
  assert.deepEqual(secondSpoken, [
    ['This looks good to me, except for one thing.', 'Microsoft Zira', 1],
  ]);
  await page.evaluate(() => window.finishSpeech());
  await click('あいまい');

  // Item 3 finishes the daily session and records review items for next time.
  await visible('問題 3 / 3');
  await click('言えた・答えを見る');
  await page.waitForFunction(() =>
    window.spoken.some(entry => Array.isArray(entry))
  );
  await spoken();
  await page.evaluate(() => window.finishSpeech());
  await click('思い出せた');
  await visible('振り返った問題：3問（自己評価の内訳）');
  await click('教材に戻る');
  await visible('見直し（1 問）');
  assert.equal(saved.progress.runs[0].attempts.length, 3);

  assert.deepEqual(errors, []);
  console.log(
    'Desktop practice, audio, daily speaking, resume, review, recent lessons, unavailable history, study, note editing, archive import, archive export and local study passed.'
  );
} finally {
  await browser.close();
}
