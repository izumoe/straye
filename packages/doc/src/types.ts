import type { Animation } from "./animation";
import type { Embed } from "./embed";
import type { IconRef } from "./icon";
import type { FlowStart, Interaction, Presentation, ScrollBehavior } from "./prototype-model";
import type { TextRun } from "./rich-text";
import type { Semantics } from "./semantics";
import type { PageSeo } from "./seo";
import type { ShaderFill } from "./shader";
import type { Scene3d, Transform } from "./transform";
import type { VectorNetwork } from "./vector-network";
import type { VideoFill } from "./video";

// The shape of a Straye file, as plain values. The Yjs doc stores the same fields (see doc.ts); these are
// what reads hand back, so callers never touch Yjs types.

export type NodeType = "frame" | "rectangle" | "text" | "svg" | "shape";

/** A CSS property map in camelCase, rendered as inline style. Values are always strings ("24px", "1", "#fff"). */
export type Styles = Record<string, string>;

/** What callers may pass when writing styles: numbers become px (or stay unitless), null or "" removes. */
export type StyleInput = Record<string, string | number | null | undefined>;

export type NodeData = {
  id: string;
  type: NodeType;
  /** Null for top-level nodes. A top-level frame is an artboard. */
  parentId: string | null;
  pageId: string;
  /** Fractional index among siblings. Sort with plain string comparison, then by id. */
  index: string;
  name: string;
  styles: Styles;
  /** Text nodes only: the words, as plain text. */
  text?: string;
  /**
   * Text nodes with formatting inside (rich-text.ts): the words as runs, each with its own styles over the layer's and
   * inline links. Absent for plain text. Joined, the runs' text is always `text`.
   */
  runs?: TextRun[];
  /** SVG nodes only: the element's markup. */
  svg?: string;
  /** Editable graph representation backing vector-network SVG nodes. */
  vector?: VectorNetwork;
  /** Text layers: name of a linked reusable text style in `textStylesMap`. */
  textStyle?: string;
  locked: boolean;
  hidden: boolean;
  /** How a placed child follows its frame when the frame is resized (Figma-style constraints). */
  constraints?: Constraints;
  /** Layout guides drawn over a frame: columns, rows or a square grid. */
  guides?: LayoutGuide[];
  /** Export settings: what Export makes of this layer, one file per setting. */
  exports?: ExportSetting[];
  /** A main component (see components.ts). */
  component?: ComponentDef;
  /** A component set, holding a component's variants. */
  componentSet?: ComponentSetDef;
  /** An instance of a component. Reads give instances their main's layers as children, with virtual ids. */
  instance?: InstanceData;
  /**
   * Read only, on layers inside an instance: the instance whose overrides store this layer's changes (the outermost
   * one), the key they are stored under, and the main's layer this one draws.
   */
  source?: { instanceId: string; key: string; mainId: string; breakpoint?: boolean };
  /**
   * A breakpoint: a top-level frame drawing another top-level frame (its base design) at its own width, with
   * overrides stored like an instance's (breakpoints.ts). Reads give it the base's layers under virtual ids.
   */
  breakpoint?: BreakpointData;
  /** On a page design and its breakpoints: the narrowest screen width its layout is for (breakpoints.ts). */
  breakpointFrom?: number;
  /** A frame in a main component that instances can fill with their own layers (components.ts, slots). */
  slot?: SlotDef;
  /**
   * On a layer an instance placed in one of its slots: the slot's key in the instance (the main's slot id, joined
   * through nested instances like override keys). Stored with parentId the instance; reads give the slot as parent.
   */
  slotOf?: string;
  /** SVG nodes only: a live boolean group, whose children are its operands and whose `svg` is the result. */
  boolean?: BooleanGroup;
  /** A shader drawn behind the node's content, over its other fills (frames and rectangles; see shader.ts). */
  shader?: ShaderFill;
  /** A video drawn behind the node's content, over its other fills and any shader (frames and rectangles; video.ts). */
  video?: VideoFill;
  /** A runtime graphic (a Rive file) drawn behind the node's content, over its fills (frames and rectangles; embed.ts). */
  embed?: Embed;
  /** SVG nodes inserted from the icon library: where they came from (icon.ts). */
  icon?: IconRef;
  /** What the layer is in HTML: its tag and attributes (semantics.ts). Code uses it; the canvas draws a box. */
  semantics?: Semantics;
  /** Top-level frames (pages): their head, for search engines and link previews (seo.ts). */
  seo?: PageSeo;
  /** The layer's turn, tilt, depth, origin, backface and flips (transform.ts), compiled to CSS when it renders. */
  transform?: Transform;
  /** Frames: the camera for the layers inside, and whether they share one 3D space (transform.ts). */
  scene3d?: Scene3d;
  /** Frames: override token resolution mode for this frame and its descendants. */
  themeMode?: ThemeMode;
  /**
   * CSS animations the layer plays (animation.ts), by shared keyframes or preset name. On an instance's root, its own
   * list replaces its main's, and an empty one takes the main's off.
   */
  animation?: Animation[];
} & PrototypeFields;

