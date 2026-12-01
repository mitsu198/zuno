ALTER TABLE dm_messages ADD COLUMN read_at TEXT;
CREATE INDEX IF NOT EXISTS dm_unread_recipient ON dm_messages(recipient_id, read_at, sender_id);
