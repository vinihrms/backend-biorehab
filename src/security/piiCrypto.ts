import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const PREFIX = 'enc';

let warnedDevFallback = false;

function parseKey(raw: string, envName: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length === KEY_LENGTH) {
    return decoded;
  }
  throw new Error(
    `[piiCrypto] ${envName} inválida: informe 32 bytes em base64 ou 64 caracteres hexadecimais.`
  );
}

function getActiveVersion(): string {
  return (process.env.PII_KEY_VERSION || 'v1').trim() || 'v1';
}

function getKeyForVersion(version: string): Buffer {
  const activeVersion = getActiveVersion();
  const versionEnvName = `PII_ENCRYPTION_KEY_${version.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`;
  const rawSpecific = process.env[versionEnvName];
  if (rawSpecific && rawSpecific.trim() !== '') {
    return parseKey(rawSpecific, versionEnvName);
  }

  const rawPrimary = process.env.PII_ENCRYPTION_KEY;
  if (rawPrimary && rawPrimary.trim() !== '') {
    if (version === activeVersion) {
      return parseKey(rawPrimary, 'PII_ENCRYPTION_KEY');
    }
    throw new Error(
      `[piiCrypto] Chave não encontrada para versão "${version}". Configure ${versionEnvName}.`
    );
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      '[piiCrypto] PII_ENCRYPTION_KEY é obrigatória em produção para criptografar dados pessoais.'
    );
  }

  if (!warnedDevFallback && !process.env.VITEST) {
    warnedDevFallback = true;
    console.warn(
      '[piiCrypto] PII_ENCRYPTION_KEY não definida; usando chave derivada de desenvolvimento (não use em produção).'
    );
  }

  const devSeed = `${process.env.JWT_SECRET || 'biorehab-dev-pii-seed'}:${version}`;
  return crypto.createHash('sha256').update(devSeed, 'utf8').digest();
}

export function isEncryptedPii(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(`${PREFIX}:`);
}

export function encryptPii(value: string): string;
export function encryptPii(value: null): null;
export function encryptPii(value: undefined): undefined;
export function encryptPii(value: string | null | undefined): string | null | undefined;
export function encryptPii(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value !== 'string') {
    return value;
  }
  if (isEncryptedPii(value)) {
    return value;
  }

  const version = getActiveVersion();
  const key = getKeyForVersion(version);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(version, 'utf8'));

  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}:${version}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptPii(value: string): string;
export function decryptPii(value: null): null;
export function decryptPii(value: undefined): undefined;
export function decryptPii(value: string | null | undefined): string | null | undefined;
export function decryptPii(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value !== 'string') {
    return value;
  }
  if (!isEncryptedPii(value)) {
    return value;
  }

  const parts = value.split(':');
  if (parts.length !== 5 || parts[0] !== PREFIX) {
    throw new Error('[piiCrypto] Formato de dado criptografado inválido.');
  }

  const [, version, ivB64, tagB64, cipherB64] = parts;
  if (!version || !ivB64 || !tagB64 || cipherB64 === undefined) {
    throw new Error('[piiCrypto] Estrutura de dado criptografado incompleta.');
  }

  const key = getKeyForVersion(version);
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(cipherB64, 'base64');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAAD(Buffer.from(version, 'utf8'));
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
