import ExcelJS from 'exceljs';
import { DataType, Papel, Sexo, StatusEstudo } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/config/prisma';
import ImportacaoService from '../src/modules/importacao/services/ImportacaoService';
import FormulaEvaluationService from '../src/modules/medicoes/services/FormulaEvaluationService';
import type { UploadedFile } from '../src/types/express';

async function buildPlanilhaSaltosBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('PRÉ-PÓS SALTOS');
  sheet.addRow(['Idverda', 'Nome', 'MOMENTO', 'Distância do salto horizontal (cm)']);
  for (let i = 1; i <= 36; i++) {
    const nome = `Voluntário ${i}`;
    sheet.addRow([i, nome, 'pré', 100 + i]);
    sheet.addRow([i, nome, 'pós', i === 6 ? '133,5' : 95 + i]);
  }
  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

function makeServiceWithAuth(estudo = {
  id: 10,
  sigla: 'SALT',
  status: StatusEstudo.EM_ANDAMENTO,
}) {
  const service = new ImportacaoService();
  const auth = (service as unknown as {
    studyAuthorization: {
      estudoExiste: ReturnType<typeof vi.fn>;
      canManageStudy: ReturnType<typeof vi.fn>;
    };
  }).studyAuthorization;

  auth.estudoExiste = vi.fn().mockResolvedValue(estudo);
  auth.canManageStudy = vi.fn().mockResolvedValue({
    usuario: { id: 7, nome: 'Pesquisador Teste', isAdmin: false },
    papel: Papel.owner,
  });

  return service;
}

