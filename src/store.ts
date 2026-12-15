import { createHash, randomBytes } from 'node:crypto';
export { openPostgresStore as openStore, StorageError } from './postgres.js';
export type { PostgresStore as Store, Queries } from './postgres.js';

export const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');

