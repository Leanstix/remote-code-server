import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';

export const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, last_seen INTEGER
    );
    CREATE TABLE IF NOT EXISTS pairings (
      hash TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, device_id TEXT NOT NULL,
      name TEXT NOT NULL, expires INTEGER NOT NULL
    );
  `);
  // Databases created before computers had an online status lack this column.
  const columns = db.prepare('PRAGMA table_info(devices)').all() as { name: string }[];
  if (!columns.some(column => column.name === 'last_seen')) db.exec('ALTER TABLE devices ADD COLUMN last_seen INTEGER');
  return db;
}

export type Store = ReturnType<typeof openStore>;
