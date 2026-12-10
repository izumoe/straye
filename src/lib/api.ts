import { type RpcRef, rpcRef } from "./rpc";

export type Id<_T extends string = string> = string;
export type Role = "admin" | "editor" | "viewer" | "guest";

export interface FileView {
  _id: string;
  name: string;
  folderId: string | null;
  createdAt: number;
  lastEditedAt: number;
  lastOpenedAt: number | null;
  createdByName: string;
  archivedAt: number | null;
  archivedByName: string | null;
  isScratchpad: boolean;
  isFavorite: boolean;
  thumbnailUrl: string | null;
  thumbnailAt: number | null;
  thumbnailFormat: number;
  lastEditor: { name: string; email: string | null; kind: "person" | "agent" } | null;
}

export interface FolderSummary {
  _id: string;
  name: string;
  parentId: string | null;
  isProject?: boolean;
  domain?: string | null;
  imageUrl?: string | null;
  createdAt?: number;
}

export interface FolderView extends FolderSummary {
  fileCount: number;
}

export interface Session {
  userId: string;
  name: string;
  email: string;
  verified: boolean;
  team: {
    id: string;
    name: string;
    role: Role;
    kind: "standard" | "controller" | "client";
    pinned: boolean;
    paused: boolean;
    can: { agents: boolean; fontUploads: boolean; clientWorkspaces: boolean };
  } | null;
  controller: boolean;
}

export interface TeamFontView {
  _id: string;
  family: string;
  weight: number;
  style: "normal" | "italic";
  format: "woff2" | "woff" | "ttf" | "otf";
  url: string;
  fileName: string;
  size: number;
  shared: boolean;
}

// biome-ignore lint/suspicious/noExplicitAny: arguments default to flexible record while results are typed per endpoint
function endpoint<Result = any, Args = any>(module: string, fn: string): RpcRef<Args, Result> {
  return rpcRef<Args, Result>(module, fn);
}

