import path from 'node:path';
import { Command, InvalidArgumentError } from 'commander';
import {
  draftAudioLesson,
  formatDraft,
  type AudioDraftOptions,
} from '../audio-draft';
import { formatSplit, parseClips, splitAudio } from '../audio-split';
import {
  buildContentFromMarkdown,
  type ContentBuildOptions,
} from '../content-build';
import {
  validateContentFile,
  type ContentValidationOptions,
} from '../content-files';
import { exportContentApkg } from '../content-apkg';
import {
  exportContentArchive,
  type ContentArchiveExportOptions,
} from '../content-archive';
import { AnkiClient } from '../anki-client';
import { pushLesson, type ContentPushOptions } from '../content-push';
import {
  diffContentFiles,
  formatContentDiff,
  type ContentDiffCommandOptions,
} from '../content-diff';
import { defaultSpeechDir, localTranscriber } from '../speech';
import { exportContentWeb, type ContentWebExportOptions } from '../content-web';

export {
  buildContentFromMarkdown,
  diffContentFiles,
  exportContentWeb,
  validateContentFile,
};

function fail(error: unknown, json?: boolean) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    json ? JSON.stringify({ valid: false, error: message }) : message
  );
  process.exitCode = 1;
}

function decibels(text: string): number {
  const value = Number(text);
  if (text.trim() === '' || !(value < 0 && value >= -120)) {
    throw new InvalidArgumentError('Use a number from -120 to below 0.');
  }
  return value;
}

function seconds(text: string): number {
  const value = Number(text);
  if (text.trim() === '' || !(value >= 0 && value <= 60)) {
    throw new InvalidArgumentError('Use seconds from 0 to 60.');
  }
  return value;
}

function threadCount(text: string): number {
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < 1 || value > 64) {
    throw new InvalidArgumentError('Use a whole number from 1 to 64.');
  }
  return value;
}

interface DraftAudioOptions extends AudioDraftOptions {
  language: string;
  model: string;
  threads: number;
  speechDir: string;
  json?: boolean;
}

interface SplitAudioOptions {
  threshold: number;
  minSilence: number;
  padBefore: number;
  padAfter: number;
  clips?: string;
  preview?: boolean;
  force?: boolean;
  json?: boolean;
}

