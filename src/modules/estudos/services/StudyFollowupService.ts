import { DataType, Papel, StatusVisita } from '@prisma/client';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import prisma from '../../../config/prisma';
import { BaseService } from '../../../services/base.service';
import { sanitizeParticipantByRole } from '../../../utils/participant-privacy';
import {
  avaliarFaixaVariavel,
  calcularJanelaVisita,
  resolverDataAncoraParticipante,
  type FollowupWindowStatus,
} from '../../../utils/quality-rules';

export type CellCompletenessState = 'VERIFICADA' | 'COMPLETA' | 'INCOMPLETA' | 'PENDENTE';

export type AcompanhamentoCelula = {
  tipoVisitaId: number;
  visitaId: number | null;
  data: string | null;
  statusVisita: StatusVisita | null;
  estadoCompletude: CellCompletenessState;
  medicoesPreenchidas: number;
  medicoesEsperadas: number;
  obrigatoriasPreenchidas: number;
  obrigatoriasEsperadas: number;
  medicoesForaDaFaixa: number;
  dataPrevista: string | null;
  janelaInicio: string | null;
  janelaFim: string | null;
  statusJanela: FollowupWindowStatus;
  diasDiferenca: number | null;
};

export type AcompanhamentoLinha = {
  participacaoId: number;
  participanteId: number | null;
  codigo: string;
  nome: string | null;
  tcleRevogado: boolean;
  anonimizado: boolean;
  celulas: AcompanhamentoCelula[];
};

export type AlertaRetorno = {
  participacaoId: number;
  participanteId: number | null;
  codigo: string;
  nome: string | null;
  tipoVisitaId: number;
  tipoVisitaNome: string;
  dataPrevista: string;
  janelaInicio: string;
  janelaFim: string;
  statusJanela: 'ATRASADA' | 'NA_JANELA';
  diasDiferenca: number;
};

class StudyFollowupService extends BaseService {
  private studyAuthorization = new StudyAuthorization();

