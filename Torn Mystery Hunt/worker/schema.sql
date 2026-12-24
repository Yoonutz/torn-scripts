-- Torn Mystery Hunt D1 schema. Safe to run again.
CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, start INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS players (id INTEGER PRIMARY KEY, name TEXT, slots TEXT, key_hash TEXT, checked INTEGER);
CREATE INDEX IF NOT EXISTS players_key ON players (key_hash);
CREATE TABLE IF NOT EXISTS progress (case_id TEXT, player INTEGER, step INTEGER NOT NULL DEFAULT 0, done_at INTEGER, wait_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (case_id, player));
CREATE TABLE IF NOT EXISTS tries (player INTEGER, at INTEGER);
CREATE INDEX IF NOT EXISTS tries_player ON tries (player, at);
CREATE TABLE IF NOT EXISTS hints (case_id TEXT, player INTEGER, step INTEGER, tier INTEGER, at INTEGER, PRIMARY KEY (case_id, player, step, tier));
CREATE TABLE IF NOT EXISTS payments (event_id TEXT PRIMARY KEY, player INTEGER, amount INTEGER, at INTEGER, result TEXT);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS step_log (case_id TEXT, player INTEGER, step INTEGER, at INTEGER, PRIMARY KEY (case_id, player, step));
CREATE TABLE IF NOT EXISTS unlocks (case_id TEXT, player INTEGER, at INTEGER, PRIMARY KEY (case_id, player));
CREATE TABLE IF NOT EXISTS active (player INTEGER PRIMARY KEY, case_id TEXT);
CREATE TABLE IF NOT EXISTS balance (player INTEGER PRIMARY KEY, xanax INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS pics (id TEXT PRIMARY KEY, src TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ratings (case_id TEXT, player INTEGER, stars INTEGER NOT NULL, text TEXT, at INTEGER, PRIMARY KEY (case_id, player));
