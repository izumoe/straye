import { Popover } from "@base-ui/react/popover";
import {
  formatVideoTime,
  MAX_VIDEO_BYTES,
  parseVideoTime,
  VIDEO_SPEEDS,
  type VideoFill,
  type VideoFit,
} from "@straye/doc";
import { cn } from "@straye/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Row, Seg, SelectField, TextField } from "../panels/controls";
import type { EditorStore } from "../store";
import { posterAt, uploadVideoFill, VIDEO_ACCEPT } from "./media";

// The Fill section's video row and its editor (12 Inspect and media, "Fill, video"): the poster with the clip
// playable over it, Replace video, fit, loop, muted, autoplay, speed, start time, and the frame pictures show.

const FITS: { value: VideoFit; label: string }[] = [
  { value: "cover", label: "Cover" },
  { value: "contain", label: "Contain" },
  { value: "fill", label: "Fill" },
];

const SPEEDS = VIDEO_SPEEDS.map((speed) => ({ value: String(speed), label: `${speed}x` }));

/**
 * A hidden file input for clips, and a function that opens it. The chosen clip is uploaded (with a poster) and
 * handed to `onFill`; `base` is the fill being replaced, whose settings carry over.
 */
export function useVideoPicker(store: EditorStore, onFill: (fill: VideoFill) => void) {
  const input = useRef<HTMLInputElement | null>(null);
  const base = useRef<VideoFill | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const element = (
    <input
      ref={input}
      type="file"
      accept={VIDEO_ACCEPT}
      className="hidden"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        setBusy(true);
        uploadVideoFill(store, file, base.current)
          .then(onFill)
          .catch((error: unknown) => store.onError?.(error))
          .finally(() => setBusy(false));
      }}
    />
  );
  return {
    element,
    busy,
    open: (replacing?: VideoFill) => {
      base.current = replacing;
      input.current?.click();
    },
  };
}

