// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "~/lib/api";
import type { FileView } from "./file-actions";
import { ITEM_TYPE } from "./file-drag";
import { useFileSelection } from "./file-selection";
import { FileCard, FileRow } from "./file-views";

const mocks = vi.hoisted(() => ({ open: vi.fn(), role: "editor", notify: vi.fn(), move: vi.fn() }));
vi.mock("./file-actions", () => ({ useFileActions: () => ({ open: mocks.open }) }));
vi.mock("../signed-in", () => ({
  useMe: () => ({ role: mocks.role }),
  canEdit: (me: { role: string }) => me.role !== "viewer",
}));
vi.mock("~/lib/live", () => ({
  useMutation: () => Object.assign(mocks.move, { withOptimisticUpdate: () => mocks.move }),
  useQuery: () => [],
}));
vi.mock("@straye/ui", async (original) => ({ ...(await original<object>()), useToast: () => mocks.notify }));

const files: FileView[] = ["one", "two", "three", "scratch"].map(
  (id) =>
    ({
      _id: id as Id<"files">,
      name: id,
      archivedAt: null,
      isScratchpad: id === "scratch",
      folderId: null,
      lastEditedAt: 1,
      thumbnailUrl: null,
      lastEditor: null,
    }) as FileView,
);
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.open.mockReset();
  mocks.role = "editor";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function Harness({ rows = false, items = files }: { rows?: boolean; items?: FileView[] }) {
  const selection = useFileSelection(items, mocks.role !== "viewer", mocks.open);
  return createElement(
    "div",
    {},
    items.map((file) =>
      rows
        ? createElement(FileRow, {
            key: file._id,
            file,
            columns: [],
            onPick: selection.pick,
            onOpen: mocks.open,
            onToggle: selection.toggle,
            selected: selection.selected.has(file._id),
            selection: selection.picked,
          })
        : createElement(FileCard, {
            key: file._id,
            file,
            onPick: selection.pick,
            onOpen: mocks.open,
            selected: selection.selected.has(file._id),
            selection: selection.picked,
          }),
    ),
  );
}
function item(id: string) {
  const element = host.querySelector(`[data-file-id="${id}"]`);
  if (!element) throw new Error(`Missing file ${id}`);
  return element;
}
async function click(id: string, options: MouseEventInit = {}) {
  await act(() => {
    item(id).dispatchEvent(new MouseEvent("click", { bubbles: true, ...options }));
  });
}
function selected() {
  return [...host.querySelectorAll('[aria-pressed="true"]')].map((el) => el.getAttribute("data-file-id"));
}

describe("file-browser interactions through real cards and menus", () => {
  it("opens on a plain click, selects with Ctrl and Shift, and keeps selecting while a selection exists", async () => {
    await act(() => root.render(createElement(Harness)));
    await click("one");
    expect(mocks.open).toHaveBeenCalledWith(files[0]);
    expect(selected()).toEqual([]);
    mocks.open.mockReset();
    await click("one", { ctrlKey: true });
    expect(selected()).toEqual(["one"]);
    await click("three", { shiftKey: true });
    expect(selected()).toEqual(["one", "two", "three"]);
    await click("two", { ctrlKey: true });
    expect(selected()).toEqual(["one", "three"]);
    // With a selection open, a plain click toggles instead of leaving the page.
    await click("two");
    expect(selected()).toEqual(["one", "two", "three"]);
    expect(mocks.open).not.toHaveBeenCalled();
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await click("two");
    expect(mocks.open).toHaveBeenCalledWith(files[1]);
    await act(() => {
      item("three").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(mocks.open).toHaveBeenLastCalledWith(files[2]);
  });
  it("keeps multiple selected files in the drag payload through ContextMenuTrigger", async () => {
    await act(() => root.render(createElement(Harness)));
    await click("one", { ctrlKey: true });
    await click("two", { ctrlKey: true });
    const transfer = new DataTransfer();
    const drag = new Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(drag, "dataTransfer", { value: transfer });
    await act(() => {
      item("one").dispatchEvent(drag);
    });
    expect(JSON.parse(transfer.getData(ITEM_TYPE))).toEqual({ fileIds: ["one", "two"] });
    // A stray release click after a drag must not open the file or change the selection.
    await click("one");
    expect(selected()).toEqual(["one", "two"]);
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it("clears removed files, excludes the scratchpad from Select all and lets viewers open normally", async () => {
    await act(() => root.render(createElement(Harness)));
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true }));
    });
    expect(selected()).toEqual(["one", "two", "three"]);
    await act(() => root.render(createElement(Harness, { items: files.slice(1) })));
    expect(selected()).toEqual(["two", "three"]);
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(selected()).toEqual([]);
    mocks.role = "viewer";
    await act(() => root.render(createElement(Harness)));
    await click("one");
    expect(mocks.open).toHaveBeenCalledWith(files[0]);
    expect(selected()).toEqual([]);
  });
  it("uses the whole selection in the row's ellipsis menu", async () => {
    await act(() => root.render(createElement(Harness, { rows: true })));
    for (const id of ["one", "two"]) {
      await act(() => {
        item(id).querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
      });
    }
    await act(() => {
      item("one").querySelector<HTMLButtonElement>('button[aria-label="More for one"]')?.click();
    });
    expect(document.body.textContent).toContain("Move 2 items to");
  });
});
