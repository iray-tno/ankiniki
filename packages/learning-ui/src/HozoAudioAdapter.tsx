import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Audio, type AudioError, type AudioHandle } from '@hozo/media/audio';
import {
  classifyPlaybackError,
  type AudioContentAsset,
  type AudioPlaybackAdapter,
  type AudioPlaybackError,
  type AudioPlaybackListener,
  type AudioPlaybackRequest,
} from '@ankiniki/learning';

interface ActiveHozoPlayback {
  request: AudioPlaybackRequest;
  listener: AudioPlaybackListener;
  playbackRate: number;
  stopped: boolean;
  ended: boolean;
  playing: boolean;
  settled: boolean;
  playPromiseActive: boolean;
  pauseCheckTimer: ReturnType<typeof setTimeout> | null;
}

interface RenderHozoPlayback {
  runId: number;
  src: string;
  playbackRate: number;
  label: string;
}

export interface HozoAudioAdapterResult {
  adapter: AudioPlaybackAdapter;
  playerNode: ReactNode;
}

let cachedProbeAudio: HTMLAudioElement | null | undefined;

function canBrowserPlayMediaType(
  mediaType: AudioContentAsset['mediaType']
): boolean {
  if (
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function'
  ) {
    return true;
  }
  if (cachedProbeAudio === undefined) {
    try {
      cachedProbeAudio = document.createElement('audio');
    } catch {
      cachedProbeAudio = null;
    }
  }
  if (!cachedProbeAudio || typeof cachedProbeAudio.canPlayType !== 'function') {
    return true;
  }
  return cachedProbeAudio.canPlayType(mediaType) !== '';
}

function mapHozoError(
  error: AudioError,
  request: AudioPlaybackRequest
): AudioPlaybackError {
  const context = {
    clipRole: request.clipRole,
    assetId: request.asset.assetId,
    src: request.src,
  };
  if (error.operation === 'load') {
    return {
      kind: 'load-failed',
      message: error.message || 'Audio file could not be loaded',
      ...context,
    };
  }
  if (error.operation === 'rate') {
    return {
      kind: 'rate-rejected',
      message: error.message || 'Playback speed was rejected by the engine',
      ...context,
    };
  }
  return classifyPlaybackError(error.message, 'playback-failed', context);
}

/**
 * Thin Ankiniki playback adapter backed by headless `@hozo/media/audio`.
 * Preserves Hozo's observed play/end/error contract while adding runId
 * isolation, DOMException autoplay classification, and unexpected-pause
 * interruption detection.
 */
