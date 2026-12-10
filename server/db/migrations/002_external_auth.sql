-- Reusable magic links, optional non-expiring links, and multi-provider OIDC state tracking

ALTER TABLE invites ADD COLUMN reusable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invites ADD COLUMN no_expiry INTEGER NOT NULL DEFAULT 0;
ALTER TABLE oidc_states ADD COLUMN provider TEXT NOT NULL DEFAULT 'primary';
