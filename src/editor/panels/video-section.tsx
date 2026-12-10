import { useToast } from "@straye/ui";
import { useRef, useState } from "react";
import { download } from "../export";
import { formatDuration, parseDuration } from "../export-sizes";
import type { EditorStore } from "../store";
import type { VideoFormat } from "../video";
import { Row, Section, Seg, SelectField, TextField } from "./controls";
import { describeError } from "./export-section";
import { useSelection } from "./use-selection";

// Video (09 Shaders, "Section / Video (recording)"): MP4 or WebM, duration, size and frame
// rate, then Record. Recording shows its progress and can be cancelled.

const SIZES = ["0.5x", "1x", "2x", "720p", "1080p", "1440p", "2160p"].map((value) => ({ value, label: value }));
const RATES = [24, 30, 60].map((value) => ({ value: String(value), label: `${value} fps` }));

/** What MP4 frames are drawn over: the page's own colour, else the canvas colour the page shows. */
export function pageBackground(store: EditorStore): string {
  const page = store.pages().find((candidate) => candidate.id === store.view.pageId);
  if (page?.background) return page.background;
  const canvas = getComputedStyle(document.documentElement).getPropertyValue("--color-canvas").trim();
  return canvas || "#F4F4F5";
}

export function VideoSection() {
  const { store, nodes } = useSelection();
  const toast = useToast();
  const [format, setFormat] = useState<VideoFormat>("mp4");
  const [duration, setDuration] = useState(10);
  const [size, setSize] = useState("1x");
  const [fps, setFps] = useState("30");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  if (nodes.length !== 1) return null;
  const node = nodes[0];
  if (!node) return null;

  const record = async () => {
    const controller = new AbortController();
    abort.current = controller;
    setProgress({ done: 0, total: 1 });
    try {
      const { recordVideo } = await import("../video");
      controller.signal.throwIfAborted();
      const result = await recordVideo(store, node.id, {
        format,
        duration,
        fps: Number(fps),
        size,
        background: pageBackground(store),
        signal: controller.signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      const base = node.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Video";
      download(result.blob, `${base}.${format}`);
      toast("Exported 1 file to Downloads");
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        toast(describeError(error), { tone: "error" });
    } finally {
      abort.current = null;
      setProgress(null);
    }
  };

  const percent = progress ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <Section title="Video" action={<span className="text-xs leading-4 text-text-2">Max 60 fps</span>}>
      <Seg
        label="Video format"
        value={format}
        options={[
          { value: "mp4", label: "MP4" },
          { value: "webm", label: "WebM" },
        ]}
        onChange={setFormat}
        disabled={!!progress}
      />
      <p className="text-xs leading-4 text-text-fade">MP4 plays anywhere. WebM keeps transparency.</p>
      <Row>
        <TextField
          className="min-w-0 flex-1"
          label="Duration"
          mono
          value={formatDuration(duration)}
          disabled={!!progress}
          onCommit={(text) => {
            const seconds = parseDuration(text);
            if (seconds) setDuration(seconds);
          }}
        />
        <SelectField
          label="Video size"
          className="w-[84px] shrink-0"
          mono
          value={size}
          options={SIZES}
          disabled={!!progress}
          onChange={setSize}
        />
      </Row>
      <Seg label="Frame rate" value={fps} options={RATES} onChange={setFps} disabled={!!progress} />
      {progress ? (
        <div className="flex h-[30px] items-center gap-2 rounded-[9px] bg-field pr-1 pl-2.5">
          <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
            <div className="flex justify-between text-xs leading-[14px]">
              <span className="truncate text-text">
                Frame {progress.done} of {progress.total}
              </span>
              <span className="font-mono text-[11px] text-text-2">{percent}%</span>
            </div>
            <div className="h-[3px] rounded-full bg-border-strong" role="progressbar" aria-valuenow={percent}>
              <div className="h-[3px] rounded-full bg-accent" style={{ width: `${percent}%` }} />
            </div>
          </div>
          <button
            type="button"
            onClick={() => abort.current?.abort()}
            className="flex h-[22px] items-center rounded-[6px] bg-card px-2 text-xs leading-4 text-text shadow-[0_0_0_1px_var(--color-line-soft)]"
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void record()}
          className="flex h-[30px] min-w-0 items-center justify-center rounded-[9px] bg-control px-3 text-[12.5px] leading-4 font-semibold text-text shadow-secondary hover:shadow-secondary-hover"
        >
          <span className="truncate">Record {node.name}</span>
        </button>
      )}
    </Section>
  );
}