export function useHozoAudioAdapter(): HozoAudioAdapterResult {
  const audioHandleRef = useRef<AudioHandle | null>(null);
  const activeRef = useRef<ActiveHozoPlayback | null>(null);
  const [renderPlayback, setRenderPlayback] =
    useState<RenderHozoPlayback | null>(null);

  const clearPauseCheck = (entry: ActiveHozoPlayback | null) => {
    if (entry && entry.pauseCheckTimer !== null) {
      globalThis.clearTimeout(entry.pauseCheckTimer);
      entry.pauseCheckTimer = null;
    }
  };

  useEffect(() => {
    return () => {
      const current = activeRef.current;
      if (current) {
        current.stopped = true;
        current.settled = true;
        clearPauseCheck(current);
        activeRef.current = null;
      }
    };
  }, []);

  const adapter = useMemo<AudioPlaybackAdapter>(
    () => ({
      name: 'hozo-media-audio',
      canPlayMediaType: canBrowserPlayMediaType,
      play(request, listener) {
        const previous = activeRef.current;
        if (previous) {
          previous.stopped = true;
          previous.settled = true;
          clearPauseCheck(previous);
        }

        const entry: ActiveHozoPlayback = {
          request,
          listener,
          playbackRate: request.playbackRate,
          stopped: false,
          ended: false,
          playing: false,
          settled: false,
          playPromiseActive: false,
          pauseCheckTimer: null,
        };
        activeRef.current = entry;

        const label =
          request.clipRole === 'answer'
            ? `模範音声 ${request.asset.assetId}`
            : `問題音声 ${request.asset.assetId}`;

        setRenderPlayback({
          runId: request.runId,
          src: request.src,
          playbackRate: request.playbackRate,
          label,
        });

        return {
          stop: () => {
            entry.stopped = true;
            entry.settled = true;
            clearPauseCheck(entry);
            if (activeRef.current === entry) {
              try {
                audioHandleRef.current?.pause();
              } catch {
                // Ignore handle teardown errors during stop.
              }
              activeRef.current = null;
              setRenderPlayback(prev =>
                prev && prev.runId === request.runId ? null : prev
              );
            }
          },
          setPlaybackRate: (rate: number) => {
            if (entry.stopped || entry.settled) {
              return;
            }
            entry.playbackRate = rate;
            setRenderPlayback(prev =>
              prev && prev.runId === request.runId
                ? { ...prev, playbackRate: rate }
                : prev
            );
          },
        };
      },
    }),
    []
  );

  const renderRunId = renderPlayback?.runId ?? null;

  useLayoutEffect(() => {
    if (renderRunId === null) {
      return;
    }
    const entry = activeRef.current;
    if (
      !entry ||
      entry.request.runId !== renderRunId ||
      entry.stopped ||
      entry.settled
    ) {
      return;
    }
    const handle = audioHandleRef.current;
    if (!handle) {
      return;
    }
    let cancelled = false;
    entry.playPromiseActive = true;
    void handle
      .play()
      .then(() => {
        entry.playPromiseActive = false;
      })
      .catch((cause: unknown) => {
        entry.playPromiseActive = false;
        if (cancelled || entry.stopped || entry.settled) {
          return;
        }
        if (cause instanceof Error && cause.name === 'AbortError') {
          return;
        }
        entry.settled = true;
        clearPauseCheck(entry);
        const fallbackKind =
          cause instanceof Error && cause.name === 'NotSupportedError'
            ? 'load-failed'
            : 'playback-failed';
        entry.listener.onError(
          entry.request.runId,
          classifyPlaybackError(cause, fallbackKind, {
            clipRole: entry.request.clipRole,
            assetId: entry.request.asset.assetId,
            src: entry.request.src,
          })
        );
      });

    return () => {
      cancelled = true;
      entry.playPromiseActive = false;
    };
  }, [renderRunId]);

  const handleHozoPlay = useCallback(() => {
    const entry = activeRef.current;
    if (!entry || entry.stopped || entry.settled) {
      return;
    }
    clearPauseCheck(entry);
    entry.playing = true;
    entry.listener.onPlaying(entry.request.runId);
  }, []);

  const handleHozoEnded = useCallback(() => {
    const entry = activeRef.current;
    if (!entry || entry.stopped || entry.settled) {
      return;
    }
    clearPauseCheck(entry);
    entry.ended = true;
    entry.settled = true;
    entry.listener.onEnded(entry.request.runId);
  }, []);

  const handleHozoPause = useCallback(() => {
    const entry = activeRef.current;
    if (
      !entry ||
      entry.stopped ||
      entry.ended ||
      entry.settled ||
      !entry.playing
    ) {
      return;
    }
    try {
      const status = audioHandleRef.current?.getStatus();
      if (status?.status === 'ended' || status?.status === 'error') {
        return;
      }
    } catch {
      return;
    }
    // Browsers dispatch `pause` immediately before `ended` at natural clip end.
    // Deferring one macrotask avoids misclassifying natural end as interruption.
    clearPauseCheck(entry);
    entry.pauseCheckTimer = globalThis.setTimeout(() => {
      entry.pauseCheckTimer = null;
      if (entry.stopped || entry.ended || entry.settled) {
        return;
      }
      try {
        const latestStatus = audioHandleRef.current?.getStatus();
        if (
          latestStatus?.status === 'ended' ||
          latestStatus?.status === 'error' ||
          latestStatus?.playing
        ) {
          return;
        }
      } catch {
        return;
      }
      entry.settled = true;
      entry.listener.onInterrupted(
        entry.request.runId,
        '音声再生が外部要因で一時停止されました'
      );
    }, 0);
  }, []);

  const handleHozoError = useCallback((hozoError: AudioError) => {
    const entry = activeRef.current;
    if (!entry || entry.stopped || entry.settled) {
      return;
    }
    if (hozoError.operation === 'play' && entry.playPromiseActive) {
      // Wait for handle.play().catch(cause) to preserve DOMException.name.
      return;
    }
    clearPauseCheck(entry);
    entry.settled = true;
    entry.listener.onError(
      entry.request.runId,
      mapHozoError(hozoError, entry.request)
    );
  }, []);

  const playerNode = renderPlayback ? (
    <Audio
      key={`${renderPlayback.src}:${renderPlayback.runId}`}
      ref={audioHandleRef}
      src={renderPlayback.src}
      controls={false}
      playbackRate={renderPlayback.playbackRate}
      preservesPitch
      accessibilityLabel={renderPlayback.label}
      onPlay={handleHozoPlay}
      onPause={handleHozoPause}
      onEnded={handleHozoEnded}
      onError={handleHozoError}
    />
  ) : null;

  return { adapter, playerNode };
}
