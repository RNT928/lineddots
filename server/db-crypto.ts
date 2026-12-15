// Field-level encryption for selected database columns.
//
// Only part of the store is encrypted, not the whole database: account email
// addresses, email-link addresses, TOTP secrets, private mail, chat messages
// and support-ticket text. Each value is sealed with AES-256-GCM and a fresh
// IV from a key derived from LINED_DB_ENCRYPTION_KEY. The `enc:v1:` marker lets
// old plaintext rows stay readable while a boot migration encrypts them.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { sqlite } from './sqlite';

const PREFIX = 'enc:v1:';
const AAD = Buffer.from('lined-db-v1', 'utf8');
const secret = (process.env.LINED_DB_ENCRYPTION_KEY ?? '').trim();

let warned = false;
let cachedKey: Buffer | null = null;

function encryptionKey(): Buffer | null {
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('LINED_DB_ENCRYPTION_KEY is required in production');
    }
    if (!warned) {
      warned = true;
      console.warn('[db-crypto] LINED_DB_ENCRYPTION_KEY is not set; sensitive fields stay unencrypted');
    }
    return null;
  }
  if (!cachedKey) cachedKey = createHash('sha256').update(secret, 'utf8').digest();
  return cachedKey;
}

/** Fail fast in production when the encryption key is missing. */
export function assertDbEncryptionReady(): void {
  encryptionKey();
}

export function isEncryptedDbText(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encryptDbText(value: string): string {
  if (!value || isEncryptedDbText(value)) return value;
  const key = encryptionKey();
  if (!key) return value;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptDbText(value: string): string {
  if (!value || !isEncryptedDbText(value)) return value;
  const key = encryptionKey();
  if (!key) throw new Error('LINED_DB_ENCRYPTION_KEY is required to read encrypted data');
  const parts = value.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('encrypted database value is malformed');
  const [ivText, tagText, cipherText] = parts;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivText, 'base64url'));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(cipherText, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new Error('could not decrypt database value: wrong LINED_DB_ENCRYPTION_KEY or damaged data');
  }
}

export function encryptOptionalDbText(value: string | null | undefined): string | null {
  return value == null ? null : encryptDbText(value);
}

export function decryptOptionalDbText(value: string | null | undefined): string | null {
  return value == null ? null : decryptDbText(value);
}

// Deterministic, keyed lookup value so an encrypted email can still be found
// without storing it in clear text. Without a key (local dev) it is lower-case.
export function dbLookupHash(value: string): string {
  const normalized = value.trim().toLowerCase();
  const key = encryptionKey();
  if (!key) return normalized;
  return createHmac('sha256', key).update(`lined-lookup:${normalized}`).digest('hex');
}

/** Encrypt plaintext values left in selected columns by older versions. */
export function encryptLegacyColumns(table: string, primaryKey: string, columns: string[]): void {
  if (!encryptionKey()) return;
  for (const column of columns) {
    const rows = sqlite
      .prepare(
        `SELECT ${primaryKey} AS pk, ${column} AS value FROM ${table}
          WHERE ${column} IS NOT NULL AND ${column} <> '' AND ${column} NOT LIKE ?`,
      )
      .all(`${PREFIX}%`) as { pk: unknown; value: string }[];
    if (rows.length === 0) continue;
    const update = sqlite.prepare(
      `UPDATE ${table} SET ${column} = ? WHERE ${primaryKey} = ? AND ${column} = ?`,
    );
    sqlite.transaction(() => {
      for (const row of rows) update.run(encryptDbText(row.value), row.pk, row.value);
    })();
  }
}

/** Encrypt legacy account emails and keep the lookup hash in step. */
export function migrateUserEmailEncryption(): void {
  const rows = sqlite
    .prepare(`SELECT id, email, email_hash FROM lined_users WHERE email IS NOT NULL AND email <> ''`)
    .all() as { id: string; email: string; email_hash: string | null }[];
  const update = sqlite.prepare(
    `UPDATE lined_users SET email = ?, email_hash = ? WHERE id = ? AND email = ?`,
  );
  sqlite.transaction(() => {
    for (const row of rows) {
      const encrypted = isEncryptedDbText(row.email);
      const plain = encrypted ? decryptDbText(row.email) : row.email;
      const hash = dbLookupHash(plain);
      const stored = encryptDbText(plain);
      if (row.email === stored && row.email_hash === hash) continue;
      update.run(stored, hash, row.id, row.email);
    }
  })();
}
