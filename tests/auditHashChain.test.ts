import { describe, expect, it } from 'vitest';
import {
  type AuditChainRecord,
  computeAuditEntryHash,
  sanitizeAuditMetadata,
  verifyAuditChain,
} from '../src/modules/auditoria/AuditHashChain';

describe('AuditHashChain — LGPD Zero-PII & Integridade Criptográfica', () => {
  it('remove recursivamente chaves de PII e strings enc: dos metadados', () => {
    const sanitized = sanitizeAuditMetadata({
      participacaoCodigo: 'DCJ-001',
      nome: 'Maria Silva',
      telefone: '45999998888',
      email: 'maria@exemplo.com',
      nascimento: '1990-01-01',
      valorText: 'Relato clínico privado',
      nested: {
        notasContato: 'Anotação sigilosa',
        seguro: 'ok',
        cipherLeak: 'enc:v1:abc:def:ghi',
      },
    }) as Record<string, unknown>;

    expect(sanitized.participacaoCodigo).toBe('DCJ-001');
    expect(sanitized.nome).toBeUndefined();
    expect(sanitized.telefone).toBeUndefined();
    expect(sanitized.email).toBeUndefined();
    expect(sanitized.nascimento).toBeUndefined();
    expect(sanitized.valorText).toBeUndefined();
    expect((sanitized.nested as Record<string, unknown>).notasContato).toBeUndefined();
    expect((sanitized.nested as Record<string, unknown>).seguro).toBe('ok');
    expect((sanitized.nested as Record<string, unknown>).cipherLeak).toBe('[REDACTED_ENCRYPTED]');
  });

  it('valida cadeia íntegra independente da ordem de chaves no JSON (round-trip MySQL)', () => {
    const t1 = new Date('2026-12-10T14:00:00.123Z');
    const t2 = new Date('2026-12-10T14:05:00.456Z');

    const h1 = computeAuditEntryHash({
      estudoId: 7,
      usuarioId: 1,
      usuarioPapel: 'owner',
      acao: 'STUDY_STATUS_CHANGED',
      entidade: 'Estudo',
      entidadeId: 7,
      metadados: { de: 'PLANEJAMENTO', para: 'EM_ANDAMENTO' },
      ipHash: 'hash-ip-1',
      previousHash: null,
      createdAt: t1,
    });

    const h2 = computeAuditEntryHash({
      estudoId: 7,
      usuarioId: 2,
      usuarioPapel: 'collector',
      acao: 'EXPORT_DATASET',
      entidade: 'Estudo',
      entidadeId: 7,
      metadados: { formato: 'xlsx', layout: 'long', linhas: 12 },
      ipHash: 'hash-ip-2',
      previousHash: h1,
      createdAt: t2,
    });

    // Simula MySQL JSON reordenando chaves ao ler de volta
    const entries: AuditChainRecord[] = [
      {
        id: 101,
        estudoId: 7,
        usuarioId: 1,
        usuarioPapel: 'owner',
        acao: 'STUDY_STATUS_CHANGED',
        entidade: 'Estudo',
        entidadeId: 7,
        metadados: { para: 'EM_ANDAMENTO', de: 'PLANEJAMENTO' },
        ipHash: 'hash-ip-1',
        previousHash: null,
        entryHash: h1,
        createdAt: t1,
      },
      {
        id: 102,
        estudoId: 7,
        usuarioId: 2,
        usuarioPapel: 'collector',
        acao: 'EXPORT_DATASET',
        entidade: 'Estudo',
        entidadeId: 7,
        metadados: { linhas: 12, layout: 'long', formato: 'xlsx' },
        ipHash: 'hash-ip-2',
        previousHash: h1,
        entryHash: h2,
        createdAt: t2,
      },
    ];

    const result = verifyAuditChain(entries);
    expect(result.integra).toBe(true);
    expect(result.totalEventos).toBe(2);
    expect(result.eventoInconsistenteId).toBeNull();
  });

  it('detecta adulteração manual ou remoção de registro na cadeia de hashes', () => {
    const t1 = new Date('2026-12-10T14:00:00.123Z');
    const t2 = new Date('2026-12-10T14:05:00.456Z');

    const h1 = computeAuditEntryHash({
      estudoId: 7,
      usuarioId: 1,
      usuarioPapel: 'owner',
      acao: 'BLINDING_EMERGENCY_BREAK',
      entidade: 'AlocacaoGrupo',
      entidadeId: 3,
      metadados: { participacaoCodigo: 'DCJ-001' },
      ipHash: null,
      previousHash: null,
      createdAt: t1,
    });

    const h2 = computeAuditEntryHash({
      estudoId: 7,
      usuarioId: 1,
      usuarioPapel: 'owner',
      acao: 'STUDY_STATUS_CHANGED',
      entidade: 'Estudo',
      entidadeId: 7,
      metadados: { de: 'EM_ANDAMENTO', para: 'COLETA_ENCERRADA' },
      ipHash: null,
      previousHash: h1,
      createdAt: t2,
    });

    const entries: AuditChainRecord[] = [
      {
        id: 1,
        estudoId: 7,
        usuarioId: 1,
        usuarioPapel: 'owner',
        acao: 'BLINDING_EMERGENCY_BREAK',
        entidade: 'AlocacaoGrupo',
        entidadeId: 3,
        metadados: { participacaoCodigo: 'DCJ-002' }, // Adulterado!
        ipHash: null,
        previousHash: null,
        entryHash: h1,
        createdAt: t1,
      },
      {
        id: 2,
        estudoId: 7,
        usuarioId: 1,
        usuarioPapel: 'owner',
        acao: 'STUDY_STATUS_CHANGED',
        entidade: 'Estudo',
        entidadeId: 7,
        metadados: { de: 'EM_ANDAMENTO', para: 'COLETA_ENCERRADA' },
        ipHash: null,
        previousHash: h1,
        entryHash: h2,
        createdAt: t2,
      },
    ];

    const tampered = verifyAuditChain(entries);
    expect(tampered.integra).toBe(false);
    expect(tampered.eventoInconsistenteId).toBe(1);

    // Simula deleção da primeira linha (quebra link GENESIS)
    const deletedFirst = verifyAuditChain([entries[1]!]);
    expect(deletedFirst.integra).toBe(false);
    expect(deletedFirst.eventoInconsistenteId).toBe(2);
  });
});
