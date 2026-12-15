import { Papel, StatusCandidato, StatusEstudo } from '@prisma/client';
import { BaseRepository } from '../../../repositories/base.repository';

export type AccessibleStudyRow = {
  id: number;
  nome: string;
  sigla: string;
  status: StatusEstudo;
  estudoCego: boolean;
  cegamentoQuebradoEm: Date | null;
  meuPapel: Papel | null;
};

type DashboardAggregateParams = {
  isAdmin: boolean;
  canWriteParticipants: boolean;
  writableStudyIds: number[];
  studyIds: number[];
  runningStudyIds: number[];
  linkableStudyIds: number[];
  planningManagedStudyIds: number[];
  sevenDaysAgo: Date;
};

class DashboardRepository extends BaseRepository {
  /**
   * Lista os estudos ativos acessíveis ao usuário com os metadados mínimos
   * necessários para calcular os blocos do dashboard.
   */
  async findAccessibleStudies(userId: number, isAdmin: boolean): Promise<AccessibleStudyRow[]> {
    const estudos = await this.prisma.estudo.findMany({
      where: {
        deletedAt: null,
        ...(!isAdmin
          ? {
              permissoes: {
                some: {
                  usuarioId: userId,
                  deletedAt: null,
                },
              },
            }
          : {}),
      },
      select: {
        id: true,
        nome: true,
        sigla: true,
        status: true,
        estudoCego: true,
        cegamentoQuebradoEm: true,
        permissoes: {
          where: {
            usuarioId: userId,
            deletedAt: null,
          },
          select: {
            papel: true,
          },
        },
      },
      orderBy: { id: 'asc' },
    });

    return estudos.map(({ permissoes, ...estudo }) => ({
      ...estudo,
      meuPapel: permissoes[0]?.papel ?? null,
    }));
  }

  /**
   * Executa em paralelo todas as consultas agregadas e a atividade recente
   * respeitando escopo do usuário, regras de cegamento e soft-delete.
   */
  async getDashboardMetrics(params: DashboardAggregateParams) {
    const {
      isAdmin,
      canWriteParticipants,
      writableStudyIds,
      studyIds,
      runningStudyIds,
      linkableStudyIds,
      planningManagedStudyIds,
      sevenDaysAgo,
    } = params;
    const hasStudies = studyIds.length > 0;

    const participanteScopeFilters = [
      ...(writableStudyIds.length > 0
        ? [{ participacoes: { some: { estudoId: { in: writableStudyIds }, deletedAt: null } } }]
        : []),
      ...(canWriteParticipants ? [{ participacoes: { none: { deletedAt: null } } }] : []),
    ];

    const [
      participantesBaseTotal,
      visitasUltimos7Dias,
      medicoesUltimos7Dias,
      usuariosPendentes,
      candidatosAgrupados,
      variaveisAgrupadas,
      tiposVisitaAgrupados,
      ultimasVisitasRaw,
      agendaEstudosRaw,
    ] = await Promise.all([
      isAdmin
        ? this.prisma.participante.count({
            where: { deletedAt: null },
          })
        : participanteScopeFilters.length > 0
          ? this.prisma.participante.count({
              where: {
                deletedAt: null,
                OR: participanteScopeFilters,
              },
            })
          : Promise.resolve(0),
      hasStudies
        ? this.prisma.visita.count({
            where: {
              deletedAt: null,
              createdAt: { gte: sevenDaysAgo },
              tipoVisita: { deletedAt: null },
              participacaoEstudo: {
                deletedAt: null,
                estudoId: { in: studyIds },
                OR: [{ participanteId: null }, { participante: { deletedAt: null } }],
              },
            },
          })
        : Promise.resolve(0),
      hasStudies
        ? this.prisma.medicao.count({
            where: {
              deletedAt: null,
              createdAt: { gte: sevenDaysAgo },
              variavel: { deletedAt: null },
              visita: {
                deletedAt: null,
                tipoVisita: { deletedAt: null },
                participacaoEstudo: {
                  deletedAt: null,
                  estudoId: { in: studyIds },
                  OR: [{ participanteId: null }, { participante: { deletedAt: null } }],
                },
              },
            },
          })
        : Promise.resolve(0),
      isAdmin
        ? this.prisma.usuario.count({
            where: {
              isActive: false,
              deletedAt: null,
              emailVerifiedAt: { not: null },
            },
          })
        : Promise.resolve(null),
      linkableStudyIds.length > 0
        ? this.prisma.candidatoEstudo.groupBy({
            by: ['estudoId'],
            where: {
              estudoId: { in: linkableStudyIds },
              status: StatusCandidato.PENDENTE,
            },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      planningManagedStudyIds.length > 0
        ? this.prisma.variavel.groupBy({
            by: ['estudoId'],
            where: {
              estudoId: { in: planningManagedStudyIds },
              deletedAt: null,
            },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      planningManagedStudyIds.length > 0
        ? this.prisma.tipoVisita.groupBy({
            by: ['estudoId'],
            where: {
              estudoId: { in: planningManagedStudyIds },
              deletedAt: null,
            },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      hasStudies
        ? this.prisma.visita.findMany({
            where: {
              deletedAt: null,
              tipoVisita: { deletedAt: null },
              participacaoEstudo: {
                deletedAt: null,
                estudoId: { in: studyIds },
                OR: [{ participanteId: null }, { participante: { deletedAt: null } }],
                estudo: { deletedAt: null },
              },
            },
            orderBy: [{ data: 'desc' }, { createdAt: 'desc' }],
            take: 6,
            select: {
              id: true,
              data: true,
              tipoVisita: {
                select: {
                  nome: true,
                },
              },
              participacaoEstudo: {
                select: {
                  estudoId: true,
                  participanteId: true,
                  codigo: true,
                  estudo: {
                    select: {
                      sigla: true,
                      nome: true,
                    },
                  },
                },
              },
            },
          })
        : Promise.resolve([]),
      runningStudyIds.length > 0
        ? this.prisma.estudo.findMany({
            where: {
              id: { in: runningStudyIds },
              deletedAt: null,
              tipoVisitas: {
                some: {
                  deletedAt: null,
                  diaAlvo: { not: null },
                },
              },
            },
            select: {
              id: true,
              sigla: true,
              nome: true,
              tipoVisitas: {
                where: { deletedAt: null },
                orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
                select: {
                  id: true,
                  ordem: true,
                  diaAlvo: true,
                  toleranciaDias: true,
                },
              },
              participacoes: {
                where: {
                  deletedAt: null,
                  tcleRevogadoEm: null,
                  anonimizadoEm: null,
                  participanteId: { not: null },
                  participante: { deletedAt: null },
                },
                select: {
                  id: true,
                  visitas: {
                    where: { deletedAt: null },
                    select: {
                      tipoVisitaId: true,
                      data: true,
                    },
                  },
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    return {
      participantesBaseTotal,
      visitasUltimos7Dias,
      medicoesUltimos7Dias,
      usuariosPendentes,
      candidatosAgrupados,
      variaveisAgrupadas,
      tiposVisitaAgrupados,
      ultimasVisitasRaw,
      agendaEstudosRaw,
    };
  }
}

export default DashboardRepository;
