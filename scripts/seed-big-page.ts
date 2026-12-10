// Makes a file with one big page for canvas performance work: `bun scripts/seed-big-page.ts <access key> [boards] [name]`.
// The page is scripts/big-page.ts's: each artboard 100 layers, so the default 50 boards make a 5,000-layer page.
// Prints the file's URL and id, and the first board's "Drag me" layer for drag tests.
import { buildBigPage, LAYERS_PER_BOARD } from "./big-page";
import { connectMcp } from "./mcp";

const [key = "", boardsArg = "50", name = "5k layers"] = process.argv.slice(2);
if (!key) {
  console.error("Usage: bun scripts/seed-big-page.ts <access key> [boards] [name]");
  process.exit(1);
}
const boards = Number(boardsArg);
const { client, call } = await connectMcp(process.env.MCP_URL ?? "http://127.0.0.1:3001/mcp", key, "seed-big-page");

const file = await call<{ fileId: string; url: string }>("create_file", { name });
console.log("file", file.fileId, file.url);
const started = Date.now();
const artboards = await buildBigPage(call, {
  fileId: file.fileId,
  boards,
  onBoard: (done) => {
    if (done % 10 === 0) console.log(`board ${done}/${boards} (${Math.round((Date.now() - started) / 1000)}s)`);
  },
});
console.log(
  JSON.stringify({
    fileId: file.fileId,
    url: file.url,
    layers: artboards.length * LAYERS_PER_BOARD,
    firstDrag: artboards[0]?.dragId ?? null,
  }),
);
await client.close();
