import { StatusCandidato, StatusEstudo } from '@prisma/client';
import prisma from '../../../config/prisma';
import auditService from '../../auditoria/AuditService';

function parsePositiveDays(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 1) {
    return Math.floor(parsed);
  }
  return fallback;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type PurgeCandidatesResult = {
  totalExpurgados: number;
  estudosAfetados: number;
  detalhes: Array<{ estudoId: number; quantidadeExpurgada: number }>;
};

export class CandidatoRetencaoService {
  static getRetentionPolicyDays() {
    return {
      refusedDays: parsePositiveDays(process.env.CANDIDATE_RETENTION_REFUSED_DAYS, 90),
      inactiveDays: parsePositiveDays(process.env.CANDIDATE_RETENTION_INACTIVE_DAYS, 180),
      closedStudyDays: parsePositiveDays(process.env.CANDIDATE_RETENTION_CLOSED_STUDY_DAYS, 30),
    };
  }

  async executarExpurgo(actorUserId?: number | null): Promise<PurgeCandidatesResult> {
    const now = new Date();
    const { refusedDays, inactiveDays, closedStudyDays } =
      CandidatoRetencaoService.getRetentionPolicyDays();

    const cutoffRefused = new Date(now.getTime() - refusedDays * MS_PER_DAY);
    const cutoffInactive = new Date(now.getTime() - inactiveDays * MS_PER_DAY);
    const cutoffClosedStudy = new Date(now.getTime() - closedStudyDays * MS_PER_DAY);

    const elegiveis = await prisma.candidatoEstudo.findMany({
      where: {
        OR: [
          {
            status: StatusCandidato.RECUSADO,
            updatedAt: { lt: cutoffRefused },
          },
          {
            status: { in: [StatusCandidato.PENDENTE, StatusCandidato.CONTATADO] },
            updatedAt: { lt: cutoffInactive },
          },
          {
            status: { in: [StatusCandidato.PENDENTE, StatusCandidato.CONTATADO] },
            estudo: {
              status: { in: [StatusEstudo.COLETA_ENCERRADA, StatusEstudo.ARQUIVADO] },
              updatedAt: { lt: cutoffClosedStudy },
            },
          },
        ],
      },
      select: {
        id: true,
        estudoId: true,
      },
    });

    if (elegiveis.length === 0) {
      return {
        totalExpurgados: 0,
        estudosAfetados: 0,
        detalhes: [],
      };
    }

    const idsPorEstudo = new Map<number, number[]>();
    for (const item of elegiveis) {
      const list = idsPorEstudo.get(item.estudoId) ?? [];
      list.push(item.id);
      idsPorEstudo.set(item.estudoId, list);
    }

    const detalhes: Array<{ estudoId: number; quantidadeExpurgada: number }> = [];
    let totalExpurgados = 0;

    for (const [estudoId, ids] of idsPorEstudo.entries()) {
      const quantidade = await prisma.$transaction(async (tx) => {
        const deleted = await tx.candidatoEstudo.deleteMany({
          where: {
            id: { in: ids },
            estudoId,
          },
        });

        if (deleted.count > 0) {
          await tx.estudo.update({
            where: { id: estudoId },
            data: {
              consortExpurgados: { increment: deleted.count },
              ultimoExpurgoEm: now,
            },
          });

          await auditService.registrar({
            estudoId,
            usuarioId: actorUserId ?? null,
            acao: 'CANDIDATES_PURGED',
            entidade: 'CandidatoEstudo',
            entidadeId: null,
            metadados: {
              quantidadeExpurgada: deleted.count,
            },
            client: tx,
          });
        }

        return deleted.count;
      });

      if (quantidade > 0) {
        totalExpurgados += quantidade;
        detalhes.push({ estudoId, quantidadeExpurgada: quantidade });
      }
    }

    return {
      totalExpurgados,
      estudosAfetados: detalhes.length,
      detalhes,
    };
  }
}

export default new CandidatoRetencaoService();
