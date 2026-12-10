import {
  canvasLines,
  renderStyle as docRenderStyle,
  hasBlocks,
  mediaStack,
  type NodeData,
  needsProjection,
  nodeRuns,
  preserves3d,
  px,
  sanitizeSvg,
  shaderOverlayStyle,
  svgRootAttrs,
  type TextRun,
} from "@straye/doc";
import {
  type CSSProperties,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { EmbedLayer } from "../embeds/embed-layer";
import { MotionClock } from "../motion/motion-clock";
import { MotionPrototype, useAnimationTriggers } from "../motion/triggers";
import { type Peer, usePresenceValue } from "../presence";
import { ShaderLayer } from "../shaders/layer";
import { contains, type EditorStore, useChildIds, useEditor, useNode, useTokens, useViewField } from "../store";
import { VideoLayer } from "../video-fill/layer";
import { BoardPictures } from "./bitmaps";
import { BITMAP_BELOW_ZOOM, type BoardPlan, planBoards } from "./board-plan";
import { coverBoards, isCovered, setCovered, watchMotion } from "./cover";
import { type PaintedExtent, planExtent } from "./paints-outside";
import { TextEditor } from "./text-editor";

// Nodes render as real DOM: a div per frame, rectangle and text, the SVG's own markup for SVG nodes, each with its
// style map as inline style. What you see on the canvas is exactly what the HTML and JSX exports produce. The
// rules live in @straye/doc (render.ts), shared with the server's render page that MCP screenshots are taken from.

function renderStyle(node: NodeData): CSSProperties {
  const style = docRenderStyle(node) as CSSProperties;
  // An artboard that clips its content can skip drawing its layers while off screen: the browser keeps its box
  // (contain-intrinsic-size, from the model's size) and skips the rest. Only clipped ones: the paint containment it
  // brings would cut off anything hanging over the edge of an artboard that doesn't clip.
  if (node.parentId === null && node.type === "frame" && !node.hidden) {
    const overflow = node.styles.overflow;
    const width = px(node.styles.width);
    const height = px(node.styles.height);
    // A frame keeping its layers 3D never clips (transform.ts), so it never skips them either. A clipped artboard
    // with a camera still clips what comes toward it, so a layer with a large depth can't be culled while visible.
    if ((overflow === "hidden" || overflow === "clip") && !preserves3d(node) && width !== null && height !== null) {
      style.contentVisibility = "auto";
      style.containIntrinsicSize = `${width}px ${height}px`;
    }
  }
  return style;
}

export const NodeView = memo(function NodeView({ id }: { id: string }) {
  const store = useEditor();
  const node = useNode(id);
  const childIds = useChildIds(id);
  const editing = useViewField("editingText", (editingText) => editingText === id);
  const tokens = useTokens();
  const tokenVars = useMemo(() => {
    if (!node?.themeMode) return null;
    const out: Record<string, string> = {};
    for (const token of tokens) out[`--${token.name}`] = node.themeMode === "dark" ? token.dark : token.light;
    return out;
  }, [node?.themeMode, tokens]);
  const ref = useRef<HTMLElement | null>(null);

  const register = useCallback(
    (element: HTMLElement | null) => {
      if (element) {
        ref.current = element;
        store.elements.set(id, element);
        // An artboard covered while its element was swapped for another (cover.ts).
        if (isCovered(store, id)) setCovered(store, id, true);
        return;
      }
      if (store.elements.get(id) === ref.current) store.elements.delete(id);
      ref.current = null;
    },
    [store, id],
  );

  // Its animations' triggers and off-screen pause (motion/triggers.ts).
  useAnimationTriggers(ref, node?.animation, useContext(MotionPrototype));

  if (!node) return null;
  const style = renderStyle(node);
  if (tokenVars) Object.assign(style, tokenVars);

  if (node.type === "svg" && node.boolean) {
    // A boolean group draws its result. Its children are laid out (so they can be picked, hovered and outlined
    // when selected) but never seen; they sit in their own space, which starts at the result box's offset.
    return (
      <div ref={register} data-node-id={id} className="straye-svg" style={style}>
        <ResultSvg markup={node.svg ?? ""} />
        <div
          data-boolean-operands=""
          style={{ position: "absolute", left: -node.boolean.x, top: -node.boolean.y, width: 0, height: 0, opacity: 0 }}
        >
          {childIds.map((child) => (
            <NodeView key={child} id={child} />
          ))}
        </div>
      </div>
    );
  }

  if (node.type === "svg") {
    return (
      <div
        ref={register}
        data-node-id={id}
        className="straye-svg"
        style={style}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized SVG markup from the document.
        dangerouslySetInnerHTML={{ __html: sanitizeSvg(node.svg ?? "") }}
      />
    );
  }

  if (node.type === "text") {
    if (editing) return <TextEditor id={id} node={node} style={style} register={register} />;
    return (
      <div ref={register} data-node-id={id} style={style}>
        {node.text ? <Runs runs={nodeRuns(node)} /> : "​"}
      </div>
    );
  }

  return (
    <div ref={register} data-node-id={id} style={style}>
      {(node.shader || node.video) && !preserves3d(node) && <FillLayers node={node} />}
      {node.embed && !preserves3d(node) && <EmbedLayer node={node} />}
      {childIds.map((child) => (
        <NodeView key={child} id={child} />
      ))}
    </div>
  );
});

/**
 * A text layer's words: a span per run with formatting of its own (@straye/doc rich-text.ts), bare text otherwise.
 * Links are spans that carry their link; nothing on the canvas navigates (present mode follows them).
 */
function Runs({ runs }: { runs: TextRun[] }) {
  // Text holding lists: a row per paragraph, its marker drawn as text (@straye/doc canvasLines).
  if (hasBlocks(runs))
    return (
      <>
        {canvasLines(runs).map(({ line, marker, style, markerStyle, contentStyle }, i) => (
          <div key={i} data-line="" style={style as CSSProperties}>
            {marker !== null && (
              <span data-marker="" style={markerStyle as CSSProperties}>
                {marker}
              </span>
            )}
            <div data-content="" style={contentStyle as CSSProperties}>
              {line.runs.length ? <Runs runs={line.runs} /> : "\u200b"}
              {/* A soft break ending the paragraph: its empty last line shows. */}
              {line.runs[line.runs.length - 1]?.text.endsWith("\n") && "\u200b"}
            </div>
          </div>
        ))}
      </>
    );
  return (
    <>
      {runs.map((run, i) =>
        run.styles || run.link ? (
          <span
            key={i}
            data-run=""
            data-link={run.link ? JSON.stringify(run.link) : undefined}
            style={run.styles as CSSProperties}
          >
            {run.text}
          </span>
        ) : (
          <Fragment key={i}>{run.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * An SVG's markup as a direct child <svg> (the canvas styles `.straye-svg > svg`), next to React-managed siblings:
 * the root's attributes are copied on from the markup and its content set as HTML.
 */
function ResultSvg({ markup }: { markup: string }) {
  const ref = useRef<SVGSVGElement | null>(null);
  const clean = sanitizeSvg(markup);
  const open = /<svg\b[^>]*>/i.exec(clean);
  const inner = open ? clean.slice(open.index + open[0].length).replace(/<\/svg>\s*$/i, "") : "";
  const attrs = svgRootAttrs(clean);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    for (const name of element.getAttributeNames()) if (!(name in attrs)) element.removeAttribute(name);
    for (const [name, value] of Object.entries(attrs)) {
      if (name === "xmlns" || name.startsWith("on")) continue;
      if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    }
  });
  // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized SVG markup from the document.
  return <svg ref={ref} dangerouslySetInnerHTML={{ __html: inner }} />;
}

/**
 * A node's shader and video layers in their places in the fill stack, bottom first, each with the overlay of the CSS
 * fills stacked over it (@straye/doc fills.ts). Later siblings paint over earlier ones at the same z-index.
 */
function FillLayers({ node }: { node: NodeData }) {
  return (
    <>
      {mediaStack(node).layers.map(({ kind, overlay }) =>
        kind === "shader" ? (
          <ShaderLayer key="shader" node={node} overlay={overlay} />
        ) : (
          <Fragment key="video">
            <VideoLayer node={node} />
            {overlay && <div data-video-overlay aria-hidden style={shaderOverlayStyle(overlay) as CSSProperties} />}
          </Fragment>
        ),
      )}
    </>
  );
}

/** Every top-level node of the current page in view, inside the transformed world layer (board-plan.ts). */
export const PageNodes = memo(function PageNodes({ pageId }: { pageId: string }) {
  const ids = useChildIds(null, pageId);
  const plan = useBoardPlan(ids);
  const store = useEditor();
  // A covered artboard keeps its layers mounted but skips laying them out and drawing them, under its picture.
  useLayoutEffect(() => coverBoards(store, plan.covered.keys()), [plan, store]);
  useEffect(() => () => coverBoards(store, []), [store]);
  return (
    <>
      <MotionClock />
      {ids.map((id) => {
        if (plan.live.has(id)) {
          const cover = plan.covered.get(id);
          // The same shape covered or not, so covering one never remounts its layers.
          return (
            <Fragment key={id}>
              <NodeView id={id} />
              {cover && <BoardPicture id={id} url={cover} />}
            </Fragment>
          );
        }
        const picture = plan.pictures.get(id);
        if (picture) return <BoardPicture key={id} id={id} url={picture} />;
        return plan.placeholders.has(id) ? <BoardPlaceholder key={id} id={id} /> : null;
      })}
    </>
  );
});

/**
 * An artboard drawn from its picture at low zoom. The pointer going over it brings the live layers back (so a click
 * picks a layer inside, as it always has), and it stays live until the pointer is over another picture.
 */
function BoardPicture({ id, url }: { id: string; url: string }) {
  const store = useEditor();
  const box = store.rect(id);
  if (!box) return null;
  return (
    <img
      alt=""
      src={url}
      draggable={false}
      data-board-picture={id}
      onPointerEnter={() => wakeBoard(store, id)}
      style={{ position: "absolute", left: box.x, top: box.y, width: box.width, height: box.height, maxWidth: "none" }}
    />
  );
}

/** An artboard at low zoom whose picture isn't drawn yet: its box and fill, the way it reads from far away. */
function BoardPlaceholder({ id }: { id: string }) {
  const store = useEditor();
  const node = useNode(id);
  const box = store.rect(id);
  if (!box || !node) return null;
  const { background, backgroundColor, borderRadius } = node.styles;
  return (
    <div
      data-board-placeholder={id}
      onPointerEnter={() => wakeBoard(store, id)}
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        background: background ?? backgroundColor ?? "#ffffff",
        borderRadius,
      }}
    />
  );
}

const pictureSets = new WeakMap<EditorStore, { pictures: BoardPictures; users: number }>();
const woken = new WeakMap<EditorStore, string>();

/**
 * The store's artboard pictures, shared by the canvases showing it. Let go one tick after the last of them unmounts
 * (a remount, such as StrictMode's, keeps them): its listeners come off and the picture URLs are revoked.
 */
function usePictures(store: EditorStore): BoardPictures {
  let set = pictureSets.get(store);
  if (!set) {
    set = { pictures: new BoardPictures(store), users: 0 };
    pictureSets.set(store, set);
  }
  const { pictures } = set;
  useEffect(() => {
    const entry = pictureSets.get(store);
    if (entry?.pictures !== pictures) return;
    entry.users += 1;
    return () => {
      entry.users -= 1;
      setTimeout(() => {
        if (entry.users > 0 || pictureSets.get(store) !== entry) return;
        pictureSets.delete(store);
        entry.pictures.dispose();
      }, 0);
    };
  }, [store, pictures]);
  return pictures;
}

function wakeBoard(store: EditorStore, id: string) {
  if (woken.get(store) === id) return;
  woken.set(store, id);
  store.mountsChanged();
}

const NO_PEERS: Peer[] = [];

/** Which top-level nodes are live, drawn from a picture, or left out, following the camera (board-plan.ts). */
function useBoardPlan(ids: string[]): BoardPlan {
  const store = useEditor();
  // Selections and work only: the same array while other people's pointers move, so a cursor gliding over the canvas
  // doesn't read the plan again every frame. Which artboards are under those pointers is read on its own, as a key.
  const work = usePresenceValue((presence) => presence.work, NO_PEERS);
  const underCursors = usePresenceValue(
    (presence) => boardsUnderCursors(store, presence.peers, ids, store.view.pageId),
    "",
  );
  const pictures = usePictures(store);
  /**
   * Whether the camera is moving or a page has just opened: someone else's artboards are drawn from their pictures
   * meanwhile (board-plan.ts).
   */
  const moving = useRef<() => boolean>(() => false);
  const previous = useRef<BoardPlan | null>(null);
  const stillCache = useRef(new Map<string, { version: number; still: boolean }>());
  const extentCache = useRef(new Map<string, { version: string; extent: PaintedExtent }>());
  // Reads the plan again once the DOM has caught up, for artboards held back on a box it couldn't give yet.
  const wake = useMemo(() => () => store.mountsChanged(), [store]);
  const subscribe = useCallback(
    (listener: () => void) => {
      const motion = watchMotion(store, listener);
      moving.current = motion.moving;
      const offs = [
        motion.off,
        store.subscribeField("selection", listener),
        store.subscribeField("editingText", listener),
        store.subscribeField("pathEdit", listener),
        store.subscribeField("gradientEdit", listener),
        store.subscribeField("meshEdit", listener),
        store.subscribeField("docTick", listener),
        // Pictures are drawn per preview mode: switching it draws them again (bitmaps.ts key).
        store.subscribeField("preview", listener),
        // Fonts and images that change sizes: boxes are read again, and with them where artboards paint.
        store.subscribeField("layoutTick", listener),
        store.subscribeMounts(listener),
        pictures.subscribe(listener),
      ];
      return () => {
        moving.current = () => false;
        for (const off of offs) off();
      };
    },
    [store, pictures],
  );
  const read = () => {
    const view = store.view;
    const active = new Set(store.pinnedRoots());
    const root = (id: string | null | undefined) => (id && store.node(id) ? store.layout.rootOf(id) : null);
    for (const id of view.selection) {
      const r = root(id);
      if (r) active.add(r);
    }
    for (const id of [view.editingText, view.pathEdit?.id, view.gradientEdit?.id, view.meshEdit, woken.get(store)]) {
      const r = root(id);
      if (r) active.add(r);
    }
    // Collaborators' and agents' selections and work keep their artboards live; so does a cursor over one.
    const others = new Set<string>(underCursors ? underCursors.split(" ") : []);
    for (const peer of work) {
      if (peer.state.page !== undefined && peer.state.page !== view.pageId) continue;
      for (const id of [...(peer.state.selection ?? []), ...(peer.state.working?.nodeIds ?? [])]) {
        const r = root(id);
        if (r) others.add(r);
      }
    }
    const extentOf = (id: string): PaintedExtent | null => {
      // Its content, and every box on the canvas (tokens, fonts, the preview drop them all).
      const version = `${store.layout.version(id)}:${store.layout.geometry}`;
      const known = extentCache.current.get(id);
      if (known?.version === version) return known.extent;
      // Live whatever the camera: not walked while it is being worked on, which would measure its layers every frame.
      if (active.has(id) || others.has(id)) {
        const box = store.rect(id);
        return known ? known.extent : box && { box, spills: false };
      }
      const fresh = store.layout.fresh(id);
      // Only boxes the store holds while the DOM lags the doc or the camera (paints-outside.ts planExtent).
      const extent = planExtent(store, id, wake);
      // Not kept while unknown (it is mounted to be measured) or until the DOM has caught up.
      if (extent && fresh) extentCache.current.set(id, { version, extent });
      return extent;
    };
    const plan = planBoards({
      ids,
      camera: view.camera,
      viewport: store.viewportSize,
      // Culled by where it paints, layers hanging outside it included (paints-outside.ts).
      boxOf: (id) => extentOf(id)?.box ?? null,
      active,
      others,
      moving: moving.current(),
      lastPictureOf: (id) => pictures.last(id),
      pictureOf: (id) => pictures.current(id),
      still: (id) => {
        // A picture is the artboard's box alone: one with layers hanging outside it, or not yet known, stays live.
        const extent = extentOf(id);
        if (!extent || extent.spills) return false;
        const version = store.layout.version(id);
        const known = stillCache.current.get(id);
        if (known?.version === version) return known.still;
        const still = !hasMedia(store, id);
        stillCache.current.set(id, { version, still });
        return still;
      },
      previous: previous.current,
    });
    previous.current = plan;
    return plan;
  };
  const plan = useSyncExternalStore(subscribe, read, read);
  // At low zoom, artboards that could be pictures get one drawn while the browser is idle: placeholders first.
  useEffect(() => {
    if (store.view.camera.zoom >= BITMAP_BELOW_ZOOM) return;
    for (const id of plan.placeholders) pictures.request(id);
    for (const id of plan.live) pictures.request(id);
  });
  return plan;
}

/** The top-level nodes other people's pointers are over on this page, as a key ("" for none). */
function boardsUnderCursors(store: EditorStore, peers: readonly Peer[], ids: readonly string[], pageId: string | null) {
  let key = "";
  for (const peer of peers) {
    const cursor = peer.state.cursor;
    if (!cursor || (peer.state.page !== undefined && peer.state.page !== pageId)) continue;
    for (const id of ids) {
      const box = store.rect(id);
      if (box && contains(box, cursor)) key += key ? ` ${id}` : id;
    }
  }
  return key;
}

/**
 * Whether an artboard holds a shader or video fill, an embed or an animated layer, which move, or a layer drawn in 3D
 * (or through transform CSS the fields can't say), which a picture flattens: never drawn as a picture.
 */
function hasMedia(store: EditorStore, id: string): boolean {
  const stack = [id];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const node = store.node(next);
    if (node?.shader || node?.video || node?.embed || node?.animation?.length || needsProjection(node)) return true;
    for (const child of store.childIds(next)) stack.push(child);
  }
  return false;
}