export const api = {
  auth: {
    me: rpcRef<Record<string, never>, Session | null>("auth", "me"),
  },
  teams: {
    get: endpoint<{
      _id: string;
      name: string;
      defaultFileAccess: "link" | "team";
      kind: "standard" | "controller" | "client";
      managedBy?: string | null;
    }>("teams", "get"),
    update: endpoint("teams", "update"),
    remove: endpoint("teams", "remove"),
  },
  members: {
    list: endpoint<
      {
        _id: string;
        userId: string;
        name: string;
        email: string;
        role: Role;
        lastSeenAt: number | null;
        isMe: boolean;
        pinned: boolean;
      }[]
    >("members", "list"),
    mentionable: endpoint<{ userId: string; name: string; guest: boolean }[]>("members", "mentionable"),
    seen: endpoint("members", "seen"),
    touch: endpoint("members", "touch"),
    changeRole: endpoint("members", "changeRole"),
    remove: endpoint("members", "remove"),
  },
  workspaces: {
    mine: endpoint<{
      workspaces: {
        teamId: string;
        name: string;
        role: Role;
        kind: "standard" | "controller" | "client";
        paused: boolean;
        pinned: boolean;
        current: boolean;
      }[];
      invites: { inviteId: string; teamName: string }[];
      controller: boolean;
    }>("workspaces", "mine"),
    switchTo: endpoint<null, { teamId: string }>("workspaces", "switchTo"),
    switchToFile: endpoint<string | null, { fileId: string }>("workspaces", "switchToFile"),
    leave: endpoint("workspaces", "leave"),
  },
  folders: {
    catalog: endpoint<FolderSummary[]>("folders", "catalog"),
    projectShortlist: endpoint<{ projects: FolderSummary[]; hasMore: boolean }>("folders", "projectShortlist"),
    projects: endpoint<{ page: FolderSummary[]; isDone: boolean; continueCursor: string }>("folders", "projects"),
    all: endpoint<FolderView[]>("folders", "all"),
    createProject: endpoint<string>("folders", "createProject"),
    updateProject: endpoint("folders", "updateProject"),
    create: endpoint<string>("folders", "create"),
    rename: endpoint("folders", "rename"),
    move: endpoint("folders", "move"),
    remove: endpoint("folders", "remove"),
  },
  files: {
    get: endpoint<FileView | null, { fileId: string }>("files", "get"),
    recents: endpoint<FileView[]>("files", "recents"),
    scratchpad: endpoint<FileView | null>("files", "scratchpad"),
    inFolder: endpoint<FileView[]>("files", "inFolder"),
    archived: endpoint<FileView[]>("files", "archived"),
    search: endpoint<FileView[]>("files", "search"),
    open: endpoint("files", "open"),
    create: endpoint<string>("files", "create"),
    rename: endpoint("files", "rename"),
    duplicate: endpoint<{ id: string; from: string }[]>("files", "duplicate"),
    move: endpoint("files", "move"),
    archive: endpoint("files", "archive"),
    unarchive: endpoint("files", "unarchive"),
    remove: endpoint("files", "remove"),
  },
  favorites: {
    list: endpoint<{ fileId: string; name: string }[]>("favorites", "list"),
    toggle: endpoint<boolean>("favorites", "toggle"),
  },
  sharing: {
    get: endpoint<{
      access: "link" | "team";
      slug: string | null;
      teamName: string;
      canChange: boolean;
    }>("sharing", "get"),
    setAccess: endpoint("sharing", "setAccess"),
    link: endpoint<string>("sharing", "link"),
    resolve: endpoint<
      | { kind: "missing" }
      | { kind: "private" }
      | { kind: "member"; fileId: string }
      | { kind: "public"; fileId: string; name: string }
    >("sharing", "resolve"),
    preview: endpoint("sharing", "preview"),
    publicToken: endpoint<{ token: string; role: "viewer"; expiresAt: number }>("sharing", "publicToken"),
  },
  comments: {
    threads: endpoint<
      {
        _id: string;
        pageId: string;
        nodeId: string | null;
        offset: { x: number; y: number };
        x: number;
        y: number;
        createdAt: number;
        author: { userId: string; name: string; email: string | null; kind: "person" | "agent"; guest: boolean };
        body: string;
        replyCount: number;
        lastActivityAt: number;
        resolved: boolean;
        unread: boolean;
        participants: string[];
      }[]
    >("comments", "threads"),
    thread: endpoint<
      | {
          _id: string;
          author: { userId: string; name: string; email: string | null; kind: "person" | "agent"; guest: boolean };
          body: string;
          mentions: string[];
          createdAt: number;
          editedAt: number | null;
          mine: boolean;
          canDelete: boolean;
        }[]
      | null
    >("comments", "thread"),
    create: endpoint("comments", "create"),
    reply: endpoint("comments", "reply"),
    edit: endpoint("comments", "edit"),
    remove: endpoint("comments", "remove"),
    setResolved: endpoint("comments", "setResolved"),
    move: endpoint("comments", "move"),
    setRead: endpoint("comments", "setRead"),
  },
  versions: {
    list: endpoint<
      {
        _id: string;
        key: string;
        createdAt: number;
        name: string | null;
        namedBy: {
          userId: string;
          name: string;
          email: string | null;
          kind: "person" | "agent";
          guest: boolean;
        } | null;
        createdBy: { userId: string; name: string; email: string | null; kind: "person" | "agent"; guest: boolean }[];
        edits: number;
      }[]
    >("versions", "list"),
    rename: endpoint("versions", "rename"),
  },
  icons: {
    preferences: endpoint<{ recents: string[]; favorites: string[] }>("icons", "preferences"),
    recordUse: endpoint("icons", "recordUse"),
    toggleFavorite: endpoint("icons", "toggleFavorite"),
  },
  accessKeys: {
    list: endpoint<
      {
        _id: string;
        name: string;
        prefix: string;
        last4: string;
        lastUsedAt: number | null;
        createdAt: number;
        role: Role;
        callCount: number;
        createdByName: string;
        mine: boolean;
      }[]
    >("accessKeys", "list"),
    create: endpoint<{ secret: string }>("accessKeys", "create"),
    revoke: endpoint("accessKeys", "revoke"),
    weeklyToolCalls: endpoint<number>("accessKeys", "weeklyToolCalls"),
  },
  fonts: {
    list: endpoint<TeamFontView[]>("fonts", "list"),
    shared: endpoint<TeamFontView[]>("fonts", "shared"),
    remove: endpoint("fonts", "remove"),
  },
  libraries: {
    list: endpoint<
      {
        fileId: string;
        name: string;
        version: number;
        publishedAt: number;
        publishedBy: string;
        componentCount: number;
        tokenCount: number;
        note: string | null;
        sharedFrom: string | null;
      }[]
    >("libraries", "list"),
    publish: endpoint("libraries", "publish"),
    latest: endpoint<string>("libraries", "latest"),
  },
  projectImages: {
    upload: endpoint("projectImages", "upload"),
    remove: endpoint("projectImages", "remove"),
  },
  invites: {
    lookup: endpoint<{
      status: "expired" | "used" | "valid" | "reusable";
      email: string | null;
      role?: Role;
      teamName?: string;
      inviterName?: string | null;
      sentAt?: number | null;
      expiresAt?: number | null;
      reusable?: boolean;
    }>("invites", "lookup"),
    list: endpoint<
      {
        _id: string;
        email: string;
        role: Role;
        expiresAt: number | null;
        expired: boolean;
        reusable: boolean;
        delivery: {
          status: "sent" | "failed" | "manual" | "copied" | "not_configured";
          at: number;
          reason?: string;
          messageId?: string;
        } | null;
      }[]
    >("invites", "list"),
    create: endpoint<{ id: string; link: string; email: string; role: Role }>("invites", "create"),
    copyLink: endpoint<string>("invites", "copyLink"),
    resend: endpoint<{ link: string }>("invites", "resend"),
    revoke: endpoint("invites", "revoke"),
    accept: endpoint<string>("invites", "accept"),
  },
  guests: {
    list: endpoint<
      {
        memberId: string;
        userId: string;
        name: string;
        email: string;
        lastSeenAt: number | null;
        access: { grantId: string; kind: "folder" | "file"; name: string; expiresAt: number | null }[];
      }[]
    >("guests", "list"),
    withAccess: endpoint<{
      guests: {
        grantId: string | null;
        userId: string;
        name: string;
        email: string;
        expiresAt: number | null;
        via: string | null;
      }[];
      invited: { inviteId: string; email: string; expiresAt: number | null }[];
    }>("guests", "withAccess"),
    share: endpoint<{ email: string; kind: string; link?: string; inviteId?: string }[]>("guests", "share"),
    magicLink: endpoint<{ link: string; expiresAt: number | null }>("guests", "magicLink"),
    unshare: endpoint("guests", "unshare"),
    setExpiry: endpoint("guests", "setExpiry"),
    shared: endpoint<{
      projects: {
        _id: string;
        name: string;
        isProject: boolean;
        domain: string | null;
        imageUrl: string | null;
        expiresAt: number | null;
        files: FileView[];
      }[];
      files: { file: FileView; expiresAt: number | null }[];
    }>("guests", "shared"),
  },
  organisations: {
    list: endpoint<
      {
        _id: string;
        name: string;
        suspendedAt: number | null;
        deleteAt: number | null;
        seatLimit: number | null;
        memberCount: number;
        fileCount: number;
      }[]
    >("organisations", "list"),
    get: endpoint<{
      _id: string;
      name: string;
      suspendedAt: number | null;
      deleteAt: number | null;
      seatLimit: number | null;
    }>("organisations", "get"),
    create: endpoint<{ teamId: string; name: string }>("organisations", "create"),
    rename: endpoint("organisations", "rename"),
    pause: endpoint("organisations", "pause"),
    resume: endpoint("organisations", "resume"),
    scheduleDelete: endpoint("organisations", "scheduleDelete"),
    cancelDelete: endpoint("organisations", "cancelDelete"),
    enter: endpoint("organisations", "enter"),
    members: endpoint<
      {
        _id: string;
        userId: string;
        name: string;
        email: string;
        role: Role;
        lastSeenAt: number | null;
        isMe: boolean;
        pinned: boolean;
      }[]
    >("organisations", "members"),
    settings: endpoint<{
      agents: boolean;
      fontUploads: boolean;
      seatLimit: number | null;
      seatsTaken: number;
      libraries: { fileId: string; name: string; shared: boolean }[];
      fontFamilies: { family: string; shared: boolean }[];
    }>("organisations", "settings"),
    setFeatures: endpoint("organisations", "setFeatures"),
    setShare: endpoint("organisations", "setShare"),
    activity: endpoint<
      {
        _id: string;
        teamId: string;
        teamName: string;
        kind: string;
        actorName: string;
        subject: string | null;
        detail: string | null;
        at: number;
      }[]
    >("organisations", "activity"),
  },
  transfers: {
    destinations: endpoint<
      {
        teamId: string;
        name: string;
        kind: "standard" | "controller" | "client";
        member: boolean;
      }[]
    >("transfers", "destinations"),
    move: endpoint("transfers", "move"),
    copy: endpoint("transfers", "copy"),
  },
  docOps: {
    nameVersion: endpoint("docOps", "nameVersion"),
    restore: endpoint<{ pages: string[]; missing: string[] }>("docOps", "restore"),
    search: endpoint<{ nodeId: string; pageId: string; name: string; text: string }[]>("docOps", "search"),
    detach: endpoint("docOps", "detach"),
  },
  docOpsData: {
    search: endpoint<{ nodeId: string; pageId: string; name: string; text: string }[]>("docOpsData", "search"),
  },
  mcp: {
    focus: endpoint("mcp", "focus"),
  },
  onboarding: {
    signUpMode: endpoint<{ mode: "oidc" }>("onboarding", "signUpMode"),
    pendingForMe: endpoint<
      {
        inviteId: string;
        teamId: string;
        teamName: string;
        role: Role;
        inviterName: string | null;
      }[]
    >("onboarding", "pendingForMe"),
    acceptPending: endpoint("onboarding", "acceptPending"),
  },
  agentGrants: {
    list: endpoint<
      {
        _id: string;
        name: string;
        mine: boolean;
        personName: string;
        role: Role;
        lastUsedAt: number | null;
        callCount: number;
      }[]
    >("agentGrants", "list"),
    revoke: endpoint("agentGrants", "revoke"),
    consentInfo: endpoint<null>("agentGrants", "consentInfo"),
  },
  thumbnailWork: {
    request: endpoint("thumbnailWork", "request"),
  },
  rooms: {
    token: endpoint<{ token: string; role: "admin" | "editor" | "viewer"; expiresAt: number }>("rooms", "token"),
  },
  uploadsNode: {
    fetchSplineScene: endpoint<{ url: string; sourceUrl: string; bytes: number }>("uploadsNode", "fetchSplineScene"),
  },
} as const;
