import { describe, expect, it } from "vitest";
import { HARNESSES, harnessConnect } from "./mcp-connect";

const URL = "https://example.convex.site/mcp";

describe("connecting an agent", () => {
  it("gives every harness something to paste, with the key only when there is one", () => {
    for (const harness of HARNESSES) {
      const signIn = harnessConnect(harness, URL);
      const keyed = harnessConnect(harness, URL, "sk_test");
      expect(signIn.steps.length).toBeGreaterThan(0);
      expect(signIn.steps.some((step) => step.text.includes(URL))).toBe(true);
      expect(JSON.stringify(signIn)).not.toContain("Bearer");
      expect(JSON.stringify(keyed)).toContain("Bearer sk_test");
    }
  });

  it("uses each harness's own command", () => {
    expect(harnessConnect("claude", URL).steps[0]?.text).toBe(`claude mcp add --transport http nollie ${URL}`);
    expect(harnessConnect("codex", URL).steps.map((step) => step.text)).toEqual([
      `codex mcp add nollie --url ${URL}`,
      "codex mcp login nollie",
    ]);
    expect(harnessConnect("codex", URL, "k").steps[0]?.text).toContain("[mcp_servers.nollie]");
  });

  it("builds Cursor's and VS Code's one-click install links", () => {
    const cursor = harnessConnect("cursor", URL, "k").install?.href ?? "";
    expect(cursor.startsWith("cursor://anysphere.cursor-deeplink/mcp/install?name=nollie&config=")).toBe(true);
    const config = JSON.parse(atob(decodeURIComponent(cursor.split("config=")[1] ?? "")));
    expect(config).toEqual({ url: URL, headers: { Authorization: "Bearer k" } });
    const vscode = harnessConnect("vscode", URL).install?.href ?? "";
    expect(JSON.parse(decodeURIComponent(vscode.replace("vscode:mcp/install?", "")))).toEqual({
      name: "nollie",
      type: "http",
      url: URL,
    });
  });
});