describe('ImportacaoService — importação em lote, transação e validações', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('importa TESTE DE IMPORTAÇÃO.xlsx (72 linhas / 36 participantes / 72 visitas) em lote e com timeout estendido', async () => {
    const buffer = await buildPlanilhaSaltosBuffer();
    const file: UploadedFile = {
      fieldname: 'arquivo',
      originalname: 'TESTE DE IMPORTAÇÃO.xlsx',
      encoding: '7bit',
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: buffer.length,
      buffer,
    };

    const variaveis = [
      {
        id: 100,
        estudoId: 10,
        nome: 'Distância do salto horizontal (cm)',
        dataType: DataType.numeric,
        allowMultiple: false,
        options: null,
        ordem: 0,
        deletedAt: null,
      },
    ];
    const tiposVisita = [
      { id: 1, estudoId: 10, nome: 'Pré', ordem: 0, deletedAt: null },
      { id: 2, estudoId: 10, nome: 'Pós', ordem: 1, deletedAt: null },
    ];

    vi.spyOn(prisma.variavel, 'findMany').mockResolvedValue(variaveis as never);
    vi.spyOn(prisma.tipoVisita, 'findMany').mockResolvedValue(tiposVisita as never);
    vi.spyOn(prisma.participacaoEstudo, 'findMany').mockResolvedValue([] as never);

    const service = makeServiceWithAuth();
    const analise = await service.analisarArquivo(7, 10, file);

    expect(analise.totalLinhas).toBe(72);
    expect(analise.abaSelecionada).toBe('PRÉ-PÓS SALTOS');
    expect(analise.colunas).toEqual([
      'Idverda',
      'Nome',
      'MOMENTO',
      'Distância do salto horizontal (cm)',
    ]);

    const payload = {
      sessionId: analise.sessionId,
      aba: analise.abaSelecionada,
      layout: 'long' as const,
      politicaConflito: 'pular' as const,
      pularLinhasInvalidas: true,
      permitirCriarEstrutura: false,
      novasVariaveis: [],
      novosTiposVisita: [],
      mapeamento: [
        { coluna: 'Idverda', destino: 'participante_codigo' as const },
        { coluna: 'Nome', destino: 'participante_nome' as const },
        { coluna: 'MOMENTO', destino: 'visita_tipo' as const },
        {
          coluna: 'Distância do salto horizontal (cm)',
          destino: 'variavel' as const,
          variavelId: 100,
        },
      ],
    };

    const validacao = await service.validar(7, 10, payload);
    expect(validacao.valido).toBe(true);
    expect(validacao.resumo.linhasValidas).toBe(72);
    expect(validacao.resumo.participantesNovosEstimados).toBe(36);
    expect(validacao.resumo.visitasEstimadas).toBe(72);
    expect(validacao.resumo.medicoesEstimadas).toBe(72);

    let nextPartId = 1;
    let nextVisitaId = 1;
    const createdVisitas: Array<{
      id: number;
      participacaoEstudoId: number;
      tipoVisitaId: number;
      deletedAt: null;
    }> = [];
    const createdMedicoes: Array<Record<string, unknown>> = [];

    const txMock = {
      variavel: {
        findMany: vi.fn().mockResolvedValue(variaveis),
        create: vi.fn(),
      },
      tipoVisita: {
        findMany: vi.fn().mockResolvedValue(tiposVisita),
        create: vi.fn(),
      },
      participacaoEstudo: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockImplementation(async ({ data }) => {
          const id = nextPartId++;
          return {
            id,
            estudoId: data.estudo?.connect?.id ?? 10,
            codigo: data.codigo,
            tcleRevogadoEm: null,
            participante: {
              id: id + 1000,
              nome: data.participante.create.nome,
              telefone: data.participante.create.telefone,
              sexo: data.participante.create.sexo,
              nascimento: data.participante.create.nascimento,
            },
          };
        }),
      },
      visita: {
        findMany: vi.fn().mockImplementation(async ({ where }) => {
          if (where?.participacaoEstudoId?.in) {
            return createdVisitas;
          }
          return [];
        }),
        createMany: vi.fn().mockImplementation(async ({ data }) => {
          for (const item of data) {
            createdVisitas.push({
              id: nextVisitaId++,
              participacaoEstudoId: item.participacaoEstudoId,
              tipoVisitaId: item.tipoVisitaId,
              deletedAt: null,
            });
          }
          return { count: data.length };
        }),
        update: vi.fn(),
      },
      medicao: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn().mockImplementation(async ({ data }) => {
          createdMedicoes.push(...data);
          return { count: data.length };
        }),
        update: vi.fn(),
      },
      importacaoLog: {
        create: vi.fn().mockImplementation(async ({ data }) => ({ id: 99, ...data })),
      },
    };

    const txSpy = vi
      .spyOn(prisma, '$transaction')
      .mockImplementation((async (fn: any) => fn(txMock)) as any);
    const recalcSpy = vi.spyOn(FormulaEvaluationService, 'recalcularVisita');

    const log = await service.confirmar(7, 10, payload);

    // Transação configurada com timeout estendido (evita P2028 após 5s)
    expect(txSpy).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        maxWait: expect.any(Number),
        timeout: expect.any(Number),
      })
    );
    const txOptions = txSpy.mock.calls[0]?.[1] as { timeout: number; maxWait: number };
    expect(txOptions.timeout).toBeGreaterThanOrEqual(60_000);

    // Inserção em lote (1 createMany para visitas + 1 createMany para medições)
    expect(txMock.participacaoEstudo.create).toHaveBeenCalledTimes(36);
    expect(txMock.visita.createMany).toHaveBeenCalledTimes(1);
    expect(txMock.medicao.createMany).toHaveBeenCalledTimes(1);
    expect(createdVisitas).toHaveLength(72);
    expect(createdMedicoes).toHaveLength(72);

    // Verifica conversão de decimal pt-BR ("133,5" -> 133.5)
    expect(createdMedicoes.some((m) => m.valorNum === 133.5)).toBe(true);

    // Estudo sem variáveis calculadas não dispara recálculo N+1
    expect(recalcSpy).not.toHaveBeenCalled();

    expect(log).toMatchObject({
      participantesCriados: 36,
      visitasCriadas: 72,
      medicoesCriadas: 72,
      linhasIgnoradas: 0,
    });
  });

  it('evita colisão P2002 quando código existe em participação soft-deleted e valida limites de colunas', async () => {
    const csv = [
      'Codigo;Nome;Visita;Valor;Nascimento',
      '1;João Novo;Pré;120;10/05/1990',
      'CODIGO_MUITO_LONGO_QUE_EXCEDE_20_CHARS;Maria Erro;Pré;100;10/05/1990',
      '2;Pedro Overflow;Pré;1500000;10/05/1990',
      '3;Ana Data Ruim;Pré;80;01/01/0500',
    ].join('\n');

    const file: UploadedFile = {
      fieldname: 'arquivo',
      originalname: 'edge-cases.csv',
      encoding: '7bit',
      mimetype: 'text/csv',
      size: Buffer.byteLength(csv),
      buffer: Buffer.from(csv, 'utf8'),
    };

    const variaveis = [
      {
        id: 10,
        estudoId: 10,
        nome: 'Valor',
        dataType: DataType.numeric,
        allowMultiple: false,
        options: null,
        ordem: 0,
        deletedAt: null,
      },
    ];
    const tiposVisita = [{ id: 1, estudoId: 10, nome: 'Pré', ordem: 0, deletedAt: null }];

    vi.spyOn(prisma.variavel, 'findMany').mockResolvedValue(variaveis as never);
    vi.spyOn(prisma.tipoVisita, 'findMany').mockResolvedValue(tiposVisita as never);
    vi.spyOn(prisma.participacaoEstudo, 'findMany').mockResolvedValue([] as never);

    const service = makeServiceWithAuth();
    const analise = await service.analisarArquivo(7, 10, file);

    const payload = {
      sessionId: analise.sessionId,
      layout: 'long' as const,
      politicaConflito: 'pular' as const,
      pularLinhasInvalidas: true,
      permitirCriarEstrutura: false,
      novasVariaveis: [],
      novosTiposVisita: [],
      mapeamento: [
        { coluna: 'Codigo', destino: 'participante_codigo' as const },
        { coluna: 'Nome', destino: 'participante_nome' as const },
        { coluna: 'Visita', destino: 'visita_tipo' as const },
        { coluna: 'Valor', destino: 'variavel' as const, variavelId: 10 },
        { coluna: 'Nascimento', destino: 'participante_nascimento' as const },
      ],
    };

    const validacao = await service.validar(7, 10, payload);
    expect(validacao.valido).toBe(false);
    expect(validacao.resumo.linhasValidas).toBe(1);
    expect(validacao.resumo.linhasComErro).toBe(3);
    expect(validacao.erros.map((e) => e.mensagem)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('limite de 20 caracteres'),
        expect.stringContaining('limite suportado'),
        expect.stringContaining('Data de nascimento inválida'),
      ])
    );

    // Na confirmação, o código "1" já existe em uma participação soft-deleted (deletedAt != null)
    const txMock = {
      variavel: { findMany: vi.fn().mockResolvedValue(variaveis), create: vi.fn() },
      tipoVisita: { findMany: vi.fn().mockResolvedValue(tiposVisita), create: vi.fn() },
      participacaoEstudo: {
        findMany: vi.fn().mockImplementation(async ({ where, select }) => {
          if (select?.codigo) {
            return [{ codigo: '1' }, { codigo: 'SALT-001' }];
          }
          if (where?.deletedAt === null) {
            return [];
          }
          return [];
        }),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: 50,
          estudoId: data.estudo?.connect?.id ?? 10,
          codigo: data.codigo,
          tcleRevogadoEm: null,
          participante: {
            id: 500,
            nome: data.participante.create.nome,
            sexo: Sexo.OUTRO,
            nascimento: data.participante.create.nascimento,
          },
        })),
      },
      visita: {
        findMany: vi.fn().mockImplementation(async ({ where }) => {
          if (where?.participacaoEstudoId?.in) {
            return [{ id: 70, participacaoEstudoId: 50, tipoVisitaId: 1, deletedAt: null }];
          }
          return [];
        }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn(),
      },
      medicao: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn(),
      },
      importacaoLog: {
        create: vi.fn().mockImplementation(async ({ data }) => ({ id: 100, ...data })),
      },
    };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => fn(txMock)) as any);

    const log = await service.confirmar(7, 10, payload);
    // Deve gerar SALT-002 pois "1" e "SALT-001" já estavam ocupados (inclusive soft-deleted)
    expect(txMock.participacaoEstudo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          codigo: 'SALT-002',
        }),
      })
    );
    expect(log).toMatchObject({
      participantesCriados: 1,
      visitasCriadas: 1,
      medicoesCriadas: 1,
      linhasIgnoradas: 3,
    });
  });

  it('cria automaticamente tipos de visita da coluna visita_tipo no layout long quando permitirCriarEstrutura está ativo', async () => {
    const buffer = await buildPlanilhaSaltosBuffer();
    const file: UploadedFile = {
      fieldname: 'arquivo',
      originalname: 'TESTE DE IMPORTAÇÃO.xlsx',
      encoding: '7bit',
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: buffer.length,
      buffer,
    };

    const variaveis = [
      {
        id: 100,
        estudoId: 10,
        nome: 'Distância do salto horizontal (cm)',
        dataType: DataType.numeric,
        allowMultiple: false,
        options: null,
        ordem: 0,
        deletedAt: null,
      },
    ];

    // Estudo ainda sem tipos de visita cadastrados
    vi.spyOn(prisma.variavel, 'findMany').mockResolvedValue(variaveis as never);
    vi.spyOn(prisma.tipoVisita, 'findMany').mockResolvedValue([] as never);
    vi.spyOn(prisma.participacaoEstudo, 'findMany').mockResolvedValue([] as never);

    const service = makeServiceWithAuth();
    const analise = await service.analisarArquivo(7, 10, file);

    const basePayload = {
      sessionId: analise.sessionId,
      aba: analise.abaSelecionada,
      layout: 'long' as const,
      politicaConflito: 'pular' as const,
      pularLinhasInvalidas: true,
      novasVariaveis: [],
      novosTiposVisita: [],
      mapeamento: [
        { coluna: 'Idverda', destino: 'participante_codigo' as const },
        { coluna: 'Nome', destino: 'participante_nome' as const },
        { coluna: 'MOMENTO', destino: 'visita_tipo' as const },
        {
          coluna: 'Distância do salto horizontal (cm)',
          destino: 'variavel' as const,
          variavelId: 100,
        },
      ],
    };

    // Sem permitirCriarEstrutura -> orienta habilitar a opção
    const semPermissao = await service.validar(7, 10, {
      ...basePayload,
      permitirCriarEstrutura: false,
    });
    expect(semPermissao.valido).toBe(false);
    expect(semPermissao.resumo.linhasValidas).toBe(0);
    expect(semPermissao.erros[0]?.mensagem).toContain('Permitir criar novas variáveis ou tipos de visita');

    // Com permitirCriarEstrutura -> detecta automaticamente "pré" e "pós"
    const comPermissao = await service.validar(7, 10, {
      ...basePayload,
      permitirCriarEstrutura: true,
    });
    expect(comPermissao.valido).toBe(true);
    expect(comPermissao.resumo.linhasValidas).toBe(72);
    expect(comPermissao.resumo.novosTiposVisitaCriar).toBe(2);

    let nextTvId = 1;
    let nextPartId = 1;
    let nextVisitaId = 1;
    const createdVisitas: Array<{
      id: number;
      participacaoEstudoId: number;
      tipoVisitaId: number;
      deletedAt: null;
    }> = [];

    const txMock = {
      variavel: { findMany: vi.fn().mockResolvedValue(variaveis), create: vi.fn() },
      tipoVisita: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: nextTvId++,
          ...data,
        })),
      },
      participacaoEstudo: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockImplementation(async ({ data }) => {
          const id = nextPartId++;
          return {
            id,
            estudoId: 10,
            codigo: data.codigo,
            tcleRevogadoEm: null,
            participante: {
              id: id + 1000,
              nome: data.participante.create.nome,
              sexo: data.participante.create.sexo,
              nascimento: data.participante.create.nascimento,
            },
          };
        }),
      },
      visita: {
        findMany: vi.fn().mockImplementation(async ({ where }) =>
          where?.participacaoEstudoId?.in ? createdVisitas : []
        ),
        createMany: vi.fn().mockImplementation(async ({ data }) => {
          for (const item of data) {
            createdVisitas.push({
              id: nextVisitaId++,
              participacaoEstudoId: item.participacaoEstudoId,
              tipoVisitaId: item.tipoVisitaId,
              deletedAt: null,
            });
          }
          return { count: data.length };
        }),
        update: vi.fn(),
      },
      medicao: {
        findMany: vi.fn().mockResolvedValue([]),
        createMany: vi.fn().mockImplementation(async ({ data }) => ({ count: data.length })),
        update: vi.fn(),
      },
      importacaoLog: {
        create: vi.fn().mockImplementation(async ({ data }) => ({ id: 101, ...data })),
      },
    };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => fn(txMock)) as any);

    const log = await service.confirmar(7, 10, {
      ...basePayload,
      permitirCriarEstrutura: true,
    });

    expect(txMock.tipoVisita.create).toHaveBeenCalledTimes(2);
    expect(txMock.tipoVisita.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: expect.objectContaining({ nome: 'pré' }) })
    );
    expect(txMock.tipoVisita.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ data: expect.objectContaining({ nome: 'pós' }) })
    );
    expect(log).toMatchObject({
      participantesCriados: 36,
      visitasCriadas: 72,
      medicoesCriadas: 72,
    });
  });
});
