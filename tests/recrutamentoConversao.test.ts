import { Papel, Sexo, StatusCandidato, StatusEstudo } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/config/prisma';
import auditService from '../src/modules/auditoria/AuditService';
import RecrutamentoService from '../src/modules/recrutamento/services/RecrutamentoService';

function makeService() {
  const service = new RecrutamentoService();
  const auth = (service as unknown as {
    studyAuthorization: {
      estudoExiste: ReturnType<typeof vi.fn>;
      canLinkParticipant: ReturnType<typeof vi.fn>;
    };
  }).studyAuthorization;

  auth.estudoExiste = vi.fn().mockResolvedValue({
    id: 7,
    sigla: 'BIO',
    status: StatusEstudo.EM_ANDAMENTO,
  });
  auth.canLinkParticipant = vi.fn().mockResolvedValue({
    usuario: { id: 1, nome: 'Pesquisador', isAdmin: false },
    papel: Papel.owner,
  });

  return service;
}

describe('RecrutamentoService.converterEmParticipante — vínculo com participante existente', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('vincula candidato a um participante já existente sem criar duplicata em participantes', async () => {
    const tcleAceitoEm = new Date('2026-12-10T12:00:00Z');
    vi.spyOn(prisma.candidatoEstudo, 'findFirst').mockResolvedValue({
      id: 10,
      estudoId: 7,
      nome: 'João',
      telefone: '45999112233',
      sexo: Sexo.MASCULINO,
      nascimento: new Date('1995-05-10T00:00:00Z'),
      status: StatusCandidato.PENDENTE,
      participanteId: null,
      tcleVersao: 'v1.0',
      tcleAceitoEm,
    } as never);

    const txMock = {
      participante: {
        findFirst: vi.fn().mockResolvedValue({
          id: 88,
          nome: 'João Silva Completo',
          deletedAt: null,
        }),
        create: vi.fn(),
      },
      participacaoEstudo: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([{ codigo: 'BIO-001' }]),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: 300,
          ...data,
          participante: { id: 88, nome: 'João Silva Completo' },
        })),
        update: vi.fn(),
      },
      candidatoEstudo: {
        update: vi.fn().mockImplementation(async ({ data }) => ({ id: 10, ...data })),
      },
      estudo: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => fn(txMock)) as any);
    const auditSpy = vi.spyOn(auditService, 'registrar').mockResolvedValue({} as never);

    const service = makeService();
    const res = await service.converterEmParticipante(1, 7, 10, { participanteId: 88 });

    expect(txMock.participante.create).not.toHaveBeenCalled();
    expect(txMock.participacaoEstudo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          estudoId: 7,
          participanteId: 88,
          codigo: 'BIO-002',
          tcleVersao: 'v1.0',
          tcleAceitoEm,
        }),
      })
    );
    expect(res.candidato).toMatchObject({
      status: StatusCandidato.APROVADO,
      participanteId: 88,
    });
    expect(txMock.estudo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ consortAprovados: { increment: 1 } }),
      })
    );
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        acao: 'CANDIDATE_CONVERTED',
        metadados: expect.objectContaining({
          vinculadoExistente: true,
          participacaoExistente: false,
        }),
      })
    );
  });

  it('reaproveita ParticipacaoEstudo já existente neste estudo e registra TCLE pendente', async () => {
    const tcleAceitoEm = new Date('2026-12-10T12:00:00Z');
    vi.spyOn(prisma.candidatoEstudo, 'findFirst').mockResolvedValue({
      id: 11,
      estudoId: 7,
      nome: 'Maria',
      status: StatusCandidato.CONTATADO,
      participanteId: null,
      tcleVersao: 'v2.0',
      tcleAceitoEm,
    } as never);

    const txMock = {
      participante: {
        findFirst: vi.fn().mockResolvedValue({ id: 90, nome: 'Maria Oliveira', deletedAt: null }),
        create: vi.fn(),
      },
      participacaoEstudo: {
        findUnique: vi.fn().mockResolvedValue({
          id: 400,
          estudoId: 7,
          participanteId: 90,
          codigo: 'BIO-005',
          deletedAt: null,
          tcleAceitoEm: null,
          tcleRevogadoEm: null,
          participante: { id: 90, nome: 'Maria Oliveira' },
        }),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({
          id: 400,
          estudoId: 7,
          participanteId: 90,
          codigo: 'BIO-005',
          tcleVersao: 'v2.0',
          tcleAceitoEm,
          participante: { id: 90, nome: 'Maria Oliveira' },
        }),
      },
      candidatoEstudo: {
        update: vi.fn().mockResolvedValue({ id: 11, status: StatusCandidato.APROVADO, participanteId: 90 }),
      },
      estudo: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) => fn(txMock)) as any);
    vi.spyOn(auditService, 'registrar').mockResolvedValue({} as never);

    const service = makeService();
    const res = await service.converterEmParticipante(1, 7, 11, { participanteId: 90 });

    expect(txMock.participacaoEstudo.create).not.toHaveBeenCalled();
    expect(txMock.participacaoEstudo.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 400 },
        data: expect.objectContaining({ tcleVersao: 'v2.0', tcleAceitoEm }),
      })
    );
    expect(res.participacao.codigo).toBe('BIO-005');
  });

  it('retorna 404 quando participanteId informado não existe e 409 quando TCLE já foi revogado', async () => {
    vi.spyOn(prisma.candidatoEstudo, 'findFirst').mockResolvedValue({
      id: 12,
      estudoId: 7,
      nome: 'Carlos',
      status: StatusCandidato.PENDENTE,
      participanteId: null,
    } as never);

    const service = makeService();

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) =>
      fn({
        participante: { findFirst: vi.fn().mockResolvedValue(null) },
      })
    ) as any);

    await expect(
      service.converterEmParticipante(1, 7, 12, { participanteId: 999 })
    ).rejects.toMatchObject({ statusCode: 404, code: 'PARTICIPANTE_NOT_FOUND' });

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: any) =>
      fn({
        participante: { findFirst: vi.fn().mockResolvedValue({ id: 77, deletedAt: null }) },
        participacaoEstudo: {
          findUnique: vi.fn().mockResolvedValue({
            id: 500,
            tcleRevogadoEm: new Date('2026-12-01T00:00:00Z'),
          }),
        },
      })
    ) as any);

    await expect(
      service.converterEmParticipante(1, 7, 12, { participanteId: 77 })
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONSENT_REVOKED' });
  });
});
