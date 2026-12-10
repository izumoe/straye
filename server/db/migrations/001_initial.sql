-- Initial Straye SQL schema (ANSI-compatible SQLite / Postgres subset)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (issuer, subject)
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS oidc_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oidc_states_expires ON oidc_states (expires_at);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  default_file_access TEXT NOT NULL DEFAULT 'team',
  kind TEXT NOT NULL DEFAULT 'controller',
  managed_by TEXT REFERENCES teams (id) ON DELETE SET NULL,
  created_by TEXT,
  suspended_at INTEGER,
  delete_at INTEGER,
  features_json TEXT,
  seat_limit INTEGER,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_teams_kind ON teams (kind);
CREATE INDEX IF NOT EXISTS idx_teams_manager ON teams (managed_by);
CREATE INDEX IF NOT EXISTS idx_teams_default ON teams (is_default);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON members (user_id);
CREATE INDEX IF NOT EXISTS idx_members_team ON members (team_id);

CREATE TABLE IF NOT EXISTS workspace_choices (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS team_shares (
  id TEXT PRIMARY KEY,
  from_team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  to_team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  library_file_id TEXT,
  font_family TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_shares_to ON team_shares (to_team_id);

CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_project INTEGER NOT NULL DEFAULT 0,
  domain TEXT,
  image_key TEXT,
  search_text TEXT,
  parent_id TEXT REFERENCES folders (id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_folders_team_parent ON folders (team_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_folders_team_project ON folders (team_id, is_project);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  folder_id TEXT REFERENCES folders (id) ON DELETE SET NULL,
  created_by TEXT NOT NULL,
  last_edited_at INTEGER NOT NULL,
  last_edited_by TEXT,
  last_opened_at INTEGER,
  archived_at INTEGER,
  archived_by TEXT,
  is_scratchpad INTEGER NOT NULL DEFAULT 0,
  owner_id TEXT,
  thumbnail_key TEXT,
  thumbnail_at INTEGER,
  thumbnail_format INTEGER,
  access TEXT,
  share_slug TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_team_folder ON files (team_id, folder_id);
CREATE INDEX IF NOT EXISTS idx_files_owner ON files (owner_id);

CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES folders (id) ON DELETE CASCADE,
  file_id TEXT REFERENCES files (id) ON DELETE CASCADE,
  granted_by TEXT NOT NULL,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_grants_user_team ON grants (user_id, team_id);
CREATE INDEX IF NOT EXISTS idx_grants_file ON grants (file_id);
CREATE INDEX IF NOT EXISTS idx_grants_folder ON grants (folder_id);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  invited_by TEXT,
  inviter_name TEXT,
  grant_folder_id TEXT,
  grant_file_id TEXT,
  grant_expires_at INTEGER,
  sent_at INTEGER NOT NULL,
  revoked_at INTEGER,
  accepted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_invites_team ON invites (team_id);
CREATE INDEX IF NOT EXISTS idx_invites_email ON invites (email);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  subject TEXT,
  detail TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_team_at ON events (team_id, at);

CREATE TABLE IF NOT EXISTS opens (
  user_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  opened_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_opens_user_team ON opens (user_id, team_id, opened_at);

CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL,
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, file_id)
);

CREATE TABLE IF NOT EXISTS icon_preferences (
  user_id TEXT PRIMARY KEY,
  recents_json TEXT NOT NULL,
  favorites_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by_json TEXT NOT NULL,
  edits INTEGER NOT NULL,
  name TEXT,
  named_by TEXT,
  bytes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_versions_file ON versions (file_id, created_at);

CREATE TABLE IF NOT EXISTS comment_threads (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  node_id TEXT,
  offset_x REAL NOT NULL,
  offset_y REAL NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  created_by TEXT NOT NULL,
  last_activity_at INTEGER NOT NULL,
  last_activity_by TEXT NOT NULL,
  reply_count INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_comment_threads_file ON comment_threads (file_id, last_activity_at);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES comment_threads (id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  mentions_json TEXT NOT NULL,
  edited_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_thread ON comments (thread_id);

CREATE TABLE IF NOT EXISTS comment_reads (
  user_id TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES comment_threads (id) ON DELETE CASCADE,
  file_id TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, thread_id)
);

CREATE TABLE IF NOT EXISTS fonts (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  family TEXT NOT NULL,
  weight INTEGER NOT NULL,
  style TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  format TEXT NOT NULL,
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fonts_team ON fonts (team_id);

CREATE TABLE IF NOT EXISTS access_keys (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  last4 TEXT NOT NULL,
  last_used_at INTEGER,
  created_by TEXT NOT NULL,
  revoked_at INTEGER,
  role TEXT,
  call_count INTEGER NOT NULL DEFAULT 0,
  client_name TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_keys_team ON access_keys (team_id);

CREATE TABLE IF NOT EXISTS mcp_usage (
  team_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_team_day ON mcp_usage (team_id, day);

CREATE TABLE IF NOT EXISTS editor_focus (
  user_id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  page_id TEXT,
  selection_json TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS libraries (
  file_id TEXT PRIMARY KEY REFERENCES files (id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  blob_key TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  published_by TEXT NOT NULL,
  component_count INTEGER NOT NULL,
  token_count INTEGER NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_libraries_team ON libraries (team_id);

CREATE TABLE IF NOT EXISTS library_versions (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  blob_key TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  published_by TEXT NOT NULL,
  component_count INTEGER NOT NULL,
  token_count INTEGER NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_library_versions_file ON library_versions (file_id, version);

CREATE TABLE IF NOT EXISTS blobs (
  key TEXT PRIMARY KEY,
  backend TEXT NOT NULL,
  size INTEGER NOT NULL,
  content_type TEXT,
  meta_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS yjs_docs (
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  doc_name TEXT NOT NULL,
  state BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (file_id, doc_name)
);
