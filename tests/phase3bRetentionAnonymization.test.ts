import { Sexo, StatusEstudo, Papel } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/config/prisma';
import auditService from '../src/modules/auditoria/AuditService';
import studyAnonymizationService from '../src/modules/estudos/services/StudyAnonymizationService';
import ExportBuilder from '../src/modules/export/Builders/ExportBuilder';
import ExportService from '../src/modules/export/services/ExportService';
import { CandidatoRetencaoService } from '../src/modules/recrutamento/services/CandidatoRetencaoService';

describe('Onda 3B — Anonimização Irreversível & Retenção CONSORT', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('StudyAnonymizationService valida ARQUIVADO, idempotência e confirmação de sigla', async () => {
    const authSpy = (
      studyAnonymizationService as unknown as {
        studyAuthorization: {
          estudoExiste: ReturnType<typeof vi.fn>;
          canAnonymizeStudy: ReturnType<typeof vi.fn>;
        };
      }
    ).studyAuthorization;

    authSpy.canAnonymizeStudy = vi.fn().mockResolvedValue({
      usuario: { id: 1, isAdmin: false },
      papel: Papel.owner,
    });

    authSpy.estudoExiste = vi.fn().mockResolvedValue({
      id: 10,
      sigla: 'BIO26',
      status: StatusEstudo.EM_ANDAMENTO,
      anonimizadoEm: null,
    });

    await expect(
      studyAnonymizationService.anonimizarEstudo(1, 10, 'BIO26')
    ).rejects.toMatchObject({ code: 'STUDY_NOT_ARCHIVED' });

    authSpy.estudoExiste = vi.fn().mockResolvedValue({
      id: 10,
      sigla: 'BIO26',
      status: StatusEstudo.ARQUIVADO,
      anonimizadoEm: new Date('2026-12-01T10:00:00.000Z'),
    });

    await expect(
      studyAnonymizationService.anonimizarEstudo(1, 10, 'BIO26')
    ).rejects.toMatchObject({ code: 'STUDY_ALREADY_ANONYMIZED' });

    authSpy.estudoExiste = vi.fn().mockResolvedValue({
      id: 10,
      sigla: 'BIO26',
      status: StatusEstudo.ARQUIVADO,
      anonimizadoEm: null,
    });

    await expect(
      studyAnonymizationService.anonimizarEstudo(1, 10, 'ERRADA')
    ).rejects.toMatchObject({ code: 'INVALID_CONFIRMATION' });
  });

  it('StudyAnonymizationService congela idade/sexo, desvincula participações, preserva participante compartilhado e apaga apenas órfãos', async () => {
    const authSpy = (
      studyAnonymizationService as unknown as {
        studyAuthorization: {
          estudoExiste: ReturnType<typeof vi.fn>;
          canAnonymizeStudy: ReturnType<typeof vi.fn>;
        };
      }
    ).studyAuthorization;

    authSpy.estudoExiste = vi.fn().mockResolvedValue({
      id: 10,
      sigla: 'BIO26',
      status: StatusEstudo.ARQUIVADO,
      anonimizadoEm: null,
    });
    authSpy.canAnonymizeStudy = vi.fn().mockResolvedValue({
      usuario: { id: 1, isAdmin: false },
      papel: Papel.owner,
    });

    const txMock = {
      participacaoEstudo: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 101,
            participanteId: 501,
            anonimizadoEm: null,
            participante: {
              id: 501,
              sexo: Sexo.FEMININO,
              nascimento: new Date('1990-01-01T00:00:00.000Z'),
            },
            visitas: [
              { id: 1001, data: new Date('2026-06-15T00:00:00.000Z') },
            ],
          },
          {
            id: 102,
            participanteId: 502,
            anonimizadoEm: null,
            participante: {
              id: 502,
              sexo: Sexo.MASCULINO,
              nascimento: new Date('1985-01-01T00:00:00.000Z'),
            },
            visitas: [],
          },
        ]),
        update: vi.fn().mockResolvedValue({}),
        // 501 é órfão (0 restantes); 502 participa de outro estudo (1 restante)
        count: vi.fn().mockImplementation(async ({ where }) => (where.participanteId === 501 ? 0 : 1)),
      },
      visita: {
        update: vi.fn().mockResolvedValue({}),
      },
      candidatoEstudo: {
        deleteMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
      participante: {
        delete: vi.fn().mockResolvedValue({}),
      },
      estudo: {
        update: vi.fn().mockResolvedValue({
          id: 10,
          sigla: 'BIO26',
          status: StatusEstudo.ARQUIVADO,
          anonimizadoEm: new Date(),
        }),
      },
    };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => fn(txMock)) as any);
    const auditSpy = vi.spyOn(auditService, 'registrar').mockResolvedValue({} as any);

    const result = await studyAnonymizationService.anonimizarEstudo(1, 10, ' BIO26 ');

    expect(result.participacoesAnonimizadas).toBe(2);
    expect(result.participantesOrfaosRemovidos).toBe(1);
    expect(result.candidatosExpurgados).toBe(3);

    expect(txMock.visita.update).toHaveBeenCalledTimes(1);
    expect(txMock.visita.update.mock.calls[0]?.[0]?.data?.idadeAnosCongelada).toBeGreaterThan(36);
    expect(txMock.participacaoEstudo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 101 },
        data: expect.objectContaining({
          sexoCongelado: Sexo.FEMININO,
          participanteId: null,
        }),
      })
    );
    expect(txMock.participante.delete).toHaveBeenCalledTimes(1);
    expect(txMock.participante.delete).toHaveBeenCalledWith({ where: { id: 501 } });
    expect(txMock.estudo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 10 },
        data: expect.objectContaining({
          anonimizadoPorId: 1,
          consortExpurgados: { increment: 3 },
        }),
      })
    );
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        acao: 'STUDY_ANONYMIZED',
        estudoId: 10,
      })
    );
  });

  it('ExportBuilder utiliza sexoCongelado e idadeAnosCongelada após anonimização (long e wide)', () => {
    const builder = new ExportBuilder();
    const estudo = {
      tipoVisitas: [{ id: 1, nome: 'T0' }],
      variaveis: [],
      grupos: [],
      participacoes: [
        {
          id: 1,
          codigo: 'P001',
          participanteId: null,
          participante: null,
          sexoCongelado: Sexo.FEMININO,
          alocacao: null,
          visitas: [
            {
              id: 11,
              tipoVisitaId: 1,
              tipoVisita: { id: 1, nome: 'T0' },
              data: new Date('2026-06-15T00:00:00.000Z'),
              idadeAnosCongelada: 42.75,
              medicoes: [],
            },
          ],
        },
      ],
    };

    const longDataset = builder.montar(
      estudo,
      {
        formato: 'csv',
        layout: 'long',
        separadorCsv: ';',
        formatoMultiEscolha: 'concatenado',
        incluirParticipantes: true,
        incluirDataNascimento: false,
        incluirGrupo: false,
        incluirVisitas: [],
        incluirVariaveis: [],
      },
      { canViewAll: true, canViewOnlyUnblinded: false }
    );

    expect(longDataset.linhas[0]).toMatchObject({
      codigo: 'P001',
      sexo: Sexo.FEMININO,
      idade_anos: 42.75,
    });

    const wideDataset = builder.montar(
      estudo,
      {
        formato: 'csv',
        layout: 'wide',
        separadorCsv: ';',
        formatoMultiEscolha: 'concatenado',
        incluirParticipantes: true,
        incluirDataNascimento: false,
        incluirGrupo: false,
        incluirVisitas: [],
        incluirVariaveis: [],
      },
      { canViewAll: true, canViewOnlyUnblinded: false }
    );

    expect(wideDataset.linhas[0]).toMatchObject({
      codigo: 'P001',
      sexo: Sexo.FEMININO,
      idade_anos: 42.75,
    });
  });

  it('ExportService bloqueia incluirDataNascimento em estudo anonimizado com 409 STUDY_ANONYMIZED', async () => {
    const service = new ExportService() as unknown as {
      studyAuthorization: {
        estudoExiste: ReturnType<typeof vi.fn>;
        getBlindingVisibility: ReturnType<typeof vi.fn>;
      };
      exportar: ExportService['exportar'];
    };

    service.studyAuthorization = {
      estudoExiste: vi.fn().mockResolvedValue({
        id: 1,
        estudoCego: false,
        cegamentoQuebradoEm: null,
        anonimizadoEm: new Date('2026-12-01T00:00:00.000Z'),
      }),
      getBlindingVisibility: vi.fn().mockResolvedValue({
        access: { usuario: { id: 1, isAdmin: false }, papel: Papel.owner },
        canViewAll: true,
        canViewOnlyUnblinded: false,
      }),
    };

    await expect(
      service.exportar(1, 1, {
        formato: 'csv',
        layout: 'long',
        separadorCsv: ';',
        formatoMultiEscolha: 'concatenado',
        incluirParticipantes: true,
        incluirDataNascimento: true,
        incluirGrupo: false,
        incluirVisitas: [],
        incluirVariaveis: [],
      })
    ).rejects.toMatchObject({ code: 'STUDY_ANONYMIZED' });
  });

  it('CandidatoRetencaoService expurga candidatos expirados por estudo e atualiza contadores CONSORT', async () => {
    const retencao = new CandidatoRetencaoService();

    vi.spyOn(prisma.candidatoEstudo, 'findMany').mockResolvedValue([
      { id: 1, estudoId: 10 },
      { id: 2, estudoId: 10 },
      { id: 3, estudoId: 20 },
    ] as any);

    const txMock = {
      candidatoEstudo: {
        deleteMany: vi.fn().mockImplementation(async ({ where }) => ({
          count: Array.isArray(where.id?.in) ? where.id.in.length : 0,
        })),
      },
      estudo: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => fn(txMock)) as any);
    const auditSpy = vi.spyOn(auditService, 'registrar').mockResolvedValue({} as any);

    const res = await retencao.executarExpurgo(99);

    expect(res.totalExpurgados).toBe(3);
    expect(res.estudosAfetados).toBe(2);
    expect(res.detalhes).toEqual([
      { estudoId: 10, quantidadeExpurgada: 2 },
      { estudoId: 20, quantidadeExpurgada: 1 },
    ]);
    expect(txMock.estudo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 10 },
        data: expect.objectContaining({
          consortExpurgados: { increment: 2 },
        }),
      })
    );
    expect(auditSpy).toHaveBeenCalledTimes(2);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        acao: 'CANDIDATES_PURGED',
        usuarioId: 99,
      })
    );
  });
});
