import { useEffect, useMemo, useRef, useState } from "react";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { api, type Id } from "~/lib/api";
import { useAction } from "~/lib/live";
import { hocuspocusConnect, type SyncStatus } from "~/lib/sync/hocuspocus-connect";
import { PagedRoom } from "./paged-room";
import { type Pass, takePrimedPass } from "./room-pass";
import { takeWarmFile } from "./warm-file";

export type Room = {
  ydoc: Y.Doc;
  paged: PagedRoom | null;
  awareness: Awareness | null;
  status: SyncStatus;
  ready: boolean;
  synced: boolean;
  refused: string | null;
  pass: () => Promise<Pass>;
  rolledBack: { reason: string; at: number } | null;
};

export type OpenRoom = Room & { paged: PagedRoom };

export const isOpen = (room: Room): room is OpenRoom => room.ready && room.paged !== null;

export function useRoom(fileId: Id<"files">, publicPass?: () => Promise<Pass>, role?: Pass["role"]): Room {
  const memberPass = useAction(api.rooms.token);

  const pass = useMemo(() => {
    let cached: Pass | null = null;
    let pending: Promise<Pass> | null = null;
    return async (fresh = false): Promise<Pass> => {
      if (!fresh && cached && cached.expiresAt - Date.now() > 60_000) return cached;
      if (fresh) pending = null;
      const ask = async (): Promise<Pass> => {
        if (!fresh && !publicPass) {
          const primed = await takePrimedPass(fileId);
          if (primed) return primed;
        }
        return publicPass ? publicPass() : memberPass({ fileId });
      };
      pending ??= ask().then(
        (next) => {
          cached = next;
          pending = null;
          return next;
        },
        (error: unknown) => {
          pending = null;
          throw error;
        },
      );
      return pending;
    };
  }, [memberPass, publicPass, fileId]);

  useEffect(() => {
    void pass().catch(() => {});
  }, [pass]);

  const { room, renew } = useFileRoom(fileId, pass, Boolean(publicPass));

  const lastRole = useRef(role);
  useEffect(() => {
    if (lastRole.current === role) return;
    lastRole.current = role;
    void renew();
  }, [role, renew]);

  return room;
}

type RoomState = { room: Room; renew: () => Promise<void> };

function useFileRoom(fileId: Id<"files">, pass: (fresh?: boolean) => Promise<Pass>, isPublic: boolean): RoomState {
  const [generation, setGeneration] = useState(0);
  const [rolledBack, setRolledBack] = useState<Room["rolledBack"]>(null);
  const [state, setState] = useState<{ paged: PagedRoom; awareness: Awareness } | null>(null);
  const [shown, setShown] = useState<Pick<Room, "status" | "ready" | "synced" | "refused">>(INITIAL);

  useEffect(() => {
    void generation;
    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    awareness.setLocalState(null);
    let paged: PagedRoom | null = null;
    let alive = true;
    const connect = hocuspocusConnect({
      fileId,
      ...(isPublic ? { token: async () => (await pass()).token } : {}),
    });
    paged = new PagedRoom(fileId, connect, {
      ydoc,
      awareness,
      warm: generation === 0 ? takeWarmFile(fileId) : null,
      onShellRefused: (reason) => {
        if (!alive || !paged) return;
        alive = false;
        setRolledBack({ reason, at: Date.now() });
        const done = paged;
        void done
          .clearShell()
          .catch(() => {})
          .finally(() => {
            done.destroy();
            setGeneration((n) => n + 1);
          });
      },
      onPageRolledBack: (reason) => {
        if (alive) setRolledBack({ reason, at: Date.now() });
      },
    });
    const read = (room: PagedRoom) =>
      setShown((current) =>
        current.status === room.status &&
        current.ready === room.ready &&
        current.synced === room.synced &&
        current.refused === room.refused
          ? current
          : {
              status: room.status,
              ready: room.ready,
              synced: room.synced,
              refused: room.refused,
            },
      );
    const opened = paged;
    const unsubscribe = opened.subscribe(() => read(opened));
    read(opened);
    setState({ paged, awareness });
    return () => {
      alive = false;
      unsubscribe();
      paged?.destroy();
      awareness.destroy();
      setState(null);
      setShown(INITIAL);
    };
  }, [fileId, pass, isPublic, generation]);

  const paged = state?.paged ?? null;
  const { status, ready, synced, refused } = shown;
  const room = useMemo<Room>(
    () => ({
      ydoc: paged?.shell.ydoc ?? EMPTY_DOC,
      paged,
      awareness: state?.awareness ?? null,
      status,
      ready,
      synced,
      refused,
      pass,
      rolledBack,
    }),
    [paged, state, status, ready, synced, refused, pass, rolledBack],
  );
  const renew = useMemo(() => async () => paged?.renew(), [paged]);
  return useMemo(() => ({ room, renew }), [room, renew]);
}

const INITIAL = { status: "connecting", ready: false, synced: false, refused: null } as const;
const EMPTY_DOC = new Y.Doc();
