import { useToast } from "@straye/ui";
import { useEffect, useRef, useState } from "react";
import type { SyncStatus } from "~/lib/sync/hocuspocus-connect";

// The offline banner (06 Dialogs and menus, 78G-0), over the top of the canvas while the file's socket is down.
// Edits keep landing in the doc and IndexedDB meanwhile, and go up in the next sync handshake, so a socket that drops
// and comes straight back is nobody's business: the room restarts on every deploy, a tab coming back from the
// background reconnects, and neither means the person is offline. Only a network the browser itself reports gone
// says "offline", at once. A socket that stays down while the network is up says it is reconnecting, and only after
// long enough that it is worth knowing.

export const RECONNECT_GRACE_MS = 10_000;

type Shown = "offline" | "reconnecting" | null;

function browserOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function OfflineBanner({ status, refused }: { status: SyncStatus; refused: string | null }) {
  const toast = useToast();
  const [shown, setShown] = useState<Shown>(null);
  const wasOffline = useRef(false);
  const down = status !== "connected";

  useEffect(() => {
    if (!down) {
      setShown(null);
      return;
    }
    setShown(browserOffline() ? "offline" : null);
    const timer = setTimeout(() => setShown(browserOffline() ? "offline" : "reconnecting"), RECONNECT_GRACE_MS);
    const offline = () => setShown("offline");
    const online = () => setShown((current) => (current === "offline" ? null : current));
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, [down]);

  // Say so when the edits made offline have gone up; a quiet reconnect needs no news. "connected" comes only once the
  // doc's state has arrived again and this browser sent what Convex lacked (convex-connect.ts), so the edits really
  // are up by then, not merely the socket open.
  useEffect(() => {
    if (shown === "offline") wasOffline.current = true;
    else if (wasOffline.current && status === "connected") {
      wasOffline.current = false;
      toast("Back online. Your edits are synced.");
    }
  }, [shown, status, toast]);

  if (refused) {
    return (
      <Banner>
        <span className="font-semibold">You can't open this file any more.</span>
        <span>Go back to your files.</span>
      </Banner>
    );
  }
  if (shown === "offline") {
    return (
      <Banner>
        <span className="font-semibold">You're offline.</span>
        <span>Edits are saved here and sync when you reconnect.</span>
      </Banner>
    );
  }
  if (shown === "reconnecting") {
    return (
      <Banner>
        <span className="font-semibold">Reconnecting.</span>
        <span>Edits are saved here and sync as soon as the file is back.</span>
      </Banner>
    );
  }
  return null;
}

function Banner({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="pointer-events-auto flex min-h-10 max-w-[calc(100%-24px)] flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md bg-warn-bg px-3.5 py-2.5 text-[13.5px] leading-[18px] tracking-ui text-warn-text shadow-[0_0_0_1px_var(--color-warn-line)]"
    >
      {children}
    </div>
  );
}