/** Prototyping (prototype-model.ts): what the layer does when presented, and how its frame is shown. */
export type PrototypeFields = {
  interactions?: Interaction[];
  scroll?: ScrollBehavior;
  flowStart?: FlowStart;
  presentation?: Presentation;
};

export const BOOLEAN_OPS = ["union", "subtract", "intersect", "exclude"] as const;
export type BooleanOp = (typeof BOOLEAN_OPS)[number];

/**
 * A boolean group's operation, and where its result's box sat in its children's space when it was last worked out
 * (x, y, w, h). Children keep their own coordinates while the result's box follows what they draw, so moving one
 * never rewrites the others.
 */
export type BooleanGroup = { op: BooleanOp; x: number; y: number; w: number; h: number };

/**
 * One export setting. size is a multiplier ("2x"), a width or height in px ("512w", "512h"), or the
 * shortest side ("720p"). suffix is added to the file name (absent: a suffix made from the size; empty: none).
 */
export type ExportSetting = { scale: string; format: "png" | "jpg" | "webp" | "svg" | "pdf"; suffix?: string };

/** start is left (or top), end is right (or bottom), both stretches with the frame, scale keeps proportions. */
export type Constraint = "start" | "end" | "both" | "center" | "scale";
export type Constraints = { horizontal: Constraint; vertical: Constraint };

export type LayoutGuide = {
  kind: "columns" | "rows" | "grid";
  /** Columns or rows; ignored for a grid. */
  count: number;
  /** Gap between tracks. */
  gap: number;
  /** Space from the frame's edges to the first and last track (stretch and start or end placement). */
  margin: number;
  /** A fixed track width (start, center or end placement), or the grid's cell size. */
  size: number;
  placement: "stretch" | "start" | "center" | "end";
  /** CSS colour; guides draw translucent in it. */
  color: string;
  hidden?: boolean;
};

/**
 * A page. icon: the pages list's glyph (page-meta.ts PAGE_ICONS), absent for the plain page; divider: a line under
 * it in the pages list; cover: the id of a layer on it the file's card draws instead of the first page.
 */
export type Page = {
  id: string;
  name: string;
  background: string;
  icon?: string;
  divider?: boolean;
  cover?: string;
};

export const TOKEN_TYPES = [
  "color",
  "radius",
  "spacing",
  "container",
  "breakpoint",
  "fontFamily",
  "fontWeight",
  "fontSize",
  "lineHeight",
  "letterSpacing",
  "opacity",
] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];

/** A token is a CSS custom property with a value for each theme. `name` has no leading dashes: "color-accent". */
export type Token = { name: string; type: TokenType; light: string; dark: string; description: string };

export type ThemeMode = "light" | "dark";

export const TEXT_STYLE_PROPS = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "textTransform",
  "fontFeatureSettings",
  "fontVariationSettings",
] as const;

export type TextStyleDef = { name: string; styles: Styles };

/** A node to create, with its subtree. Produced by the HTML parser and by the editor's tools. */
export type NodeSpec = {
  type: NodeType;
  name?: string;
  styles?: StyleInput;
  text?: string;
  /** Formatted text (rich-text.ts); when set, it is the text and `text` is ignored. */
  runs?: TextRun[];
  svg?: string;
  vector?: VectorNetwork;
  textStyle?: string;
  locked?: boolean;
  hidden?: boolean;
  constraints?: Constraints;
  guides?: LayoutGuide[];
  themeMode?: ThemeMode;
  exports?: ExportSetting[];
  component?: ComponentDef;
  componentSet?: ComponentSetDef;
  /**
   * An instance of a component. When the component can't be found where the spec lands, the spec makes a plain
   * frame instead, styled with `resolvedStyles` and holding `children` (the instance's layers as they looked).
   */
  instance?: {
    componentId: string;
    overrides?: Record<string, Override>;
    resolvedStyles?: StyleInput;
    /** The shader it drew, for that plain frame. `shader` holds only one the instance set over its main's. */
    resolvedShader?: ShaderFill;
    /** The instance took its main's shader off its root. */
    noShader?: boolean;
    /** The video it drew, for that plain frame. `video` holds only one the instance set over its main's. */
    resolvedVideo?: VideoFill;
    /** The transform and camera it drew, for that plain frame (transform.ts). */
    resolvedTransform?: Transform;
    resolvedScene3d?: Scene3d;
    /** The animations it played, for that plain frame (animation.ts). */
    resolvedAnimation?: Animation[];
    /** The instance took its main's video off its root. */
    noVideo?: boolean;
    /** The embed it drew, for that plain frame. `embed` holds only one the instance set over its main's. */
    resolvedEmbed?: Embed;
    /** The instance took its main's embed off its root. */
    noEmbed?: boolean;
    /** What the instance placed in its slots, by slot key. */
    slots?: Record<string, NodeSpec[]>;
  };
  slot?: SlotDef;
  /** A breakpoint of aseId; when the base isn't where the spec lands, a plain frame holding children. */
  breakpoint?: { baseId: string; overrides?: Record<string, Override>; resolvedStyles?: StyleInput };
  breakpointFrom?: number;
  /** The id the node had where it was copied from, so component properties can follow their layers. */
  sourceId?: string;
  /** Moves this existing node here instead of creating one (detach keeps an instance's slot content this way). */
  moveId?: string;
  boolean?: BooleanGroup;
  shader?: ShaderFill;
  video?: VideoFill;
  embed?: Embed;
  icon?: IconRef;
  semantics?: Semantics;
  seo?: PageSeo;
  transform?: Transform;
  scene3d?: Scene3d;
  animation?: Animation[];
  children?: NodeSpec[];
} & PrototypeFields;

