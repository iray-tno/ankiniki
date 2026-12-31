/**
 * Just enough of MP3 to copy parts of a file without encoding it again. A file
 * is a row of frames of 24 to 72 ms, and any run of them can be played.
 */

const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SAMPLE_RATES = [44100, 48000, 32000];

interface FrameHeader {
  sampleRate: number;
  samples: number;
  size: number;
}

export interface Mp3 {
  frames: Uint8Array[];
  /** Length of one frame in seconds. */
  frameSeconds: number;
}

/** Reads a Layer III header, or nothing if there is none at this place. */
function readHeader(bytes: Uint8Array, at: number): FrameHeader | undefined {
  if (
    at + 4 > bytes.length ||
    bytes[at] !== 0xff ||
    (bytes[at + 1] & 0xe0) !== 0xe0
  ) {
    return undefined;
  }
  const version = (bytes[at + 1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = 2.5
  const layer = (bytes[at + 1] >> 1) & 3; // 1 = Layer III
  const bitrate = bytes[at + 2] >> 4;
  const rate = (bytes[at + 2] >> 2) & 3;
  // Bitrate 0 means "not said", which leaves the frame size unknown.
  if (
    version === 1 ||
    layer !== 1 ||
    bitrate === 0 ||
    bitrate === 15 ||
    rate === 3
  ) {
    return undefined;
  }
  const first = version === 3;
  const sampleRate = SAMPLE_RATES[rate] / (first ? 1 : version === 2 ? 2 : 4);
  const samples = first ? 1152 : 576;
  const kbps = BITRATES[first ? 1 : 2][bitrate];
  const padding = (bytes[at + 2] >> 1) & 1;
  return {
    sampleRate,
    samples,
    size: Math.floor((samples * kbps * 125) / sampleRate) + padding,
  };
}

/** The first frame may hold only the length of the file, and no sound. */
const isInfoFrame = (frame: Uint8Array) =>
  /Xing|Info|VBRI/.test(Buffer.from(frame.subarray(0, 48)).toString('latin1'));

export function readMp3(bytes: Uint8Array): Mp3 {
  let at = 0;
  if (Buffer.from(bytes.subarray(0, 3)).toString('latin1') === 'ID3') {
    // Cover art in the tag may contain what looks like a frame.
    const [a, b, c, d] = bytes.subarray(6, 10);
    at = 10 + ((a << 21) | (b << 14) | (c << 7) | d);
  }
  const frames: Uint8Array[] = [];
  let format: FrameHeader | undefined;
  let synced = false;
  while (at + 4 <= bytes.length) {
    const header = readHeader(bytes, at);
    const end = at + (header?.size ?? 0);
    // Sound data can look like a header. Another frame after it settles that.
    const real =
      header !== undefined &&
      end <= bytes.length &&
      (synced || end === bytes.length || readHeader(bytes, end) !== undefined);
    if (!real) {
      synced = false;
      at++;
      continue;
    }
    format ??= header;
    if (
      header.sampleRate !== format.sampleRate ||
      header.samples !== format.samples
    ) {
      throw new Error('The sample rate changes within this MP3 file');
    }
    const frame = bytes.subarray(at, end);
    if (frames.length > 0 || !isInfoFrame(frame)) {
      frames.push(frame);
    }
    synced = true;
    at = end;
  }
  if (!format || frames.length === 0) {
    throw new Error('Not an MP3 file. Only MP3 is supported');
  }
  return { frames, frameSeconds: format.samples / format.sampleRate };
}

const FRAMES_AT_ONCE = 512;

/** The sound in pieces: an hour of it at once would take a gigabyte. */
export async function* decodeMp3({ frames }: Mp3) {
  const { MPEGDecoder } = await import('mpg123-decoder');
  // Gapless playback would shift the sound against the frames.
  const decoder = new MPEGDecoder({ enableGapless: false });
  await decoder.ready;
  try {
    for (let i = 0; i < frames.length; i += FRAMES_AT_ONCE) {
      yield decoder.decodeFrames(frames.slice(i, i + FRAMES_AT_ONCE));
    }
  } finally {
    decoder.free();
  }
}
