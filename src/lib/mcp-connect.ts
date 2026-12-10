// How each agent harness connects to Straye's MCP server (the Agents page): the command or config to paste, and a
// one-click install link where the harness has one. Without a key, the harness signs in through the server's OAuth
// (it finds the sign-in page from the server itself); with an access key, the key goes in an Authorization header.

export const HARNESSES = ["claude", "codex", "cursor", "vscode", "other"] as const;
export type Harness = (typeof HARNESSES)[number];

export const HARNESS_LABEL: Record<Harness, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  vscode: "VS Code",
  other: "Other",
};

/** One thing to paste: a command for the terminal, or a config file's contents (multi-line). */
export type ConnectStep = { kind: "command" | "config"; text: string; label?: string; file?: string };

export type HarnessConnect = {
  /** One sentence: what to do after running or pasting the steps. */
  hint: string;
  steps: ConnectStep[];
  /** A link the harness opens to add the server in one click, with its button label. */
  install?: { href: string; label: string };
};

const NAME = "straye";

const bearer = (key: string) => `Bearer ${key}`;

/** Base64 of UTF-8 text, in the browser and on the server alike. */
function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The usual mcpServers JSON (Cursor, Windsurf, Claude Desktop's remote servers and most others). */
function mcpServersJson(url: string, key?: string): string {
  const server: Record<string, unknown> = { url };
  if (key) server.headers = { Authorization: bearer(key) };
  return JSON.stringify({ mcpServers: { [NAME]: server } }, null, 2);
}

export function harnessConnect(harness: Harness, url: string, key?: string): HarnessConnect {
  switch (harness) {
    case "claude":
      return {
        hint: key
          ? "Run this once in a terminal. Claude Code uses the key from then on."
          : "Run this once, then open /mcp in Claude Code, pick straye and Authenticate with your Nollie account.",
        steps: [
          {
            kind: "command",
            text: key
              ? `claude mcp add --transport http ${NAME} ${url} --header "Authorization: ${bearer(key)}"`
              : `claude mcp add --transport http ${NAME} ${url}`,
          },
        ],
      };
    case "codex":
      return key
        ? {
            hint: "Add this to ~/.codex/config.toml, then start a new Codex session.",
            steps: [
              {
                kind: "config",
                file: "~/.codex/config.toml",
                text: `[mcp_servers.${NAME}]\nurl = "${url}"\nhttp_headers = { Authorization = "${bearer(key)}" }`,
              },
            ],
          }
        : {
            hint: "Run both once: the second opens the browser to sign in with your Nollie account.",
            steps: [
              { kind: "command", text: `codex mcp add ${NAME} --url ${url}` },
              { kind: "command", text: `codex mcp login ${NAME}` },
            ],
          };
    case "cursor": {
      const config: Record<string, unknown> = { url };
      if (key) config.headers = { Authorization: bearer(key) };
      return {
        hint: key
          ? "Add it in one click, or paste the config into ~/.cursor/mcp.json."
          : "Add it in one click, or paste the config into ~/.cursor/mcp.json. Cursor asks you to sign in on first use.",
        install: {
          href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${NAME}&config=${encodeURIComponent(base64(JSON.stringify(config)))}`,
          label: "Add to Cursor",
        },
        steps: [{ kind: "config", file: "~/.cursor/mcp.json", text: mcpServersJson(url, key) }],
      };
    }
    case "vscode": {
      const server: Record<string, unknown> = { name: NAME, type: "http", url };
      if (key) server.headers = { Authorization: bearer(key) };
      const json = JSON.stringify(server);
      return {
        hint: key
          ? "Add it in one click, or run the command. Agent mode in Copilot Chat then has the tools."
          : "Add it in one click, or run the command. VS Code asks you to sign in on first use.",
        install: { href: `vscode:mcp/install?${encodeURIComponent(json)}`, label: "Add to VS Code" },
        steps: [{ kind: "command", text: `code --add-mcp '${json}'` }],
      };
    }
    case "other":
      return {
        hint: key
          ? "Most MCP clients read this shape. The server speaks streamable HTTP."
          : "Most MCP clients read this shape. The server speaks streamable HTTP and signs in with OAuth; a client that can't sign in needs an access key.",
        steps: [{ kind: "config", text: mcpServersJson(url, key) }],
      };
  }
}
