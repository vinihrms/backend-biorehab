import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decryptResultRecursive,
  encryptWriteArgs,
} from '../src/config/prisma-pii.extension';
import { decryptPii, encryptPii, isEncryptedPii } from '../src/security/piiCrypto';

describe('piiCrypto & Prisma PII Extension', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.PII_KEY_VERSION = 'v1';
    process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('criptografa e descriptografa textos em PT-BR com IV único e idempotência', () => {
    const original = 'Maria José da Conceição — (45) 99988-7766';
    const c1 = encryptPii(original);
    const c2 = encryptPii(original);

    expect(isEncryptedPii(c1)).toBe(true);
    expect(c1.startsWith('enc:v1:')).toBe(true);
    expect(c1).not.toBe(c2); // IV aleatório por escrita
    expect(encryptPii(c1)).toBe(c1); // não duplica criptografia
    expect(decryptPii(c1)).toBe(original);
    expect(decryptPii(c2)).toBe(original);
  });

  it('preserva null, undefined e compatibilidade com texto legado não criptografado', () => {
    expect(encryptPii(null)).toBeNull();
    expect(encryptPii(undefined)).toBeUndefined();
    expect(decryptPii(null)).toBeNull();
    expect(decryptPii(undefined)).toBeUndefined();
    expect(decryptPii('João Legado')).toBe('João Legado');
  });

  it('rejeita ciphertext adulterado (verificação AuthTag AES-256-GCM)', () => {
    const encrypted = encryptPii('Dado sensível');
    const parts = encrypted.split(':');
    const tamperedPayload = Buffer.from(parts[4]!, 'base64');
    tamperedPayload[0] = tamperedPayload[0]! ^ 0xff;
    parts[4] = tamperedPayload.toString('base64');

    expect(() => decryptPii(parts.join(':'))).toThrow();
  });

  it('suporta rotação de chaves versionada (v1 -> v2)', () => {
    const keyV1 = crypto.randomBytes(32).toString('hex');
    const keyV2 = crypto.randomBytes(32).toString('base64');

    process.env.PII_ENCRYPTION_KEY = keyV1;
    process.env.PII_KEY_VERSION = 'v1';
    const cipherV1 = encryptPii('Paciente V1');

    process.env.PII_ENCRYPTION_KEY_V1 = keyV1;
    process.env.PII_ENCRYPTION_KEY = keyV2;
    process.env.PII_KEY_VERSION = 'v2';
    const cipherV2 = encryptPii('Paciente V2');

    expect(cipherV2.startsWith('enc:v2:')).toBe(true);
    expect(decryptPii(cipherV1)).toBe('Paciente V1');
    expect(decryptPii(cipherV2)).toBe('Paciente V2');
  });

  it('exige PII_ENCRYPTION_KEY em produção', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.PII_ENCRYPTION_KEY;
    expect(() => encryptPii('Teste Prod')).toThrow(/PII_ENCRYPTION_KEY/);
  });

  it('criptografa escritas diretas e aninhadas sem alterar campos não-PII', () => {
    const argsCreate = encryptWriteArgs(
      {
        data: {
          nome: 'Ana Paula',
          telefone: '45999990000',
          sexo: 'FEMININO',
        },
      },
      'Participante'
    ) as { data: Record<string, unknown> };

    expect(isEncryptedPii(argsCreate.data.nome)).toBe(true);
    expect(isEncryptedPii(argsCreate.data.telefone)).toBe(true);
    expect(argsCreate.data.sexo).toBe('FEMININO');

    const nestedArgs = encryptWriteArgs(
      {
        data: {
          codigo: 'DCJ-001',
          participante: {
            create: {
              nome: 'Carlos Eduardo',
              telefone: null,
            },
          },
        },
      },
      'ParticipacaoEstudo'
    ) as { data: { codigo: string; participante: { create: Record<string, unknown> } } };

    expect(nestedArgs.data.codigo).toBe('DCJ-001');
    expect(isEncryptedPii(nestedArgs.data.participante.create.nome)).toBe(true);
    expect(nestedArgs.data.participante.create.telefone).toBeNull();
  });

  it('descriptografa leituras aninhadas profundas sem tocar em Estudo.nome ou Medicao.valorText', () => {
    const encryptedNome = encryptPii('Paciente Secreto');
    const encryptedTelefone = encryptPii('45988887777');
    const encryptedEmail = encryptPii('candidato@exemplo.com');

    const medicaoPayload = [
      {
        id: 1,
        valorText: 'Dor moderada ao movimento',
        visita: {
          id: 10,
          participacaoEstudo: {
            codigo: 'DCJ-001',
            estudo: {
              nome: 'Estudo Dor Lombar',
            },
            participante: {
              id: 5,
              nome: encryptedNome,
              telefone: encryptedTelefone,
            },
          },
        },
      },
    ];

    decryptResultRecursive(medicaoPayload, 'Medicao');
    expect(medicaoPayload[0]!.valorText).toBe('Dor moderada ao movimento');
    expect(medicaoPayload[0]!.visita.participacaoEstudo.estudo.nome).toBe('Estudo Dor Lombar');
    expect(medicaoPayload[0]!.visita.participacaoEstudo.participante.nome).toBe('Paciente Secreto');
    expect(medicaoPayload[0]!.visita.participacaoEstudo.participante.telefone).toBe('45988887777');

    const candidatoPayload = {
      id: 2,
      nome: encryptPii('Voluntário Triagem'),
      email: encryptedEmail,
      notasContato: encryptPii('Ligar à tarde'),
    };
    decryptResultRecursive(candidatoPayload, 'CandidatoEstudo');
    expect(candidatoPayload.nome).toBe('Voluntário Triagem');
    expect(candidatoPayload.email).toBe('candidato@exemplo.com');
    expect(candidatoPayload.notasContato).toBe('Ligar à tarde');
  });
});
