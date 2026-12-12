import { Prisma, StatusCandidato, StatusEstudo } from '@prisma/client';
import * as crypto from 'node:crypto';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import prisma from '../../../config/prisma';
import { AppError } from '../../../errors/app-error';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import StudyStatusValidation from '../../../validation/StudyStatusValidation';
import auditService from '../../auditoria/AuditService';
import mailService from '../../mail/MailService';
import { findStudyRecruitmentTeamEmails } from '../../mail/StudyRecipients';
import {
  AtualizarCandidatoInput,
  CampoTriagem,
  ConverterCandidatoInput,
  InscricaoPublicaInput,
  SalvarFormularioRecrutamentoInput,
} from '../schemas/recrutamento.schema';

class RecrutamentoService extends BaseService {
  private studyAuthorization = new StudyAuthorization();

  private validarStatusRecrutamento(status: StatusEstudo) {
    if (status !== StatusEstudo.PLANEJAMENTO && status !== StatusEstudo.EM_ANDAMENTO) {
      throw new AppError(
        'RECRUITMENT_CLOSED',
        'O recrutamento público está disponível apenas enquanto o estudo está em PLANEJAMENTO ou EM_ANDAMENTO.',
        HttpStatus.CONFLICT
      );
    }
  }

  async obterFormularioEstudo(userId: number, estudoId: number) {
    await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canView(userId, estudoId);

    return prisma.formularioRecrutamento.findUnique({
      where: { estudoId },
    });
  }