export function VideoRow({
  store,
  fill,
  onChange,
  onReplace,
  disabled,
  busy,
  header,
}: {
  store: EditorStore;
  fill: VideoFill;
  onChange: (fill: VideoFill) => void;
  onReplace: () => void;
  disabled: boolean;
  busy: boolean;
  header: ReactNode;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger
        disabled={disabled}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] bg-field pr-2 pl-1.5 text-left"
      >
        <span
          className="size-4 shrink-0 rounded-[4px] bg-cover bg-center shadow-[inset_0_0_0_1px_var(--color-line)]"
          style={fill.poster ? { backgroundImage: `url("${fill.poster}")` } : { background: "#0E121B" }}
        />
        <span className="min-w-0 flex-1 truncate text-[12.5px] leading-4 text-text">
          {busy ? "Uploading…" : (fill.name ?? "Video")}
        </span>
        <span className="font-mono text-xs text-text-2">Video</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="left" align="start" sideOffset={16} collisionPadding={12} className="z-50">
          <Popover.Popup className="flex max-h-[min(720px,calc(100vh-24px))] w-[280px] flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-[14px] bg-card p-2.5 shadow-popup outline-none">
            {header}
            <VideoEditor store={store} fill={fill} onChange={onChange} onReplace={onReplace} busy={busy} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function VideoEditor({
  store,
  fill,
  onChange,
  onReplace,
  busy,
}: {
  store: EditorStore;
  fill: VideoFill;
  onChange: (fill: VideoFill) => void;
  onReplace: () => void;
  busy: boolean;
}) {
  const preview = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(fill.frame ?? fill.start);
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    const video = preview.current;
    if (!video) return;
    video.playbackRate = fill.speed;
  }, [fill.speed]);

  const capture = (at: number) => {
    setCapturing(true);
    posterAt(store, fill, at)
      .then(onChange)
      .catch((error: unknown) => store.onError?.(error))
      .finally(() => setCapturing(false));
  };

  return (
    <>
      <div className="relative h-[140px] shrink-0 overflow-hidden rounded-[10px] bg-[#0E121B]">
        <video
          ref={preview}
          src={fill.src}
          poster={fill.poster}
          muted
          playsInline
          loop={fill.loop}
          preload="metadata"
          crossOrigin="anonymous"
          className="size-full"
          style={{ objectFit: fill.fit }}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onLoadedMetadata={(event) => {
            event.currentTarget.currentTime = fill.frame ?? fill.start;
          }}
        />
        <button
          type="button"
          aria-label={playing ? "Pause preview" : "Play preview"}
          onClick={() => {
            const video = preview.current;
            if (!video) return;
            if (video.paused) void video.play().catch(() => {});
            else video.pause();
          }}
          className="absolute top-1/2 left-1/2 flex size-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/20 text-white shadow-[inset_0_0_0_1px_rgb(255_255_255/0.5)] backdrop-blur-sm"
        >
          {playing ? <PauseGlyph /> : <PlayGlyph />}
        </button>
        <span className="absolute bottom-2 left-2 flex h-[22px] items-center rounded-[6px] bg-[rgb(14_18_27/0.62)] px-1.5 font-mono text-[11px] text-white">
          {formatVideoTime(time)}
          {fill.duration ? ` / ${formatVideoTime(fill.duration)}` : ""}
        </span>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={onReplace}
        className="flex h-7 shrink-0 items-center justify-center rounded-[8px] bg-control px-3 text-xs leading-4 font-semibold text-text shadow-secondary hover:shadow-secondary-hover disabled:opacity-60"
      >
        {busy ? "Uploading…" : "Replace video"}
      </button>
      <Row>
        <span className="w-14 shrink-0 text-xs leading-4 text-text-2">Fit</span>
        <Seg
          className="flex-1"
          label="Video fit"
          value={fill.fit}
          options={FITS}
          onChange={(fit) => onChange({ ...fill, fit })}
        />
      </Row>
      <div className="flex shrink-0 items-center justify-between gap-2">
        <Switch label="Loop" checked={fill.loop} onChange={(loop) => onChange({ ...fill, loop })} />
        <Switch label="Muted" checked={fill.muted} onChange={(muted) => onChange({ ...fill, muted })} />
        <Switch label="Autoplay" checked={fill.autoplay} onChange={(autoplay) => onChange({ ...fill, autoplay })} />
      </div>
      <Row>
        <SelectField
          label="Playback speed"
          className="w-[96px] shrink-0"
          mono
          value={String(fill.speed)}
          options={
            SPEEDS.some((option) => option.value === String(fill.speed))
              ? SPEEDS
              : [...SPEEDS, { value: String(fill.speed), label: `${fill.speed}x` }]
          }
          onChange={(speed) => onChange({ ...fill, speed: Number(speed) })}
        />
        <TextField
          className="min-w-0 flex-1"
          label="Start"
          value={formatVideoTime(fill.start)}
          onCommit={(text) => {
            const start = parseVideoTime(text);
            if (start === null) return;
            onChange({ ...fill, start: fill.duration ? Math.min(start, Math.max(0, fill.duration - 0.1)) : start });
          }}
        />
      </Row>
      <div className="flex shrink-0 flex-col gap-1.5">
        <span className="text-xs leading-4 text-text-2">Poster</span>
        <Row>
          <button
            type="button"
            disabled={capturing}
            onClick={() => capture(preview.current?.currentTime ?? time)}
            className="flex h-7 min-w-0 flex-1 items-center justify-center rounded-[8px] bg-control px-2 text-xs leading-4 font-semibold text-text shadow-secondary hover:shadow-secondary-hover disabled:opacity-60"
          >
            <span className="truncate">{capturing ? "Capturing…" : "Set from current frame"}</span>
          </button>
          <TextField
            className="w-[84px] shrink-0"
            label="At"
            value={formatVideoTime(fill.frame ?? 0)}
            onCommit={(text) => {
              const at = parseVideoTime(text);
              if (at !== null) capture(fill.duration ? Math.min(at, fill.duration) : at);
            }}
          />
        </Row>
        <p className="text-xs leading-4 text-text-fade">
          Exports and thumbnails show the poster. MP4 or WebM, up to {MAX_VIDEO_BYTES / 1024 / 1024} MB.
        </p>
      </div>
    </>
  );
}

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex h-6 items-center gap-1.5 text-xs leading-4 text-text-2 hover:text-text"
    >
      <span
        className={cn(
          "relative h-4 w-7 shrink-0 rounded-full transition-colors",
          checked ? "bg-accent" : "bg-border-strong",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 size-3 rounded-full bg-white shadow-[0_1px_2px_rgb(14_18_27/0.2)] transition-[left]",
            checked ? "left-[14px]" : "left-0.5",
          )}
        />
      </span>
      {label}
    </button>
  );
}

function PlayGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
    </svg>
  );
}

function PauseGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}
