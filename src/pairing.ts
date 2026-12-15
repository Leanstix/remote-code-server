import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { httpError, userFor } from './auth.js';
import { secret, tokenHash, type Store } from './store.js';

type Pairing = { hash: string; code: string; device_id: string; name: string; expires: number };
export type Device = { id: string; user_id: string; name: string };

export async function deviceFor(db: Store, token: string): Promise<Device | undefined> {
  return (await db.query<Device>('SELECT id, user_id, name FROM devices WHERE token_hash = $1', [tokenHash(token)])).rows[0];
}

function deviceName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80) throw httpError(400, 'Choose a computer name with 1 to 80 characters');
  return name;
}

// `lastSeen` is when the computer was last connected, or null if it never was.
export async function devicesFor(db: Store, userId: string, online: (deviceId: string) => boolean) {
  const { rows } = await db.query<{ id: string; name: string; last_seen: number | null }>(
    'SELECT id, name, last_seen::double precision AS last_seen FROM devices WHERE user_id = $1 ORDER BY lower(name), id', [userId]);
  return rows.map(row => ({ id: row.id, name: row.name, online: online(row.id), lastSeen: row.last_seen }));
}

export async function renameDevice(db: Store, userId: string, id: string, value: unknown) {
  const name = deviceName(value);
  const { rowCount } = await db.query('UPDATE devices SET name = $1 WHERE id = $2 AND user_id = $3', [name, id, userId]);
  if (!rowCount) throw httpError(404, 'That computer is not connected to this account');
  return name;
}

export function registerPairing(app: FastifyInstance, db: Store) {
  app.post('/v1/pairings', async (request, reply) => {
    const name = (request.body as { name?: unknown })?.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 80) {
      throw httpError(400, 'Choose a workstation name with 1 to 80 characters');
    }
    const pairingToken = secret();
    const code = randomBytes(5).toString('hex').toUpperCase();
    const expiresAt = Date.now() + 10 * 60 * 1000;
    await db.transaction(async connection => {
      await connection.query('DELETE FROM pairings WHERE expires <= $1', [Date.now()]);
      await connection.query('INSERT INTO pairings (hash,code,device_id,name,expires) VALUES ($1,$2,$3,$4,$5)',
        [tokenHash(pairingToken), code, randomUUID(), name.trim(), expiresAt]);
    });
    return reply.code(201).send({ pairingToken, code, name: name.trim(), expiresAt });
  });

  app.post('/v1/pairings/status', async request => {
    const token = (request.body as { pairingToken?: unknown })?.pairingToken;
    if (typeof token !== 'string') throw httpError(400, 'Pairing token is required');
    const device = await deviceFor(db, token);
    if (device) return { status: 'approved', device: { id: device.id, name: device.name } };
    const pairing = (await db.query<{ expires: string }>('SELECT expires FROM pairings WHERE hash = $1', [tokenHash(token)])).rows[0];
    if (!pairing || Number(pairing.expires) <= Date.now()) throw httpError(410, 'Pairing expired');
    return { status: 'pending' };
  });

  app.post('/v1/pairings/approve', async request => {
    const user = await userFor(db, request);
    const { code, name: chosen } = (request.body ?? {}) as { code?: unknown; name?: unknown };
    if (typeof code !== 'string') throw httpError(400, 'Pairing code is required');
    return db.transaction(async connection => {
      const pairing = (await connection.query<Pairing>('SELECT *, expires::double precision AS expires FROM pairings WHERE code = $1 FOR UPDATE',
        [code.trim().toUpperCase()])).rows[0];
      // The expiry check happens after taking the row lock, including time spent waiting for it.
      if (!pairing || pairing.expires <= Date.now()) throw httpError(404, 'Pairing code is invalid or expired');
      const name = chosen === undefined || chosen === '' ? pairing.name : deviceName(chosen);
      await connection.query('INSERT INTO devices (id,user_id,name,token_hash) VALUES ($1,$2,$3,$4)',
        [pairing.device_id, user.id, name, pairing.hash]);
      await connection.query('DELETE FROM pairings WHERE hash = $1', [pairing.hash]);
      return { device: { id: pairing.device_id, name } };
    });
  });
}
