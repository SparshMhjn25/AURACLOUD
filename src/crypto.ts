import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';

export const CHUNK_SIZE = 2 * 1024 * 1024;
export const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 65_536, timeCost: 3, parallelism: 4, hashLength: 32 } as const;
export const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export async function deriveKey(passphrase: string, saltHex: string): Promise<Buffer> {
  const salt = Buffer.from(saltHex, 'hex');
  if (!passphrase || salt.length !== 16 || salt.toString('hex') !== saltHex.toLowerCase()) throw new Error('Passphrase and a 16-byte recovery salt are required');
  return argon2.hash(passphrase, { ...ARGON2_OPTIONS, salt, raw: true }) as Promise<Buffer>;
}
export function encrypt(plain: Buffer, key: Buffer, aad: Buffer): { nonce: Buffer; ciphertext: Buffer } {
  if (key.length !== 32) throw new Error('Vault key must be 32 bytes');
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  return { nonce, ciphertext: Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]) };
}
export function decrypt(ciphertext: Buffer, nonce: Buffer, key: Buffer, aad: Buffer): Buffer {
  if (key.length !== 32 || nonce.length !== 12 || ciphertext.length < 16) throw new Error('Invalid encrypted chunk');
  const decipher = createDecipheriv('aes-256-gcm', key, nonce); decipher.setAAD(aad);
  decipher.setAuthTag(ciphertext.subarray(-16));
  return Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
}
