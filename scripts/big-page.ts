// One big page of artboards in a grid, for canvas performance work: each artboard is exactly 100 layers (the artboard
// itself, a flex header with four texts, three flex rows of five cards, each card a frame with an image rectangle, two
// texts and a button with its label, and one absolutely placed rectangle named "Drag me"). Boards sit ten across.
// Shared by scripts/seed-big-page.ts, which makes a file someone asked for, and scripts/seed-perf.ts, whose
// 5,000-layer page is fifty of them.

import type { Call } from "./mcp";

export const BOARD_WIDTH = 1440;
export const BOARD_HEIGHT = 900;
export const LAYERS_PER_BOARD = 100;
const GAP = 160;
const ACROSS = 10;
const COLORS = ["#F2366B", "#3B82F6", "#10B981", "#F59E0B", "#8B5CF6", "#06B6D4"];

function card(board: number, row: number, col: number): string {
  const color = COLORS[(board + row + col) % COLORS.length];
  return `<div layer-name="Card ${row * 5 + col + 1}" style="display:flex;flex-direction:column;gap:12px;padding:16px;width:240px;background:#ffffff;border-radius:12px;border:1px solid #e5e5e5">
  <div layer-name="Image" style="width:208px;height:96px;border-radius:8px;background:${color}"></div>
  <p style="font-size:16px;font-weight:600;color:#111111">Card ${row * 5 + col + 1} on board ${board + 1}</p>
  <p style="font-size:13px;line-height:18px;color:#666666">A short description that wraps over a couple of lines.</p>
  <div layer-name="Button" style="display:flex;padding:8px 12px;border-radius:6px;background:#111111"><p style="font-size:12px;color:#ffffff">Open</p></div>
</div>`;
}

function boardHtml(board: number): string {
  const header = `<div layer-name="Header" style="display:flex;flex-direction:row;gap:24px;align-items:center">
  <p style="font-size:24px;font-weight:700;color:#111111">Board ${board + 1}</p>
  <p style="font-size:14px;color:#666666">Overview</p>
  <p style="font-size:14px;color:#666666">Reports</p>
  <p style="font-size:14px;color:#666666">Settings</p>
</div>`;
  const rows = [0, 1, 2]
    .map(
      (row) =>
        `<div layer-name="Row ${row + 1}" style="display:flex;flex-direction:row;gap:24px">${[0, 1, 2, 3, 4]
          .map((col) => card(board, row, col))
          .join("")}</div>`,
    )
    .join("");
  const drag = `<div layer-name="Drag me" style="position:absolute;left:1180px;top:40px;width:200px;height:120px;border-radius:16px;background:#F2366B"></div>`;
  return header + rows + drag;
}

/**
 * Fills the file's first page with `boards` artboards of that HTML, answering each artboard's id and the id of its
 * "Drag me" layer (the perf drag tests' target).
 */
export async function buildBigPage(
  call: Call,
  { fileId, boards, onBoard }: { fileId: string; boards: number; onBoard?: (done: number) => void },
): Promise<{ id: string; dragId: string }[]> {
  const artboards: { id: string; dragId: string }[] = [];
  for (let board = 0; board < boards; board++) {
    const artboard = await call<{ id: string }>("create_artboard", {
      fileId,
      name: `Board ${board + 1}`,
      styles: {
        width: `${BOARD_WIDTH}px`,
        height: `${BOARD_HEIGHT}px`,
        display: "flex",
        flexDirection: "column",
        gap: "32px",
        padding: "40px",
        backgroundColor: "#f5f5f5",
      },
    });
    // create_artboard finds a free spot; the grid is set after.
    await call("update_styles", {
      fileId,
      updates: [
        {
          nodeIds: [artboard.id],
          styles: {
            left: `${(board % ACROSS) * (BOARD_WIDTH + GAP)}px`,
            top: `${Math.floor(board / ACROSS) * (BOARD_HEIGHT + GAP)}px`,
          },
        },
      ],
    });
    const written = await call<{ createdNodes: { id: string; name: string }[] }>("write_html", {
      fileId,
      targetNodeId: artboard.id,
      mode: "insert-children",
      html: boardHtml(board),
    });
    const drag = written.createdNodes.find((node) => node.name === "Drag me");
    if (!drag) throw new Error(`Board ${board + 1}: the HTML made no "Drag me" layer.`);
    artboards.push({ id: artboard.id, dragId: drag.id });
    onBoard?.(board + 1);
  }
  return artboards;
}
