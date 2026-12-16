import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ApiError, invalidInput } from './errors.ts';

const parameters = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const prefix = 'scrypt$131072$8$1';
const dummyHash = `${prefix}$${Buffer.alloc(16).toString('base64url')}$${Buffer.alloc(64).toString('base64url')}`;
let active = 0;
const queue: Array<() => void> = [];
const concurrency = 2;
const maximumQueue = 16;

export function validatePassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || [...password].length < 15 || [...password].length > 128) {
    throw invalidInput('Use a password with 15 to 128 characters.');
  }
}

async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (active >= concurrency) {
    if (queue.length >= maximumQueue) throw new ApiError(503, 'authentication_busy', 'Please try again shortly.', 2);
    await new Promise<void>(resolve => queue.push(resolve));
  } else {
    active += 1;
  }
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else active -= 1;
  }
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return withSlot(() => new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, parameters, (error, key) => error ? reject(error) : resolve(key));
  }));
}

export async function hashPassword(password: string): Promise<string> {
  validatePassword(password);
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `${prefix}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, storedHash: string | undefined): Promise<boolean> {
  const parts = (storedHash ?? dummyHash).split('$');
  if (parts.length !== 6 || parts.slice(0, 4).join('$') !== prefix || !/^[A-Za-z0-9_-]{22}$/.test(parts[4]!) || !/^[A-Za-z0-9_-]{86}$/.test(parts[5]!)) return false;
  const salt = Buffer.from(parts[4]!, 'base64url');
  const expected = Buffer.from(parts[5]!, 'base64url');
  const actual = await derive(password, salt);
  const matches = expected.length === actual.length && timingSafeEqual(actual, expected);
  return storedHash !== undefined && matches;
}
