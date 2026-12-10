import { Prisma, ParticipacaoEstudo, Participante } from '@prisma/client';
import { BaseRepository } from '../../../repositories/base.repository';
import { atualizarParticipanteSchema, CriarParticipanteInput, criarParticipanteSchema } from '../schemas/participante.schema';

class ParticipanteRepository extends BaseRepository {

  async existsById(participanteId: number): Promise<boolean> {
    const found = await this.prisma.participante.findFirst({
      where: { id: participanteId, deletedAt: null },
      select: { id: true },
    });
    return Boolean(found);
  }

  async create(data: CriarParticipanteInput) {
    return this.prisma.participante.create({
      data: {
        nome: data.nome,
        telefone: data.telefone ?? null,
        sexo: data.sexo,
        nascimento: data.nascimento,
      }
    });
  }

  async findAll(): Promise<Participante[]> {
    return this.prisma.participante.findMany({ where: { deletedAt: null } });
  }

  async findAllScoped(allowedStudyIds: number[], includeUnlinked: boolean): Promise<Participante[]> {
    const scopeFilters: Prisma.ParticipanteWhereInput[] = [];
    if (allowedStudyIds.length > 0) {
      scopeFilters.push({
        participacoes: {
          some: {
            estudoId: { in: allowedStudyIds },
            deletedAt: null,
          },
        },
      });
    }
    if (includeUnlinked) {
      scopeFilters.push({
        participacoes: {
          none: {
            deletedAt: null,
          },
        },
      });
    }

    if (scopeFilters.length === 0) {
      return [];
    }

    return this.prisma.participante.findMany({
      where: {
        deletedAt: null,
        OR: scopeFilters,
      },
    });
  }

  async findById(participanteId: number): Promise<Participante | null> {
    return this.prisma.participante.findFirst({
      where: { id: participanteId, deletedAt: null },
      include: {
        participacoes: {
          where: { deletedAt: null },
          include: {
            estudo: true,
            visitas: {
              where: { deletedAt: null },
              include: {
                medicoes: { where: { deletedAt: null } },
              },
            },
          },
        },
      },
    });
  }

  async findByIdScoped(
    participanteId: number,
    allowedStudyIds: number[],
    includeUnlinked: boolean
  ): Promise<Participante | null> {
    const scopeFilters: Prisma.ParticipanteWhereInput[] = [];
    if (allowedStudyIds.length > 0) {
      scopeFilters.push({
        participacoes: {
          some: {
            estudoId: { in: allowedStudyIds },
            deletedAt: null,
          },
        },
      });
    }
    if (includeUnlinked) {
      scopeFilters.push({
        participacoes: {
          none: {
            deletedAt: null,
          },
        },
      });
    }

    if (scopeFilters.length === 0) {
      return null;
    }

    return this.prisma.participante.findFirst({
      where: {
        id: participanteId,
        deletedAt: null,
        OR: scopeFilters,
      },
      include: {
        participacoes: {
          where: {
            deletedAt: null,
            estudoId: { in: allowedStudyIds },
          },
          include: {
            estudo: true,
            visitas: {
              where: { deletedAt: null },
              include: {
                medicoes: { where: { deletedAt: null } },
              },
            },
          },
        },
      },
    });
  }

  async getActiveStudyIds(participanteId: number): Promise<number[]> {
    const participacoes = await this.prisma.participacaoEstudo.findMany({
      where: { participanteId, deletedAt: null },
      select: { estudoId: true },
    });
    return participacoes.map((p) => p.estudoId);
  }

  async update(participanteId: number, data: atualizarParticipanteSchema) {
    const updateData: Prisma.ParticipanteUpdateInput = {};
    if (data.nome !== undefined) {
      updateData.nome = data.nome;
    }
    if (data.sexo !== undefined) {
      updateData.sexo = data.sexo;
    }
    if (data.nascimento !== undefined) {
      updateData.nascimento = data.nascimento;
    }
    if (data.telefone !== undefined) {
      updateData.telefone = data.telefone ?? null;
    }

    return this.prisma.participante.update({
      where: {
        id: participanteId,
      },
      data: updateData,
    });

  }

  async softDelete(participanteId: number) {
    return this.prisma.participante.update({
      where: {
        id: participanteId
      },
      data: {
        deletedAt: new Date()
      }
    });
  }

  async findAllExcluidos(): Promise<Participante[]> {
    return this.prisma.participante.findMany({ where: { deletedAt: { not: null } } });
  }

  async findAllExcluidosScoped(allowedStudyIds: number[]): Promise<Participante[]> {
    const scopeFilters: Prisma.ParticipanteWhereInput[] = [{ participacoes: { none: {} } }];
    if (allowedStudyIds.length > 0) {
      scopeFilters.push({
        participacoes: {
          some: { estudoId: { in: allowedStudyIds } },
        },
      });
    }

    return this.prisma.participante.findMany({
      where: {
        deletedAt: { not: null },
        OR: scopeFilters,
      },
    });
  }

  async hasParticipationsOutsideStudies(
    participanteId: number,
    allowedStudyIds: number[]
  ): Promise<boolean> {
    const count = await this.prisma.participacaoEstudo.count({
      where: {
        participanteId,
        ...(allowedStudyIds.length > 0 ? { estudoId: { notIn: allowedStudyIds } } : {}),
      },
    });
    return count > 0;
  }

  async restaura(participanteId: number) {
    return this.prisma.participante.update({
      where: {
        id: participanteId
      },
      data: {
        deletedAt: null
      }
    });
  }

  async findByIdIncludingDeleted(participanteId: number): Promise<Participante | null> {
    return this.prisma.participante.findUnique({
      where: {
        id: participanteId
      }
    });
  }

}
export default ParticipanteRepository;
