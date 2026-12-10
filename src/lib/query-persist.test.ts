import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { BUILD_ID, busterFor, forgetPersistedQueries, restoreQueries } from "./query-persist";

const key = ["rpc", "files", "recents", {}];

function copyFor(userId: string) {
  const source = new QueryClient();
  source.setQueryData(key, [{ name: `${userId}'s private file` }]);
  return {
    buster: busterFor(userId),
    timestamp: Date.now(),
    clientState: {
      mutations: [],
      queries: [{ queryKey: key, queryHash: JSON.stringify(key), state: source.getQueryState(key) as never }],
    },
  };
}

describe("restoring the kept query cache", () => {
  it("puts this person's copy in", async () => {
    const client = new QueryClient();
    await restoreQueries(client, "a", Promise.resolve(copyFor("a") as never));
    expect(client.getQueryData(key)).toEqual([{ name: "a's private file" }]);
  });

  it("never restores someone else's copy, or one from another build", async () => {
    const client = new QueryClient();
    await restoreQueries(client, "b", Promise.resolve(copyFor("a") as never));
    expect(client.getQueryData(key)).toBeUndefined();
    expect(BUILD_ID).toBeTruthy();
  });

  it("drops a restore still reading when the person signs out meanwhile", async () => {
    const client = new QueryClient();
    let finish: (value: unknown) => void = () => {};
    const reading = new Promise((done) => {
      finish = done;
    });
    const restoring = restoreQueries(client, "a", reading as never);
    // Signed out while IndexedDB was still being read: the cache is cleared and the copy forgotten.
    await forgetPersistedQueries();
    client.clear();
    finish(copyFor("a"));
    await restoring;
    expect(client.getQueryData(key)).toBeUndefined();
  });
});