  async obterAcompanhamento(userId: number, estudoId: number, hoje = new Date()) {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    const access = await this.studyAuthorization.canView(userId, estudoId);

    const [tiposVisita, variaveis, participacoes] = await Promise.all([
      prisma.tipoVisita.findMany({
        where: { estudoId, deletedAt: null },
        orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          nome: true,
          ordem: true,
          diaAlvo: true,
          toleranciaDias: true,
        },
      }),
      prisma.variavel.findMany({
        where: { estudoId, deletedAt: null },
        orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          nome: true,
          unidade: true,
          dataType: true,
          obrigatoria: true,
          valorMin: true,
          valorMax: true,
          bloqueioLimite: true,
        },
      }),
      prisma.participacaoEstudo.findMany({
        where: {
          estudoId,
          deletedAt: null,
          OR: [{ participanteId: null }, { participante: { deletedAt: null } }],
        },
        orderBy: [{ codigo: 'asc' }, { id: 'asc' }],
        include: {
          participante: {
            select: {
              id: true,
              nome: true,
              telefone: true,
              sexo: true,
              nascimento: true,
            },
          },
          visitas: {
            where: { deletedAt: null },
            include: {
              medicoes: {
                where: { deletedAt: null },
                select: {
                  id: true,
                  variavelId: true,
                  valorNum: true,
                },
              },
            },
          },
        },
      }),
    ]);

    const variaveisColetaveis = variaveis.filter((v) => v.dataType !== DataType.calculated);
    const variaveisObrigatorias = variaveisColetaveis.filter((v) => v.obrigatoria);
    const varColetavelById = new Map(variaveisColetaveis.map((v) => [v.id, v]));
    const obrigatoriaIds = new Set(variaveisObrigatorias.map((v) => v.id));

    const variaveisColetaveisTotal = variaveisColetaveis.length;
    const variaveisObrigatoriasTotal = variaveisObrigatorias.length;

    let totalVisitasRegistradas = 0;
    let visitasCompletas = 0;
    let visitasVerificadas = 0;
    let visitasIncompletas = 0;
    let totalMedicoesForaDaFaixa = 0;
    let totalCelulasEsperadas = 0;
    let totalMedicoesPreenchidas = 0;
    let totalMedicoesEsperadas = 0;

    const alertasRetorno: AlertaRetorno[] = [];
    const matriz: AcompanhamentoLinha[] = [];

    for (const part of participacoes) {
      const sanitizedPart = part.participante
        ? sanitizeParticipantByRole(
            part.participante,
            access.papel ?? null,
            access.usuario.isAdmin
          )
        : null;

      const tcleRevogado = part.tcleRevogadoEm !== null;
      const anonimizado = part.participanteId === null || part.anonimizadoEm !== null;

      const visitaPorTipoId = new Map(part.visitas.map((v) => [v.tipoVisitaId, v]));
      const ancora = resolverDataAncoraParticipante(tiposVisita, visitaPorTipoId);

      const celulas: AcompanhamentoCelula[] = [];

      for (const tv of tiposVisita) {
        totalCelulasEsperadas += 1;
        totalMedicoesEsperadas += variaveisColetaveisTotal;

        const visita = visitaPorTipoId.get(tv.id);
        const janela = calcularJanelaVisita({
          tipoVisita: tv,
          ancora,
          dataRealizada: visita ? visita.data : null,
          hoje,
        });

        if (!visita) {
          if (
            !tcleRevogado &&
            !anonimizado &&
            (janela.statusJanela === 'ATRASADA' || janela.statusJanela === 'NA_JANELA') &&
            janela.dataPrevista &&
            janela.janelaInicio &&
            janela.janelaFim &&
            janela.diasDiferenca !== null
          ) {
            alertasRetorno.push({
              participacaoId: part.id,
              participanteId: part.participanteId,
              codigo: part.codigo,
              nome: sanitizedPart?.nome ?? null,
              tipoVisitaId: tv.id,
              tipoVisitaNome: tv.nome,
              dataPrevista: janela.dataPrevista,
              janelaInicio: janela.janelaInicio,
              janelaFim: janela.janelaFim,
              statusJanela: janela.statusJanela,
              diasDiferenca: janela.diasDiferenca,
            });
          }

          celulas.push({
            tipoVisitaId: tv.id,
            visitaId: null,
            data: null,
            statusVisita: null,
            estadoCompletude: 'PENDENTE',
            medicoesPreenchidas: 0,
            medicoesEsperadas: variaveisColetaveisTotal,
            obrigatoriasPreenchidas: 0,
            obrigatoriasEsperadas: variaveisObrigatoriasTotal,
            medicoesForaDaFaixa: 0,
            ...janela,
          });
          continue;
        }

        totalVisitasRegistradas += 1;

        const preenchidasIds = new Set<number>();
        let foraDaFaixaVisita = 0;

        for (const med of visita.medicoes) {
          const varDef = varColetavelById.get(med.variavelId);
          if (!varDef) continue;
          preenchidasIds.add(med.variavelId);
          const faixa = avaliarFaixaVariavel(varDef, med.valorNum);
          if (faixa.foraDaFaixa) {
            foraDaFaixaVisita += 1;
          }
        }

        const medicoesPreenchidas = preenchidasIds.size;
        let obrigatoriasPreenchidas = 0;
        for (const reqId of obrigatoriaIds) {
          if (preenchidasIds.has(reqId)) obrigatoriasPreenchidas += 1;
        }

        totalMedicoesPreenchidas += medicoesPreenchidas;
        totalMedicoesForaDaFaixa += foraDaFaixaVisita;

        const todasColetaveisOk =
          variaveisColetaveisTotal > 0 && medicoesPreenchidas >= variaveisColetaveisTotal;
        const todasObrigatoriasOk = obrigatoriasPreenchidas >= variaveisObrigatoriasTotal;

        let estadoCompletude: CellCompletenessState;
        if (visita.status === StatusVisita.VERIFICADA && todasObrigatoriasOk) {
          estadoCompletude = 'VERIFICADA';
          visitasVerificadas += 1;
          visitasCompletas += 1;
        } else if (
          (visita.status === StatusVisita.CONCLUIDA && todasObrigatoriasOk) ||
          todasColetaveisOk
        ) {
          estadoCompletude = 'COMPLETA';
          visitasCompletas += 1;
        } else {
          estadoCompletude = 'INCOMPLETA';
          visitasIncompletas += 1;
        }

        celulas.push({
          tipoVisitaId: tv.id,
          visitaId: visita.id,
          data: visita.data.toISOString().slice(0, 10),
          statusVisita: visita.status,
          estadoCompletude,
          medicoesPreenchidas,
          medicoesEsperadas: variaveisColetaveisTotal,
          obrigatoriasPreenchidas,
          obrigatoriasEsperadas: variaveisObrigatoriasTotal,
          medicoesForaDaFaixa: foraDaFaixaVisita,
          ...janela,
        });
      }

      matriz.push({
        participacaoId: part.id,
        participanteId: part.participanteId,
        codigo: part.codigo,
        nome: sanitizedPart?.nome ?? null,
        tcleRevogado,
        anonimizado,
        celulas,
      });
    }

    alertasRetorno.sort((a, b) => {
      if (a.statusJanela !== b.statusJanela) {
        return a.statusJanela === 'ATRASADA' ? -1 : 1;
      }
      return a.diasDiferenca - b.diasDiferenca || a.codigo.localeCompare(b.codigo);
    });

    const retornosAtrasados = alertasRetorno.filter((a) => a.statusJanela === 'ATRASADA').length;
    const retornosProximos = alertasRetorno.filter((a) => a.statusJanela === 'NA_JANELA').length;

    const taxaCompletudePercent =
      totalMedicoesEsperadas > 0
        ? Math.round((totalMedicoesPreenchidas / totalMedicoesEsperadas) * 1000) / 10
        : totalCelulasEsperadas > 0
          ? Math.round((totalVisitasRegistradas / totalCelulasEsperadas) * 1000) / 10
          : 0;

    return {
      estudo: {
        id: estudo.id,
        nome: estudo.nome,
        sigla: estudo.sigla,
        status: estudo.status,
      },
      resumo: {
        totalParticipantesAtivos: participacoes.length,
        totalVisitasEsperadas: totalCelulasEsperadas,
        totalVisitasRegistradas,
        visitasCompletas,
        visitasVerificadas,
        visitasIncompletas,
        visitasPendentes: totalCelulasEsperadas - totalVisitasRegistradas,
        taxaCompletudePercent,
        medicoesForaDaFaixa: totalMedicoesForaDaFaixa,
        retornosAtrasados,
        retornosProximos,
      },
      variaveisColetaveisTotal,
      variaveisObrigatoriasTotal,
      tiposVisita,
      matriz,
      alertasRetorno,
    };
  }
}

export default new StudyFollowupService();