export function createContentCommand(): Command {
  const command = new Command('content').description(
    'Build, validate and export reusable lesson content offline'
  );
  command
    .command('build')
    .description(
      'Compile a Markdown lesson source and resolve local audio assets into a v2 content manifest'
    )
    .argument('<source>', 'Path to a lesson Markdown file')
    .argument('<output>', 'Output manifest filename ending in .json')
    .option(
      '--public',
      'Require public declarations for the package and every asset'
    )
    .option('--force', 'Replace an existing output file')
    .option('--json', 'Write a JSON summary; failures are JSON on stderr')
    .action(
      (sourcePath: string, output: string, options: ContentBuildOptions) => {
        try {
          const summary = buildContentFromMarkdown(sourcePath, output, options);
          console.log(
            options.json
              ? JSON.stringify(summary, null, 2)
              : `Built ${summary.packageId} (revision ${summary.revision}): ${summary.itemCount} items, ${summary.activityCount} activities, ${summary.assetCount} verified audio assets -> ${summary.outputPath}`
          );
        } catch (error) {
          fail(error, options.json);
        }
      }
    );
  command
    .command('split-audio')
    .description(
      'Cut an MP3 recording at its silences into clips, without encoding it again'
    )
    .argument('<file>', 'Path to an .mp3 file')
    .argument('<outputDir>', 'Folder for the clips')
    .option('--preview', 'List the spoken parts and clips without writing')
    .option(
      '--threshold <dB>',
      'Sound quieter than this is silence; negative, 0 is the loudest possible',
      decibels,
      -42
    )
    .option(
      '--min-silence <seconds>',
      'Shorter silences do not end a part',
      seconds,
      0.4
    )
    .option('--pad-before <seconds>', 'Kept before each part', seconds, 0.3)
    .option('--pad-after <seconds>', 'Kept after each part', seconds, 0.4)
    .option(
      '--clips <list>',
      'Which parts to save; + joins parts, as in 1+2,3 (default: each part)'
    )
    .option('--force', 'Replace existing clips')
    .option('--json', 'Write a JSON summary; failures are JSON on stderr')
    .action(
      async (
        filePath: string,
        outputDir: string,
        options: SplitAudioOptions
      ) => {
        try {
          const result = await splitAudio(filePath, outputDir, {
            ...options,
            clips:
              options.clips === undefined
                ? undefined
                : parseClips(options.clips),
          });
          console.log(
            options.json
              ? JSON.stringify(result, null, 2)
              : formatSplit(result, options.preview === true)
          );
        } catch (error) {
          fail(error, options.json);
        }
      }
    );
  command
    .command('draft-audio')
    .description(
      'Write a draft lesson.md for a folder of MP3 clips, with speech recognition on this computer'
    )
    .argument(
      '<folder>',
      'Folder of .mp3 clips, in order of name: a cue, its answer, a cue, ...'
    )
    .requiredOption(
      '--package-id <id>',
      'ID of the lesson; keep it once cards exist'
    )
    .option('--title <text>', 'Title (default: name of the folder)')
    .option('--single', 'Each clip is an item of its own: hear it, say it')
    .option(
      '--prompt <text>',
      'Shown while the cue plays',
      'Listen and respond.'
    )
    .option(
      '--response-seconds <seconds>',
      'Time to answer, 0 for no limit',
      seconds,
      3
    )
    .option(
      '--compare <folder>',
      'Another reading of the same clips; differences are listed for checking'
    )
    .option(
      '--corrections <file>',
      'JSON of { "heard": "correct" } (default: corrections.json in the folder)'
    )
    .option('--language <code>', 'Language spoken in the clips', 'en')
    .option(
      '--model <name>',
      'Whisper model on huggingface.co, in ONNX format',
      'onnx-community/whisper-small'
    )
    .option('--threads <count>', 'CPU threads to use', threadCount, 1)
    .option(
      '--speech-dir <folder>',
      'Where the speech package and models are',
      defaultSpeechDir()
    )
    .option('--force', 'Replace an existing lesson.md, with your edits in it')
    .option('--json', 'Write a JSON summary; failures are JSON on stderr')
    .action(async (folder: string, options: DraftAudioOptions) => {
      // Standard output is for the summary.
      const log = (message: string) => console.error(message);
      try {
        const draft = await draftAudioLesson(
          folder,
          options,
          options,
          () => localTranscriber(options, log),
          options.json ? () => {} : log
        );
        console.log(
          options.json ? JSON.stringify(draft, null, 2) : formatDraft(draft)
        );
      } catch (error) {
        fail(error, options.json);
      }
    });
  command
    .command('validate')
    .description(
      'Check a lesson manifest and the integrity of its local audio assets'
    )
    .argument('<file>', 'Path to a content.json manifest')
    .option(
      '--public',
      'Require public declarations for the package and every asset'
    )
    .option('--json', 'Write a JSON summary; failures are JSON on stderr')
    .action((filePath: string, options: ContentValidationOptions) => {
      try {
        const summary = validateContentFile(filePath, options);
        if (options.json) {
          console.log(JSON.stringify(summary, null, 2));
        } else {
          console.log(
            `Valid content: ${summary.packageId} (revision ${summary.revision})`
          );
          console.log(
            `${summary.itemCount} items, ${summary.activityCount} activities, ${summary.assetCount} verified audio assets`
          );
          if (summary.checkedForPublication) {
            console.log(
              'Public declarations checked. No files were published.'
            );
          }
        }
      } catch (error) {
        fail(error, options.json);
      }
    });
  command
    .command('diff')
    .description(
      'Compare two lesson manifests by stable identity and check release safety'
    )
    .argument('<old>', 'Previously released content.json manifest')
    .argument('<new>', 'Revised content.json manifest')
    .option(
      '--public',
      'Also require the new manifest to be publishable (package and every asset)'
    )
    .option(
      '--fail-on <level>',
      'Exit with code 2 on findings of this level: error, warning or never',
      'error'
    )
    .option('--json', 'Write a JSON report; invalid input is JSON on stderr')
    .action(
      (
        oldPath: string,
        newPath: string,
        options: ContentDiffCommandOptions
      ) => {
        try {
          const result = diffContentFiles(oldPath, newPath, options);
          console.log(
            options.json
              ? JSON.stringify(result, null, 2)
              : formatContentDiff(result)
          );
          if (!result.passed) {
            process.exitCode = 2;
          }
        } catch (error) {
          fail(error, options.json);
        }
      }
    );
  command
    .command('export')
    .description(
      'Turn a lesson into an Anki deck package (.apkg) or an exchange archive (.zip)'
    )
    .argument('<file>', 'Path to a content.json manifest or its lesson.md')
    .argument('<output>', 'Output filename ending in .apkg or .zip')
    .option(
      '--modified-at <utc>',
      'When this version of the lesson was made, YYYY-MM-DDTHH:mm:ssZ (required for .apkg; .zip defaults to now)'
    )
    .option('--deck <name>', 'Deck name (default: Ankiniki::<packageId>)')
    .option(
      '--public',
      'Require public declarations for the package and every asset'
    )
    .option('--force', 'Replace an existing output file')
    .option('--json', 'Write a JSON summary; failures are JSON on stderr')
    .action(
      async (
        filePath: string,
        output: string,
        options: ContentArchiveExportOptions
      ) => {
        try {
          const { modifiedAt } = options;
          const archive = path.extname(output).toLowerCase() === '.zip';
          if (!archive && !modifiedAt) {
            throw new Error('An .apkg needs --modified-at');
          }
          const summary = archive
            ? await exportContentArchive(filePath, output, options)
            : await exportContentApkg(filePath, output, {
                ...options,
                modifiedAt: modifiedAt!,
              });
          console.log(
            options.json
              ? JSON.stringify(summary, null, 2)
              : `Exported ${summary.noteCount} notes and ${summary.mediaCount} audio files to ${summary.outputPath}`
          );
        } catch (error) {
          fail(error, options.json);
        }
      }
    );
  command
    .command('push')
    .description(
      'Send a lesson to a running Anki: add what is new, update what changed'
    )
    .argument('<file>', 'Path to a lesson.md or its content.json manifest')
    .option(
      '--deck <name>',
      'Deck for new cards (default: Ankiniki::<packageId>)'
    )
    .option('--preview', 'Show what would change without writing')
    .option('--yes', 'Do not ask before changing existing notes')
    .option(
      '--backup <folder>',
      'First save the decks of the changed notes, with scheduling, as .apkg files'
    )
    .action(async (filePath: string, options: ContentPushOptions) => {
      try {
        await pushLesson(filePath, options, new AnkiClient());
      } catch (error) {
        fail(error);
      }
    });
  command
    .command('export-web')
    .description(
      'Generate public static Web bundle data, matching-revision .apkg and verified audio assets'
    )
    .argument('<file>', 'Path to an approved public content.json manifest')
    .argument(
      '<outputDir>',
      'Target directory for lesson.json, .apkg and assets'
    )
    .requiredOption(
      '--modified-at <utc>',
      'Stable release modification time, YYYY-MM-DDTHH:mm:ssZ'
    )
    .option('--deck <name>', 'Deck name for the bundled .apkg')
    .option(
      '--apkg-name <filename>',
      'APKG filename inside outputDir (default: <packageId>.apkg)'
    )
    .option('--force', 'Replace existing generated files inside outputDir')
    .option('--json', 'Write a JSON summary; failures are JSON on stderr')
    .action(
      async (
        filePath: string,
        outputDir: string,
        options: ContentWebExportOptions
      ) => {
        try {
          const summary = await exportContentWeb(filePath, outputDir, options);
          console.log(
            options.json
              ? JSON.stringify(summary, null, 2)
              : `Exported public Web bundle (${summary.packageId} rev ${summary.revision}, ${summary.apkgPath}, ${summary.assetCount} audio assets) to ${summary.outputDir}`
          );
        } catch (error) {
          fail(error, options.json);
        }
      }
    );
  return command;
}
