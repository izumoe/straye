// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "~/lib/api";
import { RpcError, type RpcRef } from "~/lib/rpc";
import type { FileView } from "./file-actions";
import { ITEM_TYPE, useFileDrag, useFolderDrag, useProjectDrop } from "./file-drag";
import { ProjectIcon } from "./project-icon";

const mocks = vi.hoisted(() => ({ role: "editor", notify: vi.fn(), files: vi.fn(), folders: vi.fn() }));
vi.mock("@straye/ui", () => ({ useToast: () => mocks.notify }));
vi.mock("../signed-in", () => ({
  useMe: () => ({ role: mocks.role }),
  canEdit: (me: { role: string }) => me.role !== "viewer",
}));
vi.mock("~/lib/live", () => ({
  useMutation: (ref: RpcRef) => {
    const mutation = (...args: unknown[]) =>
      (ref.module === "files" && ref.fn === "move" ? mocks.files : mocks.folders)(...args);
    return Object.assign(mutation, { withOptimisticUpdate: () => mutation });
  },
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.role = "editor";
  mocks.files.mockReset().mockResolvedValue(null);
  mocks.folders.mockReset().mockResolvedValue(null);
  mocks.notify.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function file(id: string, extra: Partial<FileView> = {}): FileView {
  return { _id: id as Id<"files">, name: id, isScratchpad: false, archivedAt: null, ...extra } as FileView;
}
function FileSource({ item, selection }: { item: FileView; selection?: FileView[] }) {
  return createElement("button", { type: "button", ...useFileDrag(item, selection) }, item.name);
}
function FolderSource() {
  return createElement("a", { ...useFolderDrag("project" as Id<"folders">), href: "/files/project" }, "Project");
}
function Target({ folderId = "client" }: { folderId?: string }) {
  const { over, dropProps } = useProjectDrop(folderId ? (folderId as Id<"folders">) : undefined, "Acme");
  return createElement("div", { ...dropProps, "data-over": over }, "Acme");
}
async function drag(element: Element | null, type: string, dataTransfer = new DataTransfer()) {
  if (!element) throw new Error("Drag target was not rendered.");
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  await act(() => {
    element.dispatchEvent(event);
  });
  return { event, dataTransfer };
}

describe("project dragging", () => {
  it("drags the selection only when the dragged file belongs to it", async () => {
    const first = file("first");
    const second = file("second");
    await act(() => root.render(createElement(FileSource, { item: first, selection: [first, second] })));
    const selected = await drag(host.querySelector("button"), "dragstart");
    expect(JSON.parse(selected.dataTransfer.getData(ITEM_TYPE))).toEqual({ fileIds: ["first", "second"] });
    await act(() => root.render(createElement(FileSource, { item: first, selection: [second] })));
    const single = await drag(host.querySelector("button"), "dragstart");
    expect(JSON.parse(single.dataTransfer.getData(ITEM_TYPE))).toEqual({ fileIds: ["first"] });
  });

  it.each(["viewer", "scratchpad", "archived"])("disables dragging for %s", async (kind) => {
    if (kind === "viewer") mocks.role = "viewer";
    const item = file("first", { isScratchpad: kind === "scratchpad", archivedAt: kind === "archived" ? 1 : null });
    await act(() => root.render(createElement(FileSource, { item })));
    const source = host.querySelector("button");
    expect(source?.getAttribute("draggable")).toBe("false");
    const result = await drag(source, "dragstart");
    expect(result.event.defaultPrevented).toBe(true);
    expect(result.dataTransfer.getData(ITEM_TYPE)).toBe("");
  });

  it("reports oversized selections instead of silently failing the drop", async () => {
    const selection = Array.from({ length: 101 }, (_, index) => file(`file-${index}`));
    await act(() => root.render(createElement(FileSource, { item: file("file-0"), selection })));
    const result = await drag(host.querySelector("button"), "dragstart");
    expect(result.event.defaultPrevented).toBe(true);
    expect(mocks.notify).toHaveBeenCalledWith("Pick up to 100 files at a time.", { tone: "error" });
  });

  it("moves files into a project, clears the highlight and supports moving back to Files", async () => {
    await act(() => root.render(createElement(Target)));
    const data = new DataTransfer();
    data.setData(ITEM_TYPE, JSON.stringify({ fileIds: ["first", "second"] }));
    await drag(host.firstElementChild, "dragover", data);
    expect(host.firstElementChild?.getAttribute("data-over")).toBe("true");
    await drag(host.firstElementChild, "drop", data);
    expect(mocks.files).toHaveBeenCalledWith({ fileIds: ["first", "second"], folderId: "client" });
    expect(host.firstElementChild?.getAttribute("data-over")).toBe("false");
    await act(() => root.render(createElement(Target, { folderId: "" })));
    await drag(host.firstElementChild, "drop", data);
    expect(mocks.files).toHaveBeenLastCalledWith({ fileIds: ["first", "second"], folderId: undefined });
  });

  it("drags projects into clients and ignores dropping a project onto itself", async () => {
    await act(() => root.render(createElement(FolderSource)));
    const source = await drag(host.firstElementChild, "dragstart");
    expect(JSON.parse(source.dataTransfer.getData(ITEM_TYPE))).toEqual({ folderId: "project" });
    await act(() => root.render(createElement(Target)));
    await drag(host.firstElementChild, "drop", source.dataTransfer);
    expect(mocks.folders).toHaveBeenCalledWith({ folderId: "project", parentId: "client" });
    mocks.folders.mockClear();
    await act(() => root.render(createElement(Target, { folderId: "project" })));
    await drag(host.firstElementChild, "drop", source.dataTransfer);
    expect(mocks.folders).not.toHaveBeenCalled();
  });

  it("ignores external drags and viewer drops and reports failed moves", async () => {
    await act(() => root.render(createElement(Target)));
    const data = new DataTransfer();
    data.setData("text/plain", "https://example.com");
    const external = await drag(host.firstElementChild, "dragover", data);
    expect(external.event.defaultPrevented).toBe(false);
    data.setData(ITEM_TYPE, JSON.stringify({ fileIds: ["first"] }));
    mocks.role = "viewer";
    await act(() => root.render(createElement(Target)));
    await drag(host.firstElementChild, "drop", data);
    expect(mocks.files).not.toHaveBeenCalled();
    mocks.role = "editor";
    mocks.files.mockRejectedValueOnce(new RpcError("Access changed", "not_allowed", 403));
    await act(() => root.render(createElement(Target)));
    await drag(host.firstElementChild, "drop", data);
    expect(mocks.notify).toHaveBeenCalledWith("Access changed", { tone: "error" });
  });
});

describe("project icons", () => {
  it("keeps custom images above website icons without polling and restores discovery when removed", async () => {
    vi.useFakeTimers();
    await act(() =>
      root.render(
        createElement(ProjectIcon, {
          name: "Acme",
          domain: "acme.com",
          imageUrl: "https://images.example.com/custom.png",
        }),
      ),
    );
    expect(host.querySelector("img")?.src).toBe("https://images.example.com/custom.png");
    expect(vi.getTimerCount()).toBe(0);
    await act(() => vi.advanceTimersByTime(300_000));
    expect(host.querySelector("img")?.src).toBe("https://images.example.com/custom.png");
    await act(() => root.render(createElement(ProjectIcon, { name: "Acme", domain: "acme.com" })));
    expect(host.querySelector("img")?.src).toContain("/project-icon?domain=acme.com");
  });
  it("updates on a domain change, each refresh window, and on focus in a new window", async () => {
    vi.useFakeTimers();
    await act(() => root.render(createElement(ProjectIcon, { name: "Acme", domain: "acme.com" })));
    const first = host.querySelector("img")?.src;
    await act(() => vi.advanceTimersByTime(300_000));
    expect(host.querySelector("img")?.src).not.toBe(first);
    await act(() => root.render(createElement(ProjectIcon, { name: "Acme", domain: "new-acme.com" })));
    expect(host.querySelector("img")?.src).toContain("/project-icon?domain=new-acme.com");
    const changed = host.querySelector("img")?.src;
    // Focus inside the same refresh window keeps the URL, so the browser's cached icon answers.
    vi.advanceTimersByTime(1000);
    await act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(host.querySelector("img")?.src).toBe(changed);
    // Focus once the window has rolled over (a tab left in the background) asks again.
    vi.setSystemTime(Date.now() + 300_000);
    await act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(host.querySelector("img")?.src).not.toBe(changed);
    await act(() => root.render(createElement(ProjectIcon, { name: "Acme" })));
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toBe("A");
  });

  it("tries the resolver for nonstandard favicons, falls back to initials, then retries on refresh", async () => {
    vi.useFakeTimers();
    await act(() => root.render(createElement(ProjectIcon, { name: "Acme", domain: "acme.com" })));
    expect(host.querySelector("img")?.src).toContain("/project-icon?domain=acme.com");
    for (const candidate of [1, 2]) {
      await act(() => {
        host.querySelector("img")?.dispatchEvent(new Event("error"));
      });
      expect(host.querySelector("img")?.src).toContain(`candidate=${candidate}`);
    }
    await act(() => {
      host.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("img")?.src).toContain("acme.com/favicon.ico");
    await act(() => {
      host.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("img")?.src).toContain("acme.com/favicon.svg");
    await act(() => {
      host.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("img")?.src).toContain("acme.com/favicon.png");
    await act(() => {
      host.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("img")?.src).toContain("google.com/s2/favicons?domain=acme.com");
    await act(() => {
      host.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toBe("A");
    await act(() => vi.advanceTimersByTime(300_000));
    expect(host.querySelector("img")?.src).toContain("/project-icon?domain=acme.com");
  });
});
