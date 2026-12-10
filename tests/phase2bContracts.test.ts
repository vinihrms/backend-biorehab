import { Papel, Sexo } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import ExportService from '../src/modules/export/services/ExportService';
import ParticipanteService from '../src/modules/participantes/services/ParticipanteService';
import { sanitizeParticipantByRole } from '../src/utils/participant-privacy';

describe('Onda 2B — Pseudonimização por Papel & Exportação Minimizada', () => {
  const participanteBase = {
    id: 10,
    nome: 'Maria Silva',
    telefone: '45999998888',
    sexo: Sexo.FEMININO,
    nascimento: new Date('1990-05-01T00:00:00.000Z'),
  };

  it('sanitizeParticipantByRole oculta nome/telefone de viewer, mantém nome para collector/interventionist e completo para gestores', () => {
    const asViewer = sanitizeParticipantByRole(participanteBase, Papel.viewer, false);
    expect(asViewer.nome).toBeNull();
    expect(asViewer.telefone).toBeNull();
    expect(asViewer.sexo).toBe(Sexo.FEMININO);

    const asCollector = sanitizeParticipantByRole(participanteBase, Papel.collector, false);
    expect(asCollector.nome).toBe('Maria Silva');
    expect(asCollector.telefone).toBeNull();

    const asInterventionist = sanitizeParticipantByRole(
      participanteBase,
      Papel.interventionist,
      false
    );
    expect(asInterventionist.nome).toBe('Maria Silva');
    expect(asInterventionist.telefone).toBeNull();

    const asStudyAdmin = sanitizeParticipantByRole(participanteBase, Papel.study_admin, false);
    expect(asStudyAdmin.nome).toBe('Maria Silva');
    expect(asStudyAdmin.telefone).toBe('45999998888');

    const asAdmin = sanitizeParticipantByRole(participanteBase, null, true);
    expect(asAdmin.nome).toBe('Maria Silva');
    expect(asAdmin.telefone).toBe('45999998888');
  });

  it('ParticipanteService bloqueia GET /api/participantes para usuário exclusivamente viewer', async () => {
    const service = new ParticipanteService() as unknown as {
      usuarioRepository: { findById: ReturnType<typeof vi.fn> };
      permissaoEstudoRepository: { findAllByUsuario: ReturnType<typeof vi.fn> };
      listar: ParticipanteService['listar'];
      getById: ParticipanteService['getById'];
    };

    service.usuarioRepository = {
      findById: vi.fn().mockResolvedValue({
        id: 99,
        isAdmin: false,
        canCreateStudy: false,
        deletedAt: null,
      }),
    };
    service.permissaoEstudoRepository = {
      findAllByUsuario: vi.fn().mockResolvedValue([{ estudoId: 1, papel: Papel.viewer }]),
    };

    await expect(service.listar(99)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.getById(10, 99)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('ExportService bloqueia incluirDataNascimento=true para study_admin/collector/viewer (restrito a owner/isAdmin)', async () => {
    const service = new ExportService() as unknown as {
      studyAuthorization: {
        estudoExiste: ReturnType<typeof vi.fn>;
        getBlindingVisibility: ReturnType<typeof vi.fn>;
      };
      exportar: ExportService['exportar'];
    };

    service.studyAuthorization = {
      estudoExiste: vi.fn().mockResolvedValue({ id: 1, estudoCego: false, cegamentoQuebradoEm: null }),
      getBlindingVisibility: vi.fn().mockResolvedValue({
        access: { usuario: { id: 5, isAdmin: false }, papel: Papel.study_admin },
        canViewAll: true,
        canViewOnlyUnblinded: false,
      }),
    };

    await expect(
      service.exportar(5, 1, {
        formato: 'csv',
        layout: 'long',
        separadorCsv: ';',
        formatoMultiEscolha: 'concatenado',
        incluirParticipantes: true,
        incluirDataNascimento: true,
        incluirGrupo: true,
        incluirVisitas: [],
        incluirVariaveis: [],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
