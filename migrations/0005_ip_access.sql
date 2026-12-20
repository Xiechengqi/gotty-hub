CREATE TABLE ip_rules(
    id TEXT PRIMARY KEY,
    cidr TEXT NOT NULL,
    username TEXT NOT NULL,
    created INTEGER NOT NULL
);
ALTER TABLE sessions ADD COLUMN bound_ip TEXT;
