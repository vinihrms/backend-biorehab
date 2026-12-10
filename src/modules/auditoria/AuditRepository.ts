import { Prisma } from '@prisma/client';
import type { AppPrismaClientOrTx } from '../../config/prisma';
import { BaseRepository } from '../../repositories/base.repository';

export type CreateAuditLogInput = {
  estudoId: number | null;
  usuarioId: number | null;
  usuarioPapel: string | null;
  acao: string;
  entidade: string;
  entidadeId: number | null;
  metadados?: Prisma.InputJsonValue | undefined;
  ipHash: string | null;
  previousHash: string | null;
  entryHash: string;
  createdAt: Date;
};

class AuditRepository extends BaseRepository {
  async findLastEntryHash(estudoId: number | null, client: AppPrismaClientOrTx = this.prisma) {
    const last = await client.auditLog.findFirst({
      where: { estudoId },
      orderBy: { id: 'desc' },
      select: { entryHash: true },
    });
    return last?.entryHash ?? null;
  }

  async create(data: CreateAuditLogInput, client: AppPrismaClientOrTx = this.prisma) {
    return client.auditLog.create({
      data: {
        estudoId: data.estudoId,
        usuarioId: data.usuarioId,
        usuarioPapel: data.usuarioPapel,
        acao: data.acao,
        entidade: data.entidade,
        entidadeId: data.entidadeId,
        ...(data.metadados !== undefined ? { metadados: data.metadados } : {}),
        ipHash: data.ipHash,
        previousHash: data.previousHash,
        entryHash: data.entryHash,
        createdAt: data.createdAt,
      },
    });
  }

  async findAllByStudy(estudoId: number) {
    return this.prisma.auditLog.findMany({
      where: { estudoId },
      orderBy: { id: 'asc' },
    });
  }

  async findPaginatedByStudy(
    estudoId: number,
    params: { page: number; limit: number; acao?: string | undefined }
  ) {
    const where: Prisma.AuditLogWhereInput = {
      estudoId,
      ...(params.acao ? { acao: params.acao } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (params.page - 1) * params.limit,
        take: params.limit,
        select: {
          id: true,
          estudoId: true,
          usuarioId: true,
          usuarioPapel: true,
          acao: true,
          entidade: true,
          entidadeId: true,
          metadados: true,
          previousHash: true,
          entryHash: true,
          createdAt: true,
          usuario: {
            select: { id: true, nome: true },
          },
        },
      }),
    ]);

    return {
      total,
      page: params.page,
      limit: params.limit,
      items,
    };
  }

  async getStudyAuditSnapshot(estudoId: number) {
    const [
      estudo,
      ultimaMedicao,
      ultimaVisita,
      quebrasEmergenciais,
      permissoesAtuais,
      totalParticipacoesAtivas,
      comAceiteTcle,
      revogadosTcle,
    ] = await Promise.all([
      this.prisma.estudo.findFirst({
        where: { id: estudoId, deletedAt: null },
        select: {
          id: true,
          nome: true,
          sigla: true,
          caae: true,
          status: true,
          estudoCego: true,
          createdAt: true,
          cegamentoQuebradoEm: true,
          cegamentoQuebradoPorId: true,
          anonimizadoEm: true,
          anonimizadoPorId: true,
          consortInscritos: true,
          consortAprovados: true,
          consortRecusados: true,
          consortExpurgados: true,
          ultimoExpurgoEm: true,
        },
      }),
      this.prisma.medicao.findFirst({
        where: {
          deletedAt: null,
          visita: {
            deletedAt: null,
            participacaoEstudo: { estudoId, deletedAt: null },
          },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.visita.findFirst({
        where: {
          deletedAt: null,
          participacaoEstudo: { estudoId, deletedAt: null },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.alocacaoGrupo.findMany({
        where: {
          quebradoEm: { not: null },
          participacaoEstudo: { estudoId },
        },
        select: {
          quebradoEm: true,
          motivoQuebra: true,
          participacaoEstudo: {
            select: { codigo: true },
          },
        },
        orderBy: { quebradoEm: 'asc' },
      }),
      this.prisma.permissaoEstudo.findMany({
        where: { estudoId, deletedAt: null },
        select: {
          usuarioId: true,
          papel: true,
          createdAt: true,
          updatedAt: true,
          usuario: {
            select: { id: true, nome: true },
          },
        },
        orderBy: { id: 'asc' },
      }),
      this.prisma.participacaoEstudo.count({
        where: { estudoId, deletedAt: null },
      }),
      this.prisma.participacaoEstudo.count({
        where: {
          estudoId,
          deletedAt: null,
          tcleAceitoEm: { not: null },
          tcleRevogadoEm: null,
        },
      }),
      this.prisma.participacaoEstudo.count({
        where: {
          estudoId,
          deletedAt: null,
          tcleRevogadoEm: { not: null },
        },
      }),
    ]);

    return {
      estudo,
      ultimaMedicaoEm: ultimaMedicao?.createdAt ?? null,
      ultimaVisitaEm: ultimaVisita?.createdAt ?? null,
      quebrasEmergenciais,
      permissoesAtuais,
      totalParticipacoesAtivas,
      comAceiteTcle,
      revogadosTcle,
    };
  }
}

export default AuditRepository;
