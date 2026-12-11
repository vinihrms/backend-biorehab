import { Papel } from '@prisma/client';
import prisma from '../../config/prisma';

export async function findStudyGovernanceRecipients(estudoId: number): Promise<string[]> {
  try {
    const [owners, admins] = await Promise.all([
      prisma.permissaoEstudo.findMany({
        where: {
          estudoId,
          deletedAt: null,
          papel: Papel.owner,
          usuario: { isActive: true, deletedAt: null },
        },
        select: { usuario: { select: { email: true } } },
      }),
      prisma.usuario.findMany({
        where: { isAdmin: true, isActive: true, deletedAt: null },
        select: { email: true },
      }),
    ]);

    return [...owners.map((o) => o.usuario.email), ...admins.map((a) => a.email)];
  } catch (error) {
    if (!process.env.VITEST) {
      console.error('[mail] Falha ao buscar destinatários de governança do estudo:', error);
    }
    return [];
  }
}

export async function findStudyRecruitmentTeamEmails(estudoId: number): Promise<string[]> {
  try {
    const members = await prisma.permissaoEstudo.findMany({
      where: {
        estudoId,
        deletedAt: null,
        papel: { in: [Papel.owner, Papel.study_admin, Papel.collector] },
        usuario: { isActive: true, deletedAt: null },
      },
      select: { usuario: { select: { email: true } } },
    });

    return members.map((m) => m.usuario.email);
  } catch (error) {
    if (!process.env.VITEST) {
      console.error('[mail] Falha ao buscar equipe de recrutamento do estudo:', error);
    }
    return [];
  }
}
