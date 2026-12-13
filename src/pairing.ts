import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { httpError, userFor } from './auth.js';
import { secret, tokenHash, type Store } from './store.js';

type Pairing = { hash: string; code: string; device_id: string; name: string; expires: number };
export type Device = { id: string; user_id: string; name: string };

export function deviceFor(db: Store, token: string) {
  return db.prepare('SELECT id, user_id, name FROM devices WHERE token_hash = ?')
    .get(tokenHash(token)) as Device | undefined;
}

function deviceName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80) throw httpError(400, 'Choose a computer name with 1 to 80 characters');
  return name;
}

// `lastSeen` is when the computer was last connected, or null if it never was.
export function devicesFor(db: Store, userId: string, online: (deviceId: string) => boolean) {
  const rows = db.prepare('SELECT id, name, last_seen FROM devices WHERE user_id = ? ORDER BY name COLLATE NOCASE, id')
    .all(userId) as { id: string; name: string; last_seen: number | null }[];
  return rows.map(row => ({ id: row.id, name: row.name, online: online(row.id), lastSeen: row.last_seen }));
}

export function renameDevice(db: Store, userId: string, id: string, value: unknown) {
  const name = deviceName(value);
  const { changes } = db.prepare('UPDATE devices SET name = ? WHERE id = ? AND user_id = ?').run(name, id, userId);
  if (!changes) throw httpError(404, 'That computer is not connected to this account');
  return name;
}

export function registerPairing(app: FastifyInstance, db: Store) {
  app.post('/v1/pairings', async (request, reply) => {
    const name = (request.body as { name?: unknown })?.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 80) {
      throw httpError(400, 'Choose a workstation name with 1 to 80 characters');
    }
    db.prepare('DELETE FROM pairings WHERE expires <= ?').run(Date.now());
    const pairingToken = secret();
    const code = randomBytes(5).toString('hex').toUpperCase();
    const expiresAt = Date.now() + 10 * 60 * 1000;
    db.prepare('INSERT INTO pairings VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash(pairingToken), code, randomUUID(), name.trim(), expiresAt);
    return reply.code(201).send({ pairingToken, code, name: name.trim(), expiresAt });
  });

  app.post('/v1/pairings/status', async request => {
    const token = (request.body as { pairingToken?: unknown })?.pairingToken;
    if (typeof token !== 'string') throw httpError(400, 'Pairing token is required');
    const device = deviceFor(db, token);
    if (device) return { status: 'approved', device: { id: device.id, name: device.name } };
    const pairing = db.prepare('SELECT expires FROM pairings WHERE hash = ?')
      .get(tokenHash(token)) as { expires: number } | undefined;
    if (!pairing || pairing.expires <= Date.now()) throw httpError(410, 'Pairing expired');
    return { status: 'pending' };
  });

  app.post('/v1/pairings/approve', async request => {
    const user = userFor(db, request);
    const { code, name: chosen } = (request.body ?? {}) as { code?: unknown; name?: unknown };
    if (typeof code !== 'string') throw httpError(400, 'Pairing code is required');
    const pairing = db.prepare('SELECT * FROM pairings WHERE code = ? AND expires > ?')
      .get(code.trim().toUpperCase(), Date.now()) as Pairing | undefined;
    if (!pairing) throw httpError(404, 'Pairing code is invalid or expired');
    const name = chosen === undefined || chosen === '' ? pairing.name : deviceName(chosen);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO devices (id, user_id, name, token_hash) VALUES (?, ?, ?, ?)')
        .run(pairing.device_id, user.id, name, pairing.hash);
      db.prepare('DELETE FROM pairings WHERE hash = ?').run(pairing.hash);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return { device: { id: pairing.device_id, name } };
  });
}