  async salvarFormulario(
    userId: number,
    estudoId: number,
    data: SalvarFormularioRecrutamentoInput
  ) {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canManageStudy(userId, estudoId);
    this.validarStatusRecrutamento(estudo.status);

    const existente = await prisma.formularioRecrutamento.findUnique({ where: { estudoId } });

    if (existente) {
      return prisma.formularioRecrutamento.update({
        where: { estudoId },
        data: {
          ativo: data.ativo,
          titulo: data.titulo,
          descricao: data.descricao ?? null,
          tcleVersao: data.tcleVersao,
          tcleTexto: data.tcleTexto ?? null,
          tcleUrl: data.tcleUrl ?? null,
          camposTriagem: data.camposTriagem as unknown as Prisma.InputJsonValue,
        },
      });
    }

    const tokenPublico = crypto.randomBytes(16).toString('hex');

    return prisma.formularioRecrutamento.create({
      data: {
        estudoId,
        tokenPublico,
        ativo: data.ativo,
        titulo: data.titulo,
        descricao: data.descricao ?? null,
        tcleVersao: data.tcleVersao,
        tcleTexto: data.tcleTexto ?? null,
        tcleUrl: data.tcleUrl ?? null,
        camposTriagem: data.camposTriagem as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async regenerarToken(userId: number, estudoId: number) {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canManageStudy(userId, estudoId);
    this.validarStatusRecrutamento(estudo.status);

    const existente = await prisma.formularioRecrutamento.findUnique({ where: { estudoId } });
    if (!existente) {
      throw new AppError(
        'FORMULARIO_NOT_FOUND',
        'Formulário de recrutamento ainda não configurado para este estudo.',
        HttpStatus.NOT_FOUND
      );
    }

    return prisma.formularioRecrutamento.update({
      where: { estudoId },
      data: { tokenPublico: crypto.randomBytes(16).toString('hex') },
    });
  }

  // ==================== ROTAS PÚBLICAS (SEM AUTENTICAÇÃO) ====================

  async obterFormularioPublico(tokenPublico: string) {
    const formulario = await prisma.formularioRecrutamento.findUnique({
      where: { tokenPublico },
      include: { estudo: true },
    });

    if (
      !formulario ||
      !formulario.ativo ||
      formulario.estudo.deletedAt !== null ||
      (formulario.estudo.status !== StatusEstudo.PLANEJAMENTO &&
        formulario.estudo.status !== StatusEstudo.EM_ANDAMENTO)
    ) {
      throw new AppError(
        'FORMULARIO_UNAVAILABLE',
        'Este formulário de inscrição não está disponível no momento.',
        HttpStatus.NOT_FOUND
      );
    }

    return {
      estudoNome: formulario.estudo.nome,
      estudoSigla: formulario.estudo.sigla,
      estudoCaae: formulario.estudo.caae ?? null,
      titulo: formulario.titulo,
      descricao: formulario.descricao,
      tcleVersao: formulario.tcleVersao,
      tcleTexto: formulario.tcleTexto ?? null,
      tcleUrl: formulario.tcleUrl ?? null,
      camposTriagem: (formulario.camposTriagem as unknown as CampoTriagem[]) ?? [],
    };
  }

  async registrarInscricaoPublica(tokenPublico: string, data: InscricaoPublicaInput) {
    const formulario = await prisma.formularioRecrutamento.findUnique({
      where: { tokenPublico },
      include: { estudo: true },
    });

    if (
      !formulario ||
      !formulario.ativo ||
      formulario.estudo.deletedAt !== null ||
      (formulario.estudo.status !== StatusEstudo.PLANEJAMENTO &&
        formulario.estudo.status !== StatusEstudo.EM_ANDAMENTO)
    ) {
      throw new AppError(
        'FORMULARIO_UNAVAILABLE',
        'Este formulário de inscrição não está disponível no momento.',
        HttpStatus.NOT_FOUND
      );
    }

    if (data.nascimento > new Date()) {
      throw new AppError(
        'INVALID_BIRTH_DATE',
        'A data de nascimento não pode ser futura.',
        HttpStatus.BAD_REQUEST
      );
    }

    const campos = (formulario.camposTriagem as unknown as CampoTriagem[]) ?? [];
    const respostasSanitizadas: Record<string, string | number | boolean | string[] | null> = {};

    for (const campo of campos) {
      const resposta = data.respostasTriagem[campo.id];
      const vazia =
        resposta === undefined ||
        resposta === null ||
        resposta === '' ||
        (Array.isArray(resposta) && resposta.length === 0);

      if (campo.obrigatorio && vazia) {
        throw new AppError(
          'REQUIRED_FIELD_MISSING',
          `O campo obrigatório "${campo.label}" não foi preenchido.`,
          HttpStatus.BAD_REQUEST
        );
      }

      if (vazia) {
        respostasSanitizadas[campo.id] = null;
        continue;
      }

      if (campo.tipo === 'text') {
        if (typeof resposta === 'object') {
          throw new AppError(
            'INVALID_FIELD',
            `Valor inválido no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
        respostasSanitizadas[campo.id] = String(resposta).trim().slice(0, 2000);
      } else if (campo.tipo === 'numeric') {
        if (typeof resposta === 'object' || typeof resposta === 'boolean') {
          throw new AppError(
            'INVALID_FIELD',
            `Valor numérico inválido no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
        const n = Number(resposta);
        if (!Number.isFinite(n)) {
          throw new AppError(
            'INVALID_FIELD',
            `Valor numérico inválido no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
        respostasSanitizadas[campo.id] = n;
      } else if (campo.tipo === 'boolean') {
        if (typeof resposta === 'boolean') {
          respostasSanitizadas[campo.id] = resposta;
        } else if (typeof resposta === 'string') {
          const norm = resposta.trim().toLowerCase();
          if (['true', '1', 'sim', 's'].includes(norm)) {
            respostasSanitizadas[campo.id] = true;
          } else if (['false', '0', 'nao', 'não', 'n'].includes(norm)) {
            respostasSanitizadas[campo.id] = false;
          } else {
            throw new AppError(
              'INVALID_FIELD',
              `Valor booleano inválido no campo "${campo.label}".`,
              HttpStatus.BAD_REQUEST
            );
          }
        } else {
          throw new AppError(
            'INVALID_FIELD',
            `Valor booleano inválido no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
      } else if (campo.tipo === 'choice') {
        if (typeof resposta === 'object') {
          throw new AppError(
            'INVALID_OPTION',
            `Opção inválida no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
        const texto = String(resposta).trim();
        if (campo.opcoes && campo.opcoes.length > 0 && !campo.opcoes.includes(texto)) {
          throw new AppError(
            'INVALID_OPTION',
            `Opção inválida no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
        respostasSanitizadas[campo.id] = texto.slice(0, 200);
      } else if (campo.tipo === 'multi_choice') {
        const rawList = Array.isArray(resposta) ? resposta : [resposta];
        if (rawList.some((item) => typeof item === 'object' && item !== null)) {
          throw new AppError(
            'INVALID_OPTION',
            `Opção inválida no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
        const opcoesSelecionadas = rawList
          .map((item) => String(item).trim().slice(0, 200))
          .filter(Boolean)
          .slice(0, 50);

        if (
          campo.opcoes &&
          campo.opcoes.length > 0 &&
          opcoesSelecionadas.some((opt) => !campo.opcoes!.includes(opt))
        ) {
          throw new AppError(
            'INVALID_OPTION',
            `Opção inválida no campo "${campo.label}".`,
            HttpStatus.BAD_REQUEST
          );
        }
        respostasSanitizadas[campo.id] = opcoesSelecionadas;
      }
    }

    const candidato = await prisma.$transaction(async (tx) => {
      const criado = await tx.candidatoEstudo.create({
        data: {
          estudoId: formulario.estudoId,
          formularioId: formulario.id,
          nome: data.nome,
          telefone: data.telefone ?? null,
          email: data.email ?? null,
          sexo: data.sexo,
          nascimento: data.nascimento,
          tcleVersao: formulario.tcleVersao,
          tcleAceitoEm: new Date(),
          respostasTriagem: respostasSanitizadas as Prisma.InputJsonValue,
          status: StatusCandidato.PENDENTE,
        },
        select: {
          id: true,
          nome: true,
          status: true,
          tcleVersao: true,
          tcleAceitoEm: true,
          createdAt: true,
        },
      });

      await tx.estudo.update({
        where: { id: formulario.estudoId },
        data: {
          consortInscritos: { increment: 1 },
        },
      });

      return criado;
    });

    if (data.email) {
      await mailService.sendCandidateReceipt({
        to: data.email,
        estudoNome: formulario.estudo.nome,
        estudoSigla: formulario.estudo.sigla,
        tcleVersao: formulario.tcleVersao,
        tcleTexto: formulario.tcleTexto,
        tcleUrl: formulario.tcleUrl,
      });
    }

    const teamEmails = await findStudyRecruitmentTeamEmails(formulario.estudoId);
    await mailService.notifyStudyTeamNewCandidate({
      recipients: teamEmails,
      estudoId: formulario.estudoId,
      estudoNome: formulario.estudo.nome,
      estudoSigla: formulario.estudo.sigla,
    });

    return candidato;
  }

  // ==================== GESTÃO DE CANDIDATOS PELA EQUIPE ====================

  async obterConsort(userId: number, estudoId: number) {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canView(userId, estudoId);

    const agrupados = await prisma.candidatoEstudo.groupBy({
      by: ['status'],
      where: { estudoId },
      _count: { _all: true },
    });

    const ativosPorStatus: Record<StatusCandidato, number> = {
      PENDENTE: 0,
      CONTATADO: 0,
      APROVADO: 0,
      RECUSADO: 0,
    };
    for (const row of agrupados) {
      ativosPorStatus[row.status] = row._count._all;
    }

    return {
      inscritos: estudo.consortInscritos,
      aprovados: estudo.consortAprovados,
      recusados: estudo.consortRecusados,
      expurgados: estudo.consortExpurgados,
      ultimoExpurgoEm: estudo.ultimoExpurgoEm,
      ativosPorStatus,
    };
  }

  async listarCandidatos(userId: number, estudoId: number, status?: StatusCandidato) {
    await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canView(userId, estudoId);

    return prisma.candidatoEstudo.findMany({
      where: {
        estudoId,
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async atualizarCandidato(
    userId: number,
    estudoId: number,
    candidatoId: number,
    data: AtualizarCandidatoInput
  ) {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canLinkParticipant(userId, estudoId);
    await StudyStatusValidation.ensureNotClosed(estudo);

    const candidato = await prisma.candidatoEstudo.findFirst({
      where: { id: candidatoId, estudoId },
    });
    if (!candidato) {
      throw new AppError('CANDIDATO_NOT_FOUND', 'Candidato não encontrado neste estudo.', HttpStatus.NOT_FOUND);
    }

    return prisma.$transaction(async (tx) => {
      const atualizado = await tx.candidatoEstudo.update({
        where: { id: candidatoId },
        data: {
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.notasContato !== undefined ? { notasContato: data.notasContato ?? null } : {}),
        },
      });

      if (data.status !== undefined && data.status !== candidato.status) {
        const deltaAprovados =
          (data.status === StatusCandidato.APROVADO ? 1 : 0) -
          (candidato.status === StatusCandidato.APROVADO ? 1 : 0);
        const deltaRecusados =
          (data.status === StatusCandidato.RECUSADO ? 1 : 0) -
          (candidato.status === StatusCandidato.RECUSADO ? 1 : 0);

        if (deltaAprovados !== 0 || deltaRecusados !== 0) {
          await tx.estudo.update({
            where: { id: estudoId },
            data: {
              ...(deltaAprovados !== 0
                ? { consortAprovados: { increment: deltaAprovados } }
                : {}),
              ...(deltaRecusados !== 0
                ? { consortRecusados: { increment: deltaRecusados } }
                : {}),
            },
          });
        }
      }

      return atualizado;
    });
  }

  async converterEmParticipante(
    userId: number,
    estudoId: number,
    candidatoId: number,
    data: ConverterCandidatoInput = {}
  ) {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canLinkParticipant(userId, estudoId);
    await StudyStatusValidation.canCollectData(estudo);

    const candidato = await prisma.candidatoEstudo.findFirst({
      where: { id: candidatoId, estudoId },
    });
    if (!candidato) {
      throw new AppError('CANDIDATO_NOT_FOUND', 'Candidato não encontrado neste estudo.', HttpStatus.NOT_FOUND);
    }

    if (candidato.participanteId !== null) {
      throw new AppError(
        'CANDIDATO_ALREADY_CONVERTED',
        'Este candidato já foi convertido em participante do estudo.',
        HttpStatus.CONFLICT
      );
    }

    return prisma.$transaction(async (tx) => {
      const vinculadoExistente = data.participanteId !== undefined;
      let participanteId: number;
      let participacaoExistente = false;

      if (data.participanteId !== undefined) {
        const existente = await tx.participante.findFirst({
          where: { id: data.participanteId, deletedAt: null },
        });
        if (!existente) {
          throw new AppError(
            'PARTICIPANTE_NOT_FOUND',
            'Participante selecionado não encontrado.',
            HttpStatus.NOT_FOUND
          );
        }
        participanteId = existente.id;
      } else {
        const criado = await tx.participante.create({
          data: {
            nome: candidato.nome,
            telefone: candidato.telefone ?? null,
            sexo: candidato.sexo,
            nascimento: candidato.nascimento,
          },
        });
        participanteId = criado.id;
      }

      const gerarProximoCodigo = async () => {
        const todas = await tx.participacaoEstudo.findMany({
          where: { estudoId },
          select: { codigo: true },
        });
        const ocupados = new Set<string>();
        let ultimoNumero = 0;
        for (const p of todas) {
          ocupados.add(p.codigo.toLowerCase());
          const partes = p.codigo.split('-');
          const num = partes[1] ? parseInt(partes[1], 10) : NaN;
          if (Number.isFinite(num) && num > ultimoNumero) ultimoNumero = num;
        }
        let codigo: string;
        do {
          ultimoNumero += 1;
          codigo = `${estudo.sigla}-${ultimoNumero.toString().padStart(3, '0')}`;
        } while (ocupados.has(codigo.toLowerCase()));
        return codigo;
      };

      const participacaoAtual = vinculadoExistente
        ? await tx.participacaoEstudo.findUnique({
            where: {
              estudoId_participanteId: {
                estudoId,
                participanteId,
              },
            },
            include: { participante: true },
          })
        : null;

      let participacao;
      if (participacaoAtual) {
        if (participacaoAtual.tcleRevogadoEm !== null) {
          throw new AppError(
            'CONSENT_REVOKED',
            'Este participante revogou o TCLE neste estudo e não pode ser vinculado novamente.',
            HttpStatus.CONFLICT
          );
        }
        participacaoExistente = participacaoAtual.deletedAt === null;
        const deveRestaurar = participacaoAtual.deletedAt !== null;
        const deveRegistrarTcle =
          participacaoAtual.tcleAceitoEm === null && candidato.tcleAceitoEm !== null;

        participacao =
          deveRestaurar || deveRegistrarTcle
            ? await tx.participacaoEstudo.update({
                where: { id: participacaoAtual.id },
                data: {
                  ...(deveRestaurar ? { deletedAt: null } : {}),
                  ...(deveRegistrarTcle
                    ? {
                        tcleVersao: candidato.tcleVersao ?? null,
                        tcleAceitoEm: candidato.tcleAceitoEm ?? null,
                      }
                    : {}),
                },
                include: { participante: true },
              })
            : participacaoAtual;
      } else {
        const codigo = await gerarProximoCodigo();
        participacao = await tx.participacaoEstudo.create({
          data: {
            estudoId,
            participanteId,
            codigo,
            tcleVersao: candidato.tcleVersao ?? null,
            tcleAceitoEm: candidato.tcleAceitoEm ?? null,
          },
          include: { participante: true },
        });
      }

      const candidatoAtualizado = await tx.candidatoEstudo.update({
        where: { id: candidatoId },
        data: {
          status: StatusCandidato.APROVADO,
          participanteId,
        },
      });

      if (candidato.status !== StatusCandidato.APROVADO) {
        await tx.estudo.update({
          where: { id: estudoId },
          data: {
            consortAprovados: { increment: 1 },
            ...(candidato.status === StatusCandidato.RECUSADO
              ? { consortRecusados: { decrement: 1 } }
              : {}),
          },
        });
      }

      await auditService.registrar({
        estudoId,
        usuarioId: userId,
        acao: 'CANDIDATE_CONVERTED',
        entidade: 'CandidatoEstudo',
        entidadeId: candidatoId,
        metadados: {
          candidatoId,
          participacaoId: participacao.id,
          participacaoCodigo: participacao.codigo,
          vinculadoExistente,
          participacaoExistente,
        },
        client: tx,
      });

      return { candidato: candidatoAtualizado, participacao };
    });
  }
}

export default RecrutamentoService;
