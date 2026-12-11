import { StatusEstudo } from '@prisma/client';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import prisma from '../../../config/prisma';
import { AppError } from '../../../errors/app-error';
import { HttpStatus } from '../../../utils/http-status';
import auditService from '../../auditoria/AuditService';
import mailService from '../../mail/MailService';
import { findStudyGovernanceRecipients } from '../../mail/StudyRecipients';
import FormulaEvaluationService from '../../medicoes/services/FormulaEvaluationService';

class StudyAnonymizationService {
  private studyAuthorization = new StudyAuthorization();

  async anonimizarEstudo(userId: number, estudoId: number, confirmarSigla: string) {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    const access = await this.studyAuthorization.canAnonymizeStudy(userId, estudoId);

    if (estudo.status !== StatusEstudo.ARQUIVADO) {
      throw new AppError(
        'STUDY_NOT_ARCHIVED',
        'A anonimização irreversível só pode ser executada após o arquivamento definitivo (ARQUIVADO) do estudo.',
        HttpStatus.CONFLICT
      );
    }

    if (estudo.anonimizadoEm !== null) {
      throw new AppError(
        'STUDY_ALREADY_ANONYMIZED',
        'Este estudo já foi anonimizado anteriormente.',
        HttpStatus.CONFLICT
      );
    }

    if (confirmarSigla.trim() !== estudo.sigla) {
      throw new AppError(
        'INVALID_CONFIRMATION',
        'A sigla informada não corresponde à sigla oficial deste estudo.',
        HttpStatus.BAD_REQUEST
      );
    }

    const now = new Date();

    const resultado = await prisma.$transaction(async (tx) => {
      const participacoes = await tx.participacaoEstudo.findMany({
        where: { estudoId },
        include: {
          participante: true,
          visitas: true,
        },
      });

      const participanteIds = new Set<number>();
      let participacoesAnonimizadas = 0;

      for (const participacao of participacoes) {
        if (participacao.participanteId !== null) {
          participanteIds.add(participacao.participanteId);
        }

        if (participacao.participante) {
          for (const visita of participacao.visitas) {
            const idadeCongelada = FormulaEvaluationService.calcularIdadeAnos(
              participacao.participante.nascimento,
              visita.data
            );
            await tx.visita.update({
              where: { id: visita.id },
              data: { idadeAnosCongelada: idadeCongelada },
            });
          }

          await tx.participacaoEstudo.update({
            where: { id: participacao.id },
            data: {
              sexoCongelado: participacao.participante.sexo,
              anonimizadoEm: now,
              participanteId: null,
            },
          });
          participacoesAnonimizadas += 1;
        } else if (participacao.anonimizadoEm === null) {
          await tx.participacaoEstudo.update({
            where: { id: participacao.id },
            data: { anonimizadoEm: now },
          });
        }
      }

      const candidatosRemovidos = await tx.candidatoEstudo.deleteMany({
        where: { estudoId },
      });

      let participantesOrfaosRemovidos = 0;
      for (const participanteId of participanteIds) {
        const restantes = await tx.participacaoEstudo.count({
          where: { participanteId },
        });
        if (restantes === 0) {
          await tx.participante.delete({
            where: { id: participanteId },
          });
          participantesOrfaosRemovidos += 1;
        }
      }

      const estudoAtualizado = await tx.estudo.update({
        where: { id: estudoId },
        data: {
          anonimizadoEm: now,
          anonimizadoPorId: userId,
          ...(candidatosRemovidos.count > 0
            ? {
                consortExpurgados: { increment: candidatosRemovidos.count },
                ultimoExpurgoEm: now,
              }
            : {}),
        },
      });

      await auditService.registrar({
        estudoId,
        usuarioId: userId,
        usuarioPapel: access.usuario.isAdmin ? 'admin' : (access.papel ?? null),
        acao: 'STUDY_ANONYMIZED',
        entidade: 'Estudo',
        entidadeId: estudoId,
        metadados: {
          participacoesAnonimizadas,
          participantesOrfaosRemovidos,
          candidatosExpurgados: candidatosRemovidos.count,
        },
        client: tx,
      });

      return {
        estudo: estudoAtualizado,
        participacoesAnonimizadas,
        participantesOrfaosRemovidos,
        candidatosExpurgados: candidatosRemovidos.count,
      };
    });

    const recipients = await findStudyGovernanceRecipients(estudoId);
    await mailService.notifyStudyGovernanceEvent({
      recipients,
      estudoId,
      estudoNome: estudo.nome,
      estudoSigla: estudo.sigla,
      eventoTitulo: 'Anonimização irreversível pós-guarda concluída',
      detalhes: `${resultado.participacoesAnonimizadas} participação(ões) anonimizada(s), ${resultado.participantesOrfaosRemovidos} registro(s) civil(is) órfão(s) removido(s) e ${resultado.candidatosExpurgados} candidato(s) expurgado(s).`,
    });

    return resultado;
  }
}

export default new StudyAnonymizationService();
