import { DataType, Prisma } from '@prisma/client';

export type DecimalLike = Prisma.Decimal | number | string | null | undefined;

export function toNullableNumber(val: DecimalLike): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export type RangeCheckResult = {
  foraDaFaixa: boolean;
  valorMin: number | null;
  valorMax: number | null;
  bloqueioLimite: boolean;
  mensagem: string | null;
};

export function avaliarFaixaVariavel(
  variavel: {
    nome: string;
    unidade?: string | null;
    dataType: DataType;
    valorMin?: DecimalLike;
    valorMax?: DecimalLike;
    bloqueioLimite?: boolean;
  },
  valorNum: DecimalLike
): RangeCheckResult {
  const min = toNullableNumber(variavel.valorMin);
  const max = toNullableNumber(variavel.valorMax);
  const bloqueioLimite = Boolean(variavel.bloqueioLimite);

  if (
    (variavel.dataType !== DataType.numeric && variavel.dataType !== DataType.integer) ||
    (min === null && max === null)
  ) {
    return { foraDaFaixa: false, valorMin: min, valorMax: max, bloqueioLimite, mensagem: null };
  }

  const num = toNullableNumber(valorNum);
  if (num === null) {
    return { foraDaFaixa: false, valorMin: min, valorMax: max, bloqueioLimite, mensagem: null };
  }

  const unidade = variavel.unidade ? ` ${variavel.unidade}` : '';
  const abaixo = min !== null && num < min;
  const acima = max !== null && num > max;

  if (!abaixo && !acima) {
    return { foraDaFaixa: false, valorMin: min, valorMax: max, bloqueioLimite, mensagem: null };
  }

  let faixaTexto: string;
  if (min !== null && max !== null) {
    faixaTexto = `${min} a ${max}${unidade}`;
  } else if (min !== null) {
    faixaTexto = `mínimo ${min}${unidade}`;
  } else {
    faixaTexto = `máximo ${max}${unidade}`;
  }

  return {
    foraDaFaixa: true,
    valorMin: min,
    valorMax: max,
    bloqueioLimite,
    mensagem: `Valor ${num}${unidade} fora da faixa esperada para "${variavel.nome}" (${faixaTexto}).`,
  };
}

export type FollowupWindowStatus =
  | 'SEM_AGENDA'
  | 'REALIZADA_NO_PRAZO'
  | 'REALIZADA_FORA_JANELA'
  | 'FUTURA'
  | 'NA_JANELA'
  | 'ATRASADA';

export type FollowupWindowResult = {
  dataPrevista: string | null;
  janelaInicio: string | null;
  janelaFim: string | null;
  statusJanela: FollowupWindowStatus;
  diasDiferenca: number | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const UPCOMING_NOTICE_DAYS = 7;

export function toUtcDayTimestamp(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function formatIsoDateUtc(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Resolve a data-âncora (D0) de um participante para cálculo das janelas das visitas seguintes.
 * Usa a data da visita registrada de menor `diaAlvo` (priorizando `diaAlvo === 0`),
 * ou da primeira visita registrada em ordem do protocolo.
 */
export function resolverDataAncoraParticipante(
  tiposVisita: Array<{ id: number; ordem: number; diaAlvo: number | null }>,
  visitaPorTipoId: Map<number, { data: Date }>
): { anchorTs: number; anchorDiaAlvo: number } | null {
  const ordenados = [...tiposVisita].sort(
    (a, b) =>
      (a.diaAlvo ?? Number.MAX_SAFE_INTEGER) - (b.diaAlvo ?? Number.MAX_SAFE_INTEGER) ||
      a.ordem - b.ordem ||
      a.id - b.id
  );

  // Primeiro tenta um tipo com diaAlvo === 0 já registrado
  for (const tv of ordenados) {
    if (tv.diaAlvo === 0) {
      const v = visitaPorTipoId.get(tv.id);
      if (v) {
        return { anchorTs: toUtcDayTimestamp(v.data), anchorDiaAlvo: 0 };
      }
    }
  }

  // Caso contrário, usa a primeira visita registrada em ordem do protocolo (como D0 relativo)
  const porOrdem = [...tiposVisita].sort((a, b) => a.ordem - b.ordem || a.id - b.id);
  for (const tv of porOrdem) {
    const v = visitaPorTipoId.get(tv.id);
    if (v) {
      return { anchorTs: toUtcDayTimestamp(v.data), anchorDiaAlvo: tv.diaAlvo ?? 0 };
    }
  }

  return null;
}

export function calcularJanelaVisita(params: {
  tipoVisita: { diaAlvo: number | null; toleranciaDias: number | null };
  ancora: { anchorTs: number; anchorDiaAlvo: number } | null;
  dataRealizada: Date | null;
  hoje?: Date;
}): FollowupWindowResult {
  const { tipoVisita, ancora, dataRealizada } = params;

  if (tipoVisita.diaAlvo === null || tipoVisita.diaAlvo === undefined || !ancora) {
    return {
      dataPrevista: null,
      janelaInicio: null,
      janelaFim: null,
      statusJanela: 'SEM_AGENDA',
      diasDiferenca: null,
    };
  }

  const tolerancia = Math.max(0, tipoVisita.toleranciaDias ?? 0);
  const deltaDias = tipoVisita.diaAlvo - ancora.anchorDiaAlvo;
  const previstaTs = ancora.anchorTs + deltaDias * DAY_MS;
  const inicioTs = previstaTs - tolerancia * DAY_MS;
  const fimTs = previstaTs + tolerancia * DAY_MS;

  if (dataRealizada) {
    const realTs = toUtcDayTimestamp(dataRealizada);
    const diasDiferenca = Math.round((realTs - previstaTs) / DAY_MS);
    const noPrazo = realTs >= inicioTs && realTs <= fimTs;
    return {
      dataPrevista: formatIsoDateUtc(previstaTs),
      janelaInicio: formatIsoDateUtc(inicioTs),
      janelaFim: formatIsoDateUtc(fimTs),
      statusJanela: noPrazo ? 'REALIZADA_NO_PRAZO' : 'REALIZADA_FORA_JANELA',
      diasDiferenca,
    };
  }

  const hojeTs = toUtcDayTimestamp(params.hoje ?? new Date());
  const diasParaPrevista = Math.round((previstaTs - hojeTs) / DAY_MS);

  let statusJanela: FollowupWindowStatus;
  if (hojeTs > fimTs) {
    statusJanela = 'ATRASADA';
  } else if (hojeTs >= inicioTs || hojeTs >= inicioTs - UPCOMING_NOTICE_DAYS * DAY_MS) {
    statusJanela = 'NA_JANELA';
  } else {
    statusJanela = 'FUTURA';
  }

  return {
    dataPrevista: formatIsoDateUtc(previstaTs),
    janelaInicio: formatIsoDateUtc(inicioTs),
    janelaFim: formatIsoDateUtc(fimTs),
    statusJanela,
    diasDiferenca: diasParaPrevista,
  };
}
