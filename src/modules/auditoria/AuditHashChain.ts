import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';

const FORBIDDEN_METADATA_KEYS = new Set([
  'nome',
  'telefone',
  'email',
  'nascimento',
  'password',
  'notascontato',
  'valor',
  'valortext',
  'respostastriagem',
]);

function sanitizeValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string') {
    return value.startsWith('enc:') ? '[REDACTED_ENCRYPTED]' : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val === undefined) continue;
      if (FORBIDDEN_METADATA_KEYS.has(key.toLowerCase())) {
        continue;
      }
      out[key] = sanitizeValue(val);
    }
    return out;
  }
  return String(value);
}

export function sanitizeAuditMetadata(
  metadados?: Record<string, unknown> | null
): Prisma.InputJsonValue | undefined {
  if (!metadados) {
    return undefined;
  }
  const sanitized = sanitizeValue(metadados);
  if (
    sanitized === null ||
    typeof sanitized !== 'object' ||
    Array.isArray(sanitized) ||
    Object.keys(sanitized).length === 0
  ) {
    return undefined;
  }
  return sanitized as Prisma.InputJsonValue;
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(record[k])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

export type AuditHashPayloadInput = {
  estudoId: number | null;
  usuarioId: number | null;
  usuarioPapel: string | null;
  acao: string;
  entidade: string;
  entidadeId: number | null;
  metadados: unknown;
  ipHash: string | null;
  previousHash: string | null;
  createdAt: Date;
};

export function computeAuditEntryHash(input: AuditHashPayloadInput): string {
  const canonicalPayload = canonicalizeJson({
    estudoId: input.estudoId ?? null,
    usuarioId: input.usuarioId ?? null,
    usuarioPapel: input.usuarioPapel ?? null,
    acao: input.acao,
    entidade: input.entidade,
    entidadeId: input.entidadeId ?? null,
    metadados: input.metadados ?? null,
    ipHash: input.ipHash ?? null,
    previousHash: input.previousHash ?? null,
    createdAt: input.createdAt.toISOString(),
  });

  const prefix = input.previousHash ?? 'GENESIS';
  return crypto.createHash('sha256').update(`${prefix}|${canonicalPayload}`, 'utf8').digest('hex');
}

export function hashAuditIp(ip?: string | null): string | null {
  if (!ip || ip.trim() === '') {
    return null;
  }
  const salt = process.env.AUDIT_IP_SALT || process.env.JWT_SECRET || 'biorehab-audit-ip-salt';
  return crypto.createHmac('sha256', salt).update(ip.trim(), 'utf8').digest('hex');
}

export type AuditChainRecord = AuditHashPayloadInput & {
  id: number;
  entryHash: string;
};

export type AuditChainVerificationResult = {
  integra: boolean;
  totalEventos: number;
  primeiroEventoEm: Date | null;
  ultimoEventoEm: Date | null;
  eventoInconsistenteId: number | null;
};

export function verifyAuditChain(entries: AuditChainRecord[]): AuditChainVerificationResult {
  if (entries.length === 0) {
    return {
      integra: true,
      totalEventos: 0,
      primeiroEventoEm: null,
      ultimoEventoEm: null,
      eventoInconsistenteId: null,
    };
  }

  let expectedPrevious: string | null = null;

  for (const entry of entries) {
    if ((entry.previousHash ?? null) !== expectedPrevious) {
      return {
        integra: false,
        totalEventos: entries.length,
        primeiroEventoEm: entries[0]!.createdAt,
        ultimoEventoEm: entries[entries.length - 1]!.createdAt,
        eventoInconsistenteId: entry.id,
      };
    }

    const expectedHash = computeAuditEntryHash({
      estudoId: entry.estudoId,
      usuarioId: entry.usuarioId,
      usuarioPapel: entry.usuarioPapel,
      acao: entry.acao,
      entidade: entry.entidade,
      entidadeId: entry.entidadeId,
      metadados: entry.metadados,
      ipHash: entry.ipHash,
      previousHash: entry.previousHash,
      createdAt: entry.createdAt,
    });

    if (entry.entryHash !== expectedHash) {
      return {
        integra: false,
        totalEventos: entries.length,
        primeiroEventoEm: entries[0]!.createdAt,
        ultimoEventoEm: entries[entries.length - 1]!.createdAt,
        eventoInconsistenteId: entry.id,
      };
    }

    expectedPrevious = entry.entryHash;
  }

  return {
    integra: true,
    totalEventos: entries.length,
    primeiroEventoEm: entries[0]!.createdAt,
    ultimoEventoEm: entries[entries.length - 1]!.createdAt,
    eventoInconsistenteId: null,
  };
}
