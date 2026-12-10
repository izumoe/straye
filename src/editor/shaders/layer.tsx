import {
  fillImageUrl,
  type NodeData,
  resolveTokenRefs,
  SHADER_LAYER_STYLE,
  type Styles,
  shaderDraw,
  shaderOverlayStyle,
  type ThemeMode,
} from "@straye/doc";
import { type CSSProperties, useEffect, useMemo, useRef } from "react";
import { useEditor, useTokens, useView } from "../store";
import { useShaderLibrary } from "./library";
import { useProcessedImage } from "./process";
import { shaderPlayer } from "./scheduler";

// A node's shader fill on the canvas: a canvas at the back of the node (z-index -1 in the node's isolated stacking
// context, so above its background and below its children), drawn by the shared player.

/** Resolves var(--token) for the node's effective theme (nearest ancestor/self `themeMode` or canvas preview). */
export function useTokenResolver(node?: NodeData): (css: string) => string {
  const store = useEditor();
  const tokens = useTokens();
  const preview = useView((view) => view.preview);
  let mode: ThemeMode = preview;
  let cur: NodeData | undefined = node;
  while (cur) {
    if (cur.themeMode) {
      mode = cur.themeMode;
      break;
    }
    cur = cur.parentId ? store.node(cur.parentId) : undefined;
  }
  return useMemo(() => {
    const declarations: Record<string, string> = {};
    for (const token of tokens) declarations[`--${token.name}`] = mode === "dark" ? token.dark : token.light;
    return (css: string) => resolveTokenRefs(css, declarations);
  }, [tokens, mode]);
}

/** The shader's canvas, then the overlay of the fills stacked over it in the fill stack (from mediaStack). */
export function ShaderLayer({ node, overlay = null }: { node: NodeData; overlay?: Styles | null }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const handle = useRef<ReturnType<typeof shaderPlayer.mount> | null>(null);
  const resolve = useTokenResolver(node);
  const image = fillImageUrl(node.styles);
  useProcessedImage(node);
  // The library loads with the first shader fill on the page; until then the layer stays blank.
  const ready = useShaderLibrary(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: ready brings the shader definitions shaderDraw reads.
  const draw = useMemo(
    () => (node.shader ? shaderDraw(node.shader, resolve, image) : null),
    [node.shader, resolve, image, ready],
  );

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const mounted = shaderPlayer.mount(element, node.id);
    handle.current = mounted;
    return () => {
      mounted.dispose();
      handle.current = null;
    };
  }, [node.id]);

  useEffect(() => {
    handle.current?.update(draw);
  }, [draw]);

  // Fills stacked above the shader draw on an overlay over it (later in the tree, so painted over the canvas).
  const above = overlay;
  return (
    <>
      <canvas ref={canvas} data-shader-layer aria-hidden style={SHADER_LAYER_STYLE as CSSProperties} />
      {above && <div data-shader-overlay aria-hidden style={shaderOverlayStyle(above) as CSSProperties} />}
    </>
  );
}
