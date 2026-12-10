// The MCP client the seeding scripts use: Streamable HTTP with an access key, and the JSON a tool answered.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export type Call = <T>(tool: string, args: Record<string, unknown>) => Promise<T>;

/** Connects to the app's MCP server at `url` as the key's agent. */
export async function connectMcp(url: string, key: string, name: string): Promise<{ client: Client; call: Call }> {
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }),
  );
  const call: Call = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
    const result = (await client.callTool({ name: tool, arguments: args })) as {
      content: { type: string; text?: string }[];
      isError?: boolean;
    };
    const texts = result.content.filter((block) => block.type === "text").map((block) => block.text ?? "");
    if (result.isError) throw new Error(`${tool}: ${texts.join("\n")}`);
    // A result can lead with blocks about the file (its name, content hashes); the answer is the last one.
    const text = texts[texts.length - 1] ?? "";
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  };
  return { client, call };
}
