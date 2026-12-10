import { StatusEstudo } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import CegamentoService from '../src/modules/cegamento/services/CegamentoService';
import MedicaoService from '../src/modules/medicoes/services/MedicaoService';
import ParticipacaoEstudoService from '../src/modules/participacao_estudo/services/ParticipacaoEstudoService';
import {
  inscricaoPublicaSchema,
  salvarFormularioRecrutamentoSchema,
} from '../src/modules/recrutamento/schemas/recrutamento.schema';
import VisitaService from '../src/modules/visitas/services/VisitaService';
import prisma from '../src/config/prisma';

describe('Onda 3A — Gestão Formal de TCLE & Bloqueio Pós-Revogação', () => {
  it('valida versão e URL do TCLE no formulário de recrutamento e aceite obrigatório na inscrição', () => {
    const validForm = salvarFormularioRecrutamentoSchema.safeParse({
      titulo: 'Triagem Dor Lombar',
      tcleVersao: 'v2.1',
      tcleTexto: 'Termo de consentimento completo...',
      tcleUrl: 'https://unioeste.br/cep/tcle-v2.pdf',
    });
    expect(validForm.success).toBe(true);

    const invalidUrlForm = salvarFormularioRecrutamentoSchema.safeParse({
      titulo: 'Triagem Dor Lombar',
      tcleUrl: 'javascript:alert(1)',
    });
    expect(invalidUrlForm.success).toBe(false);

    const missingConsent = inscricaoPublicaSchema.safeParse({
      nome: 'Maria Voluntária',
      sexo: 'FEMININO',
      nascimento: '1992-04-15',
    });
    expect(missingConsent.success).toBe(false);
  });

  it('VisitaService.criar bloqueia com 409 CONSENT_REVOKED quando TCLE foi revogado', async () => {
    const service = new VisitaService() as unknown as {
      participacaoRepository: { buscaParticipacaoPorId: ReturnType<typeof vi.fn> };
      studyAuthorization: { canCollectMeasurements: ReturnType<typeof vi.fn> };
      criar: VisitaService['criar'];
    };

    service.participacaoRepository = {
      buscaParticipacaoPorId: vi.fn().mockResolvedValue({
        id: 50,
        estudoId: 7,
        deletedAt: null,
        tcleRevogadoEm: new Date('2026-12-01T00:00:00Z'),
      }),
    };
    service.studyAuthorization = {
      canCollectMeasurements: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      service.criar(1, 50, { tipoVisitaId: 1, data: new Date('2026-12-10') })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CONSENT_REVOKED',
    });
  });

  it('MedicaoService.criar bloqueia com 409 CONSENT_REVOKED quando TCLE foi revogado', async () => {
    const service = new MedicaoService() as unknown as {
      visitaRepository: { buscaVisitaPorId: ReturnType<typeof vi.fn> };
      studyAuthorization: { canCollectMeasurements: ReturnType<typeof vi.fn> };
      criar: MedicaoService['criar'];
    };

    service.visitaRepository = {
      buscaVisitaPorId: vi.fn().mockResolvedValue({
        id: 9,
        deletedAt: null,
        participacaoEstudo: {
          id: 50,
          estudoId: 7,
          deletedAt: null,
          tcleRevogadoEm: new Date('2026-12-01T00:00:00Z'),
          estudo: { id: 7, status: StatusEstudo.EM_ANDAMENTO },
        },
      }),
    };
    service.studyAuthorization = {
      canCollectMeasurements: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      service.criar(1, 9, { variavelId: 3, valorNum: 5 })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CONSENT_REVOKED',
    });
  });

  it('CegamentoService.criarIntervencao bloqueia com 409 CONSENT_REVOKED quando TCLE foi revogado', async () => {
    const service = new CegamentoService() as unknown as {
      studyAuthorization: { canManageInterventions: ReturnType<typeof vi.fn> };
      criarIntervencao: CegamentoService['criarIntervencao'];
    };

    vi.spyOn(prisma.participacaoEstudo, 'findFirst').mockResolvedValue({
      id: 50,
      estudoId: 7,
      tcleRevogadoEm: new Date('2026-12-01T00:00:00Z'),
      estudo: { id: 7, status: StatusEstudo.EM_ANDAMENTO },
      alocacao: { grupoEstudoId: 1 },
    } as never);

    service.studyAuthorization = {
      canManageInterventions: vi.fn().mockResolvedValue({ usuario: { nome: 'Fisio' } }),
    };

    await expect(
      service.criarIntervencao(1, 50, { data: new Date('2026-12-10') })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CONSENT_REVOKED',
    });
  });

  it('ParticipacaoEstudoService impede aceitar TCLE após revogação e impede revogação em estudo arquivado', async () => {
    const service = new ParticipacaoEstudoService() as unknown as {
      estudoExiste: ReturnType<typeof vi.fn>;
      studyAuthorization: { canLinkParticipant: ReturnType<typeof vi.fn> };
      participacaoEstudoRepository: { buscaParticipacao: ReturnType<typeof vi.fn> };
      aceitarTcle: ParticipacaoEstudoService['aceitarTcle'];
      revogarTcle: ParticipacaoEstudoService['revogarTcle'];
    };

    service.studyAuthorization = {
      canLinkParticipant: vi.fn().mockResolvedValue({ papel: 'owner', usuario: { isAdmin: false } }),
    };

    service.estudoExiste = vi.fn().mockResolvedValue({
      id: 7,
      status: StatusEstudo.EM_ANDAMENTO,
    });
    service.participacaoEstudoRepository = {
      buscaParticipacao: vi.fn().mockResolvedValue({
        id: 50,
        codigo: 'DJ-001',
        tcleRevogadoEm: new Date(),
      }),
    };

    await expect(
      service.aceitarTcle(1, 7, 42, { tcleVersao: 'v1.0' })
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONSENT_REVOKED' });

    service.estudoExiste = vi.fn().mockResolvedValue({
      id: 7,
      status: StatusEstudo.ARQUIVADO,
    });
    await expect(
      service.revogarTcle(1, 7, 42, { motivo: 'Solicitação do participante.' })
    ).rejects.toMatchObject({ statusCode: 409, code: 'STUDY_ARCHIVED' });
  });
});
