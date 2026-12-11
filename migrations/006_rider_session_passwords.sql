ALTER TABLE users ADD COLUMN session_password TEXT;
ALTER TABLE users ADD COLUMN password_session_hash TEXT REFERENCES sessions(token_hash) ON DELETE SET NULL;
CREATE INDEX idx_users_password_session ON users(password_session_hash);