/** Where new or moved nodes go: under a parent (or at the top of a page), before the child at `index`. */
export type Placement = { parentId: string | null; pageId?: string; index?: number };

// ---- Components (see components.ts) ----

/**
 * What a component lets its instances set, beyond plain overrides: a layer's visibility (boolean), a text layer's
 * words (text) or which component a nested instance shows (instance). Each drives one or more of the main's layers,
 * named by id; an instance's value is stored as the matching override on those layers.
 */
export type ComponentPropertyType = "boolean" | "text" | "instance";
export type ComponentProperty = { id: string; name: string; type: ComponentPropertyType; targets: string[] };

/** A main component: a frame whose subtree every instance of it draws. */
export type ComponentDef = {
  description?: string;
  properties?: ComponentProperty[];
  /** A variant in a component set: its value for each of the set's variant properties ("Size": "Large"). */
  variant?: Record<string, string>;
};

/**
 * A slot: a frame in a main whose children are only a default. Each instance can put its own layers there instead,
 * which it owns (stored on the instance) and which stay put when the main changes. `name` is its prop in code.
 */
export type SlotDef = { name: string };

/** A component set: the frame holding a component's variants, its direct children. */
export type ComponentSetDef = { description?: string };

/**
 * One layer's changes in an instance. A style set to "" removes the main's value. `swap` (nested instances only)
 * shows another component in place of the main's.
 */
export type Override = {
  styles?: Styles;
  text?: string;
  /** Formatted text in this instance (rich-text.ts), stored with `text` holding the same words as plain text. */
  runs?: TextRun[];
  hidden?: boolean;
  name?: string;
  svg?: string;
  swap?: string;
  /** The layer's shader fill in this instance; false takes the main's off. */
  shader?: ShaderFill | false;
  /** The layer's video fill in this instance (another clip, poster, start or speed); false takes the main's off. */
  video?: VideoFill | false;
  /** The layer's embed in this instance (another file, artboard or starting inputs); false takes the main's off. */
  embed?: Embed | false;
  /** The layer's HTML in this instance: a heading level, a link's href, an image's alt (semantics.ts). */
  semantics?: Semantics;
  /** Transform fields this instance sets over the main's, one by one (a default value undoes the main's). */
  transform?: Transform;
  /** Camera fields this instance sets over the main's frame, one by one. */
  scene3d?: Scene3d;
  /** The layer's animations in this instance, replacing the main's whole list; an empty list plays none. */
  animation?: Animation[];
};

/**
 * An instance: a frame drawing a main component's subtree live. `componentId` is a component ref: the main's node id
 * in this file, or "<libraryFileId>:<nodeId>" for a component from a library. Overrides are keyed by the main's
 * node ids, joined with ";" through nested instances ("<nestedInstanceId>;<nodeId>"), so they survive edits to the
 * main.
 */
export type InstanceData = {
  componentId: string;
  overrides: Record<string, Override>;
  /** Read only: the main can't be found (deleted, or a library this file no longer has). */
  missing?: boolean;
  /** Read only: an instance inside another instance's subtree, drawn from the outer one's main. */
  nested?: boolean;
  /**
   * The instance took its main's shader fill off its root (stored as shader false). A shader of the instance's own
   * (its `shader` field) replaces the main's.
   */
  noShader?: boolean;
  /** The instance took its main's video fill off its root (stored as video false), like noShader. */
  noVideo?: boolean;
  /** The instance took its main's embed off its root (stored as embed false), like noShader. */
  noEmbed?: boolean;
};

/**
 * A breakpoint's link to its base design. overrides are keyed by the base's layer ids, like an instance's;
 * the breakpoint's own style map holds its width, its place on the canvas and its overrides of the base's root.
 */
export type BreakpointData = {
  baseId: string;
  overrides: Record<string, Override>;
  /** Read only: the base was deleted or is no longer a frame. */
  missing?: boolean;
};

/**
 * A library as a file keeps it: a published version of another file's components, copied in whole so instances of
 * them render offline and only change when the file accepts an update.
 */
export type LibraryCopy = {
  fileId: string;
  name: string;
  version: number;
  publishedAt: number;
  /** Every main and component set in the library, and everything under them, as stored there. */
  nodes: NodeData[];
  tokens: Token[];
};

/** A component as the Assets panel lists it. `ref` is what an instance's componentId holds. */
export type ComponentInfo = {
  ref: string;
  id: string;
  name: string;
  description: string;
  pageId: string;
  /** The component set holding it, for variants. */
  setId: string | null;
  setName: string | null;
  variant: Record<string, string> | null;
  /** The library file it comes from, or null for this file's own. */
  library: string | null;
};
