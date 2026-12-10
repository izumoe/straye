const KEY = "straye:session";

type Snapshot<Me> = { me: Me };

export function readSessionSnapshot<Me extends { userId: string }>(): Me | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const snapshot = JSON.parse(raw) as Snapshot<Me>;
    if (!snapshot.me?.userId) return null;
    return snapshot.me;
  } catch {
    return null;
  }
}

export function writeSessionSnapshot(me: { userId: string } | null): void {
  try {
    if (!me) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ me } satisfies Snapshot<unknown>));
  } catch {
    // Storage full or blocked: the next load reads the session over the network.
  }
}

export function clearSessionSnapshot(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: there is nothing to remove.
  }
}
