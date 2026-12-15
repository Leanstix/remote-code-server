import { randomBytes, randomUUID, scrypt as deriveKey, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Store, Queries } from './store.js';
import { secret, tokenHash } from './store.js';

const scrypt = promisify(deriveKey);
type User = { id: string; email: string };
type Credentials = { email: string; password: string };

export function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

export function bearer(request: FastifyRequest) {
  return request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1] ?? '';
}

export async function userFor(db: Store, request: FastifyRequest): Promise<User> {
  return sessionFor(db, bearer(request));
}

export async function sessionFor(db: Store, token: string): Promise<User> {
  const user = (await db.query<User>(`SELECT users.id, users.email FROM sessions
    JOIN users ON users.id = sessions.user_id WHERE hash = $1 AND expires > $2`,
    [tokenHash(token), Date.now()])).rows[0];
  if (!user) throw httpError(401, 'Sign in to continue');
  return user;
}

function credentials(body: unknown): Credentials {
  const value = body as Partial<Credentials> | null;
  if (typeof value?.email !== 'string' || typeof value.password !== 'string') {
    throw httpError(400, 'Email and password are required');
  }
  const email = value.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw httpError(400, 'Enter a valid email address');
  }
  if (value.password.length < 12 || value.password.length > 256) {
    throw httpError(400, 'Use a password with 12 to 256 characters');
  }
  return { email, password: value.password };
}

async function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  const key = await scrypt(password, salt, 64) as Buffer;
  return `${salt}:${key.toString('hex')}`;
}

export function registerAuth(app: FastifyInstance, db: Store) {
  const issueSession = async (connection: Queries, user: User) => {
    const token = secret();
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
    await connection.query('DELETE FROM sessions WHERE expires <= $1', [Date.now()]);
    await connection.query('INSERT INTO sessions (hash,user_id,expires) VALUES ($1,$2,$3)', [tokenHash(token), user.id, expiresAt]);
    return { token, expiresAt, user };
  };

  app.post('/v1/auth/register', async (request, reply) => {
    const { email, password } = credentials(request.body);
    const hashed = await passwordHash(password);
    const user = { id: randomUUID(), email };
    const session = await db.transaction(async connection => {
      try {
        await connection.query('INSERT INTO users (id,email,password) VALUES ($1,$2,$3)', [user.id, email, hashed]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') throw httpError(409, 'An account already uses that email');
        throw error;
      }
      return issueSession(connection, user);
    });
    return reply.code(201).send(session);
  });

  app.post('/v1/auth/login', async request => {
    const { email, password } = credentials(request.body);
    const user = (await db.query<User & { password: string }>('SELECT * FROM users WHERE email = $1', [email])).rows[0];
    const stored = user?.password ?? `${'0'.repeat(32)}:${'0'.repeat(128)}`;
    const candidate = await passwordHash(password, stored.split(':')[0]);
    if (!timingSafeEqual(Buffer.from(candidate), Buffer.from(stored)) || !user) {
      throw httpError(401, 'Email or password is incorrect');
    }
    return db.transaction(connection => issueSession(connection, { id: user.id, email: user.email }));
  });
  app.get('/v1/me', async request => ({ user: await userFor(db, request) }));
  app.post('/v1/auth/logout', async (request, reply) => {
    await db.query('DELETE FROM sessions WHERE hash = $1', [tokenHash(bearer(request))]);
    return reply.code(204).send();
  });
}
