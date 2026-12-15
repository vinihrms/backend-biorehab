import { DataType, Prisma, Sexo, StatusEstudo, StatusVisita } from '@prisma/client';
import { parse as parseCsv } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import * as crypto from 'node:crypto';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import prisma from '../../../config/prisma';
import { AppError } from '../../../errors/app-error';
import { BaseService } from '../../../services/base.service';
import type { UploadedFile } from '../../../types/express';
import {
  parseVariableOptions,
  serializeMultiChoiceAnswer,
  serializeVariableOptions,
} from '../../../utils/choice-options';
import { HttpStatus } from '../../../utils/http-status';
import { avaliarFaixaVariavel, toNullableNumber } from '../../../utils/quality-rules';
import FormulaEvaluationService from '../../medicoes/services/FormulaEvaluationService';
import { ExecutarImportacaoInput, MapeamentoColunaInput } from '../schemas/importacao.schema';

type AbaParseada = {
  nome: string;
  colunas: string[];
  linhas: Record<string, unknown>[];
};

type SessaoImportacao = {
  id: string;
  estudoId: number;
  usuarioId: number;
  nomeArquivo: string;
  abas: AbaParseada[];
  expiraEm: number;
};

type ErroLinha = {
  linha: number;
  coluna: string;
  valor: unknown;
  mensagem: string;
};

type MedicaoPreparada = {
  variavelChave: string;
  valorNum: number | null;
  valorText: string | null;
};

type LinhaNormalizada = {
  numeroLinha: number;
  participante: {
    codigo?: string;
    nome?: string;
    sexo?: Sexo;
    nascimento?: Date;
    telefone?: string | null;
  };
  visitas: Array<{
    tipoVisitaChave: string;
    data: Date;
    medicoes: MedicaoPreparada[];
  }>;
};

const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSOES_MEMORIA = 25;
const MAX_LINHAS_PLANILHA = 20000;
const MAX_COLUNAS_PLANILHA = 300;
const sessoesEmMemoria = new Map<string, SessaoImportacao>();

function limparSessoesExpiradas() {
  const agora = Date.now();
  for (const [id, sessao] of sessoesEmMemoria.entries()) {
    if (sessao.expiraEm <= agora) {
      sessoesEmMemoria.delete(id);
    }
  }
}

function normalizarTextoChave(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function valorVazio(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  const s = String(val).trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  return lower === 'na' || lower === 'n/a' || lower === '-' || lower === 'null' || lower === 'nan';
}

function normalizarNumero(val: unknown): number | null {
  if (valorVazio(val)) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  let str = String(val).trim();
  // Remove separador de milhar quando formato pt-BR (ex: 1.234,56 -> 1234.56)
  if (str.includes(',') && str.includes('.')) {
    if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
      str = str.replace(/\./g, '').replace(',', '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (str.includes(',')) {
    str = str.replace(',', '.');
  }
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

const MAX_DECIMAL_ABS = 999_999.9999;
const MAX_PARTICIPANTE_CODIGO_LEN = 20;
const TRANSACTION_MAX_WAIT_MS = 15_000;
const TRANSACTION_TIMEOUT_MS = 120_000;
const BATCH_INSERT_CHUNK_SIZE = 500;

function isValidMysqlDate(d: Date): boolean {
  if (Number.isNaN(d.getTime())) return false;
  const year = d.getUTCFullYear();
  return year >= 1900 && year <= 2100;
}

function normalizarData(val: unknown): Date | null {
  if (valorVazio(val)) return null;
  if (val instanceof Date) {
    return isValidMysqlDate(val) ? val : null;
  }
  if (typeof val === 'number' && val > 1000 && val < 2958466) {
    // Serial date do Excel (base 1899-12-30)
    const epoch = Date.UTC(1899, 11, 30);
    const d = new Date(epoch + Math.round(val) * 86400000);
    return isValidMysqlDate(d) ? d : null;
  }
  const str = String(val).trim();
  // DD/MM/YYYY ou DD-MM-YYYY
  const brMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(str);
  if (brMatch) {
    const dia = Number(brMatch[1]);
    const mes = Number(brMatch[2]);
    let ano = Number(brMatch[3]);
    if (ano < 100) ano += ano >= 30 ? 1900 : 2000;
    const d = new Date(Date.UTC(ano, mes - 1, dia));
    if (
      d.getUTCFullYear() === ano &&
      d.getUTCMonth() === mes - 1 &&
      d.getUTCDate() === dia &&
      isValidMysqlDate(d)
    ) {
      return d;
    }
  }
  // YYYY-MM-DD
  const isoMatch = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(str);
  if (isoMatch) {
    const ano = Number(isoMatch[1]);
    const mes = Number(isoMatch[2]);
    const dia = Number(isoMatch[3]);
    const d = new Date(Date.UTC(ano, mes - 1, dia));
    if (
      d.getUTCFullYear() === ano &&
      d.getUTCMonth() === mes - 1 &&
      d.getUTCDate() === dia &&
      isValidMysqlDate(d)
    ) {
      return d;
    }
  }
  const parsed = new Date(str);
  return isValidMysqlDate(parsed) ? parsed : null;
}

function normalizarSexo(val: unknown): Sexo | null {
  if (valorVazio(val)) return null;
  const norm = normalizarTextoChave(String(val));
  if (['m', 'masc', 'masculino', 'homem', 'male'].includes(norm)) return Sexo.MASCULINO;
  if (['f', 'fem', 'feminino', 'mulher', 'female'].includes(norm)) return Sexo.FEMININO;
  if (['o', 'outro', 'outros', 'other', 'nao binario'].includes(norm)) return Sexo.OUTRO;
  return null;
}

function normalizarBooleano(val: unknown): 'true' | 'false' | null {
  if (valorVazio(val)) return null;
  const norm = normalizarTextoChave(String(val));
  if (['true', '1', 's', 'sim', 'yes', 'y', 'v', 'verdadeiro'].includes(norm)) return 'true';
  if (['false', '0', 'n', 'nao', 'no', 'f', 'falso'].includes(norm)) return 'false';
  return null;
}

function normalizarTelefone(val: unknown): string | null {
  if (valorVazio(val)) return null;
  const digits = String(val).replace(/\D/g, '');
  if (digits.length >= 10 && digits.length <= 15) return digits;
  return null;
}

function extrairValorCelulaExcel(cellValue: ExcelJS.CellValue): unknown {
  if (cellValue === null || cellValue === undefined) return null;
  if (cellValue instanceof Date) return cellValue;
  if (typeof cellValue === 'object') {
    if ('result' in cellValue && cellValue.result !== undefined) {
      return cellValue.result;
    }
    if ('text' in cellValue && typeof cellValue.text === 'string') {
      return cellValue.text;
    }
    if ('richText' in cellValue && Array.isArray(cellValue.richText)) {
      return cellValue.richText.map((r) => r.text).join('');
    }
  }
  return cellValue;
}

class ImportacaoService extends BaseService {
  private studyAuthorization = new StudyAuthorization();

  private async parseArquivo(file: UploadedFile): Promise<AbaParseada[]> {
    const ext = file.originalname.toLowerCase().split('.').pop() ?? '';

    if (ext === 'csv' || file.mimetype.includes('csv') || file.mimetype === 'text/plain') {
      let texto = file.buffer.toString('utf8');
      if (texto.includes('\uFFFD')) {
        texto = file.buffer.toString('latin1');
      }
      texto = texto.replace(/^\uFEFF/, '');

      const primeiraLinha = texto.split(/\r?\n/)[0] ?? '';
      const countPontoVirgula = (primeiraLinha.match(/;/g) ?? []).length;
      const countVirgula = (primeiraLinha.match(/,/g) ?? []).length;
      const delimiter = countPontoVirgula >= countVirgula ? ';' : ',';

      const records = parseCsv(texto, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        bom: true,
        delimiter,
        relax_column_count: true,
        to: MAX_LINHAS_PLANILHA + 1,
      }) as Record<string, unknown>[];

      const colunas = records.length > 0 ? Object.keys(records[0]!) : [];
      if (colunas.length > MAX_COLUNAS_PLANILHA) {
        throw new AppError(
          'SPREADSHEET_TOO_WIDE',
          `A planilha excede o limite máximo de ${MAX_COLUNAS_PLANILHA} colunas.`,
          HttpStatus.BAD_REQUEST
        );
      }
      if (records.length > MAX_LINHAS_PLANILHA) {
        throw new AppError(
          'SPREADSHEET_TOO_LARGE',
          `A planilha excede o limite máximo de ${MAX_LINHAS_PLANILHA} linhas.`,
          HttpStatus.BAD_REQUEST
        );
      }
      return [{ nome: 'CSV', colunas, linhas: records }];
    }

    if (ext === 'xlsx' || ext === 'xls' || file.mimetype.includes('spreadsheet')) {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(file.buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);

      const abas: AbaParseada[] = [];

      workbook.eachSheet((sheet) => {
        const headerRow = sheet.getRow(1);
        const colMap = new Map<number, string>();
        const colunas: string[] = [];

        headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
          if (colunas.length >= MAX_COLUNAS_PLANILHA) return;
          const nomeCol = String(extrairValorCelulaExcel(cell.value) ?? '').trim();
          if (nomeCol) {
            colMap.set(colNumber, nomeCol);
            colunas.push(nomeCol);
          }
        });

        if (colunas.length === 0) return;

        if (sheet.rowCount - 1 > MAX_LINHAS_PLANILHA) {
          throw new AppError(
            'SPREADSHEET_TOO_LARGE',
            `A aba "${sheet.name}" excede o limite máximo de ${MAX_LINHAS_PLANILHA} linhas.`,
            HttpStatus.BAD_REQUEST
          );
        }

        const linhas: Record<string, unknown>[] = [];
        for (let r = 2; r <= sheet.rowCount; r++) {
          const row = sheet.getRow(r);
          const obj: Record<string, unknown> = {};
          let temAlgumValor = false;

          for (const [colNum, colNome] of colMap.entries()) {
            const val = extrairValorCelulaExcel(row.getCell(colNum).value);
            if (!valorVazio(val)) temAlgumValor = true;
            obj[colNome] = val;
          }

          if (temAlgumValor) linhas.push(obj);
        }

        abas.push({ nome: sheet.name, colunas, linhas });
      });

      if (abas.length === 0) {
        throw new AppError(
          'EMPTY_SPREADSHEET',
          'A planilha enviada não contém cabeçalhos ou dados válidos.',
          HttpStatus.BAD_REQUEST
        );
      }

      return abas;
    }

    throw new AppError(
      'UNSUPPORTED_FILE_TYPE',
      'Formato não suportado. Envie um arquivo .xlsx ou .csv.',
      HttpStatus.BAD_REQUEST
    );
  }

  async analisarArquivo(userId: number, estudoId: number, file: UploadedFile) {
    limparSessoesExpiradas();
    await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canManageStudy(userId, estudoId);

    const abas = await this.parseArquivo(file);
    const variaveis = await prisma.variavel.findMany({
      where: { estudoId, deletedAt: null },
      orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
    });

    const mapaVariaveis = new Map(variaveis.map((v) => [normalizarTextoChave(v.nome), v]));
    const abaPrincipal = abas[0]!;

    const sugestoesMapeamento = abaPrincipal.colunas.map((coluna) => {
      const norm = normalizarTextoChave(coluna);
      if (['codigo', 'id', 'id_voluntario', 'participante_codigo'].includes(norm)) {
        return { coluna, destino: 'participante_codigo' };
      }
      if (['nome', 'voluntario', 'participante', 'paciente'].includes(norm)) {
        return { coluna, destino: 'participante_nome' };
      }
      if (['sexo', 'genero'].includes(norm)) {
        return { coluna, destino: 'participante_sexo' };
      }
      if (['nascimento', 'data_nascimento', 'dt_nascimento', 'dn'].includes(norm)) {
        return { coluna, destino: 'participante_nascimento' };
      }
      if (['telefone', 'celular', 'whatsapp', 'contato'].includes(norm)) {
        return { coluna, destino: 'participante_telefone' };
      }
      if (['visita', 'tipo_visita', 'momento', 'avaliacao'].includes(norm)) {
        return { coluna, destino: 'visita_tipo' };
      }
      if (['data', 'data_visita', 'data_coleta', 'dt_visita'].includes(norm)) {
        return { coluna, destino: 'visita_data' };
      }
      const varEncontrada = mapaVariaveis.get(norm);
      if (varEncontrada && varEncontrada.dataType !== DataType.calculated) {
        return { coluna, destino: 'variavel', variavelId: varEncontrada.id };
      }
      return { coluna, destino: 'ignorar' };
    });

    for (const [key, s] of sessoesEmMemoria.entries()) {
      if (s.usuarioId === userId && s.estudoId === estudoId) {
        sessoesEmMemoria.delete(key);
      }
    }

    if (sessoesEmMemoria.size >= MAX_SESSOES_MEMORIA) {
      throw new AppError(
        'SERVER_BUSY',
        'Muitas importações simultâneas em andamento. Aguarde alguns instantes.',
        HttpStatus.TOO_MANY_REQUESTS
      );
    }

    const sessionId = crypto.randomBytes(16).toString('hex');
    sessoesEmMemoria.set(sessionId, {
      id: sessionId,
      estudoId,
      usuarioId: userId,
      nomeArquivo: file.originalname,
      abas,
      expiraEm: Date.now() + SESSION_TTL_MS,
    });

    return {
      sessionId,
      nomeArquivo: file.originalname,
      abas: abas.map((a) => ({
        nome: a.nome,
        totalLinhas: a.linhas.length,
        colunas: a.colunas,
      })),
      abaSelecionada: abaPrincipal.nome,
      colunas: abaPrincipal.colunas,
      totalLinhas: abaPrincipal.linhas.length,
      amostra: abaPrincipal.linhas.slice(0, 5),
      sugestoesMapeamento,
    };
  }

  private async prepararSimulacao(
    userId: number,
    estudoId: number,
    data: ExecutarImportacaoInput
  ) {
    limparSessoesExpiradas();
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    const access = await this.studyAuthorization.canManageStudy(userId, estudoId);

    const sessao = sessoesEmMemoria.get(data.sessionId);
    if (!sessao || sessao.estudoId !== estudoId || sessao.usuarioId !== userId) {
      throw new AppError(
        'IMPORT_SESSION_EXPIRED',
        'Sessão de importação expirada ou inválida. Envie a planilha novamente.',
        HttpStatus.NOT_FOUND
      );
    }

    const aba = data.aba
      ? sessao.abas.find((a) => a.nome === data.aba)
      : sessao.abas[0];
    if (!aba) {
      throw new AppError('SHEET_NOT_FOUND', 'Aba da planilha não encontrada.', HttpStatus.BAD_REQUEST);
    }

    const [variaveisExistentes, tiposVisitaExistentes, participacoesExistentes] = await Promise.all([
      prisma.variavel.findMany({ where: { estudoId, deletedAt: null } }),
      prisma.tipoVisita.findMany({ where: { estudoId, deletedAt: null } }),
      prisma.participacaoEstudo.findMany({
        where: { estudoId, deletedAt: null },
        include: { participante: true },
      }),
    ]);

    const querCriarEstrutura =
      data.novasVariaveis.length > 0 || data.novosTiposVisita.length > 0;
    if (querCriarEstrutura && !data.permitirCriarEstrutura) {
      throw new AppError(
        'STRUCTURE_CREATION_NOT_ALLOWED',
        'Ative permitirCriarEstrutura para criar novas variáveis ou tipos de visita durante o mapeamento.',
        HttpStatus.BAD_REQUEST
      );
    }

    // Dicionário combinado (existentes + novas inline)
    type VarDef = {
      chave: string;
      id?: number;
      nome: string;
      unidade?: string | null;
      dataType: DataType;
      allowMultiple: boolean;
      optionsList: string[];
      obrigatoria: boolean;
      valorMin: number | null;
      valorMax: number | null;
      bloqueioLimite: boolean;
    };

    const varPorId = new Map<number, VarDef>();
    const varPorNome = new Map<string, VarDef>();

    for (const v of variaveisExistentes) {
      const def: VarDef = {
        chave: `id:${v.id}`,
        id: v.id,
        nome: v.nome,
        unidade: v.unidade,
        dataType: v.dataType,
        allowMultiple: v.allowMultiple,
        optionsList: parseVariableOptions(v.options),
        obrigatoria: Boolean(v.obrigatoria),
        valorMin: toNullableNumber(v.valorMin),
        valorMax: toNullableNumber(v.valorMax),
        bloqueioLimite: Boolean(v.bloqueioLimite),
      };
      varPorId.set(v.id, def);
      varPorNome.set(normalizarTextoChave(v.nome), def);
    }

    for (const nv of data.novasVariaveis) {
      const key = normalizarTextoChave(nv.nome);
      if (!varPorNome.has(key)) {
        varPorNome.set(key, {
          chave: `new:${nv.nome}`,
          nome: nv.nome,
          unidade: nv.unidade ?? null,
          dataType: nv.dataType,
          allowMultiple: nv.dataType === DataType.choice ? nv.allowMultiple : false,
          optionsList: parseVariableOptions(serializeVariableOptions(nv.options)),
          obrigatoria: false,
          valorMin: null,
          valorMax: null,
          bloqueioLimite: false,
        });
      }
    }

    const tvPorId = new Map<number, { chave: string; id?: number; nome: string }>();
    const tvPorNome = new Map<string, { chave: string; id?: number; nome: string }>();
    const novosTiposVisitaEfetivos: Array<{ nome: string; descricao?: string | null }> = [];
    const novosTiposVisitaKeys = new Set<string>();

    for (const tv of tiposVisitaExistentes) {
      const def = { chave: `id:${tv.id}`, id: tv.id, nome: tv.nome };
      tvPorId.set(tv.id, def);
      tvPorNome.set(normalizarTextoChave(tv.nome), def);
    }
    for (const ntv of data.novosTiposVisita) {
      const key = normalizarTextoChave(ntv.nome);
      if (!tvPorNome.has(key)) {
        tvPorNome.set(key, { chave: `new:${ntv.nome}`, nome: ntv.nome });
        if (!novosTiposVisitaKeys.has(key)) {
          novosTiposVisitaKeys.add(key);
          novosTiposVisitaEfetivos.push({
            nome: ntv.nome,
            descricao: ntv.descricao ?? null,
          });
        }
      }
    }

    const registrarNovoTipoVisitaAuto = (nomeRaw: string) => {
      const nomeLimpo = nomeRaw.trim();
      if (!nomeLimpo || nomeLimpo.length > 100) return null;
      const key = normalizarTextoChave(nomeLimpo);
      const existente = tvPorNome.get(key);
      if (existente) return existente;
      const def = { chave: `new:${nomeLimpo}`, nome: nomeLimpo };
      tvPorNome.set(key, def);
      if (!novosTiposVisitaKeys.has(key)) {
        novosTiposVisitaKeys.add(key);
        novosTiposVisitaEfetivos.push({ nome: nomeLimpo, descricao: null });
      }
      return def;
    };

    const resolverVar = (map: MapeamentoColunaInput): VarDef | null => {
      if (map.variavelId !== undefined) return varPorId.get(map.variavelId) ?? null;
      if (map.novaVariavelNome) return varPorNome.get(normalizarTextoChave(map.novaVariavelNome)) ?? null;
      return null;
    };

    const resolverTv = (tipoVisitaId?: number, nome?: string) => {
      if (tipoVisitaId !== undefined) return tvPorId.get(tipoVisitaId) ?? null;
      if (nome) return tvPorNome.get(normalizarTextoChave(nome)) ?? null;
      return null;
    };

    const erros: ErroLinha[] = [];
    const avisos: ErroLinha[] = [];
    const linhasNormalizadas: LinhaNormalizada[] = [];

    const mapPorDestino = (dest: MapeamentoColunaInput['destino']) =>
      data.mapeamento.find((m) => m.destino === dest);

    const colCodigo = mapPorDestino('participante_codigo')?.coluna;
    const colNome = mapPorDestino('participante_nome')?.coluna;
    const colSexo = mapPorDestino('participante_sexo')?.coluna;
    const colNascimento = mapPorDestino('participante_nascimento')?.coluna;
    const colTelefone = mapPorDestino('participante_telefone')?.coluna;
    const colVisitaTipo = mapPorDestino('visita_tipo')?.coluna;
    const colVisitaData = mapPorDestino('visita_data')?.coluna;
    const colsVariaveis = data.mapeamento.filter((m) => m.destino === 'variavel');

    if (!colCodigo && !colNome) {
      throw new AppError(
        'PARTICIPANT_IDENTIFIER_REQUIRED',
        'Mapeie ao menos uma coluna de identificação do participante (participante_codigo ou participante_nome).',
        HttpStatus.BAD_REQUEST
      );
    }

    const partPorCodigo = new Map(
      participacoesExistentes.map((p) => [p.codigo.toLowerCase(), p])
    );
    const partPorNome = new Map(
      participacoesExistentes
        .filter((p) => p.participante !== null)
        .map((p) => [normalizarTextoChave(p.participante!.nome), p])
    );

    const codigosNovos = new Set<string>();
    const codigosExistentes = new Set<string>();

    const converterValorMedicao = (
      varDef: VarDef,
      rawVal: unknown,
      numeroLinha: number,
      coluna: string
    ): MedicaoPreparada | null | 'ERRO' => {
      if (valorVazio(rawVal)) return null;

      if (varDef.dataType === DataType.calculated) {
        return null;
      }

      if (varDef.dataType === DataType.numeric) {
        const num = normalizarNumero(rawVal);
        if (num === null) {
          erros.push({ linha: numeroLinha, coluna, valor: rawVal, mensagem: 'Valor numérico inválido.' });
          return 'ERRO';
        }
        if (Math.abs(num) > MAX_DECIMAL_ABS) {
          erros.push({
            linha: numeroLinha,
            coluna,
            valor: rawVal,
            mensagem: 'Valor numérico fora do limite suportado (-999999,9999 a 999999,9999).',
          });
          return 'ERRO';
        }
        const faixa = avaliarFaixaVariavel(varDef, num);
        if (faixa.foraDaFaixa && faixa.mensagem) {
          if (faixa.bloqueioLimite) {
            erros.push({ linha: numeroLinha, coluna, valor: rawVal, mensagem: faixa.mensagem });
            return 'ERRO';
          }
          avisos.push({ linha: numeroLinha, coluna, valor: rawVal, mensagem: faixa.mensagem });
        }
        return { variavelChave: varDef.chave, valorNum: num, valorText: null };
      }

      if (varDef.dataType === DataType.integer) {
        const num = normalizarNumero(rawVal);
        if (num === null || !Number.isInteger(num)) {
          erros.push({ linha: numeroLinha, coluna, valor: rawVal, mensagem: 'Valor inteiro inválido.' });
          return 'ERRO';
        }
        if (Math.abs(num) > MAX_DECIMAL_ABS) {
          erros.push({
            linha: numeroLinha,
            coluna,
            valor: rawVal,
            mensagem: 'Valor inteiro fora do limite suportado (-999999 a 999999).',
          });
          return 'ERRO';
        }
        const faixa = avaliarFaixaVariavel(varDef, num);
        if (faixa.foraDaFaixa && faixa.mensagem) {
          if (faixa.bloqueioLimite) {
            erros.push({ linha: numeroLinha, coluna, valor: rawVal, mensagem: faixa.mensagem });
            return 'ERRO';
          }
          avisos.push({ linha: numeroLinha, coluna, valor: rawVal, mensagem: faixa.mensagem });
        }
        return { variavelChave: varDef.chave, valorNum: num, valorText: null };
      }

      if (varDef.dataType === DataType.boolean) {
        const b = normalizarBooleano(rawVal);
        if (b === null) {
          erros.push({ linha: numeroLinha, coluna, valor: rawVal, mensagem: 'Valor booleano inválido (use Sim/Não ou true/false).' });
          return 'ERRO';
        }
        return { variavelChave: varDef.chave, valorNum: null, valorText: b };
      }

      if (varDef.dataType === DataType.text) {
        return { variavelChave: varDef.chave, valorNum: null, valorText: String(rawVal).trim() };
      }

      if (varDef.dataType === DataType.choice) {
        const opcoesNorm = new Map(varDef.optionsList.map((o) => [normalizarTextoChave(o), o]));
        if (varDef.allowMultiple) {
          const partes = String(rawVal)
            .split(/[;|,]/)
            .map((p) => p.trim())
            .filter(Boolean);
          const resolvidas: string[] = [];
          for (const p of partes) {
            const match = opcoesNorm.get(normalizarTextoChave(p));
            if (!match) {
              erros.push({
                linha: numeroLinha,
                coluna,
                valor: rawVal,
                mensagem: `Opção "${p}" não está nas opções permitidas de "${varDef.nome}".`,
              });
              return 'ERRO';
            }
            resolvidas.push(match);
          }
          return {
            variavelChave: varDef.chave,
            valorNum: null,
            valorText: serializeMultiChoiceAnswer(resolvidas),
          };
        }

        const match = opcoesNorm.get(normalizarTextoChave(String(rawVal)));
        if (!match) {
          erros.push({
            linha: numeroLinha,
            coluna,
            valor: rawVal,
            mensagem: `Opção "${rawVal}" não está nas opções permitidas de "${varDef.nome}".`,
          });
          return 'ERRO';
        }
        return { variavelChave: varDef.chave, valorNum: null, valorText: match };
      }

      return null;
    };

    for (let i = 0; i < aba.linhas.length; i++) {
      const row = aba.linhas[i]!;
      const numeroLinha = i + 2; // Linha 1 é cabeçalho
      let linhaTemErro = false;

      const codigoRaw = colCodigo ? row[colCodigo] : undefined;
      const nomeRaw = colNome ? row[colNome] : undefined;
      const codigo = !valorVazio(codigoRaw) ? String(codigoRaw).trim() : undefined;
      const nome = !valorVazio(nomeRaw) ? String(nomeRaw).trim() : undefined;

      if (!codigo && !nome) {
        erros.push({
          linha: numeroLinha,
          coluna: colCodigo ?? colNome ?? 'participante',
          valor: null,
          mensagem: 'Participante sem código nem nome nesta linha.',
        });
        continue;
      }

      if (codigo && codigo.length > MAX_PARTICIPANTE_CODIGO_LEN) {
        erros.push({
          linha: numeroLinha,
          coluna: colCodigo ?? 'participante_codigo',
          valor: codigo,
          mensagem: `Código do participante excede o limite de ${MAX_PARTICIPANTE_CODIGO_LEN} caracteres.`,
        });
        linhaTemErro = true;
      }

      const existente =
        (codigo ? partPorCodigo.get(codigo.toLowerCase()) : undefined) ??
        (nome ? partPorNome.get(normalizarTextoChave(nome)) : undefined);

      let sexo: Sexo | undefined;
      let nascimento: Date | undefined;
      let telefone: string | null | undefined;

      if (colSexo && !valorVazio(row[colSexo])) {
        const s = normalizarSexo(row[colSexo]);
        if (!s) {
          erros.push({ linha: numeroLinha, coluna: colSexo, valor: row[colSexo], mensagem: 'Sexo inválido.' });
          linhaTemErro = true;
        } else {
          sexo = s;
        }
      }

      if (colNascimento && !valorVazio(row[colNascimento])) {
        const dn = normalizarData(row[colNascimento]);
        if (!dn) {
          erros.push({ linha: numeroLinha, coluna: colNascimento, valor: row[colNascimento], mensagem: 'Data de nascimento inválida.' });
          linhaTemErro = true;
        } else {
          nascimento = dn;
        }
      }

      if (colTelefone && !valorVazio(row[colTelefone])) {
        telefone = normalizarTelefone(row[colTelefone]);
      }

      if (!existente) {
        if (!nome) {
          erros.push({
            linha: numeroLinha,
            coluna: colNome ?? colCodigo ?? 'nome',
            valor: codigo ?? null,
            mensagem: 'Novo participante requer coluna de nome (ou código já existente no estudo).',
          });
          linhaTemErro = true;
        }
        if (!sexo) sexo = Sexo.OUTRO;
        if (!nascimento) nascimento = new Date(Date.UTC(1900, 0, 1));
        codigosNovos.add((codigo ?? nome ?? '').toLowerCase());
      } else {
        codigosExistentes.add(existente.codigo.toLowerCase());
      }

      const dataPadrao = data.dataVisitaPadrao ?? new Date();
      let dataVisitaLinha = dataPadrao;
      if (colVisitaData && !valorVazio(row[colVisitaData])) {
        const d = normalizarData(row[colVisitaData]);
        if (!d) {
          erros.push({ linha: numeroLinha, coluna: colVisitaData, valor: row[colVisitaData], mensagem: 'Data da visita inválida.' });
          linhaTemErro = true;
        } else {
          dataVisitaLinha = d;
        }
      }

      const visitasLinha: LinhaNormalizada['visitas'] = [];

      if (data.layout === 'long') {
        const tipoNomeRaw = colVisitaTipo ? row[colVisitaTipo] : undefined;
        let tvDef =
          !valorVazio(tipoNomeRaw)
            ? tvPorNome.get(normalizarTextoChave(String(tipoNomeRaw)))
            : resolverTv(data.tipoVisitaPadraoId, data.tipoVisitaPadraoNome);

        if (!tvDef && !valorVazio(tipoNomeRaw) && data.permitirCriarEstrutura) {
          tvDef = registrarNovoTipoVisitaAuto(String(tipoNomeRaw)) ?? undefined;
        } else if (
          !tvDef &&
          valorVazio(tipoNomeRaw) &&
          data.tipoVisitaPadraoNome &&
          data.permitirCriarEstrutura
        ) {
          tvDef = registrarNovoTipoVisitaAuto(data.tipoVisitaPadraoNome) ?? undefined;
        }

        if (!tvDef) {
          const nomeInformado = !valorVazio(tipoNomeRaw) ? String(tipoNomeRaw).trim() : null;
          erros.push({
            linha: numeroLinha,
            coluna: colVisitaTipo ?? 'visita_tipo',
            valor: tipoNomeRaw ?? null,
            mensagem: nomeInformado
              ? nomeInformado.length > 100
                ? 'Nome do tipo de visita excede o limite de 100 caracteres.'
                : `Tipo de visita "${nomeInformado}" não encontrado no estudo. Cadastre-o antes ou habilite "Permitir criar novas variáveis ou tipos de visita".`
              : 'Tipo de visita não encontrado ou não informado.',
          });
          linhaTemErro = true;
        } else {
          const medicoes: MedicaoPreparada[] = [];
          for (const mapVar of colsVariaveis) {
            const varDef = resolverVar(mapVar);
            if (!varDef) {
              erros.push({
                linha: numeroLinha,
                coluna: mapVar.coluna,
                valor: row[mapVar.coluna],
                mensagem: 'Variável de destino não encontrada.',
              });
              linhaTemErro = true;
              continue;
            }
            const res = converterValorMedicao(varDef, row[mapVar.coluna], numeroLinha, mapVar.coluna);
            if (res === 'ERRO') linhaTemErro = true;
            else if (res !== null) medicoes.push(res);
          }

          visitasLinha.push({
            tipoVisitaChave: tvDef.chave,
            data: dataVisitaLinha,
            medicoes,
          });
        }
      } else {
        // Layout WIDE: agrupa colunas por tipoVisita
        const medicoesPorTv = new Map<string, MedicaoPreparada[]>();

        for (const mapVar of colsVariaveis) {
          const varDef = resolverVar(mapVar);
          const tvDef =
            resolverTv(mapVar.tipoVisitaId, mapVar.novoTipoVisitaNome) ??
            resolverTv(data.tipoVisitaPadraoId, data.tipoVisitaPadraoNome);

          if (!varDef || !tvDef) {
            erros.push({
              linha: numeroLinha,
              coluna: mapVar.coluna,
              valor: row[mapVar.coluna],
              mensagem: 'No modo wide, cada coluna de variável deve estar associada a uma variável e a um tipo de visita.',
            });
            linhaTemErro = true;
            continue;
          }

          const res = converterValorMedicao(varDef, row[mapVar.coluna], numeroLinha, mapVar.coluna);
          if (res === 'ERRO') {
            linhaTemErro = true;
          } else if (res !== null) {
            const lista = medicoesPorTv.get(tvDef.chave) ?? [];
            lista.push(res);
            medicoesPorTv.set(tvDef.chave, lista);
          }
        }

        for (const [tvChave, medicoes] of medicoesPorTv.entries()) {
          if (medicoes.length > 0) {
            visitasLinha.push({
              tipoVisitaChave: tvChave,
              data: dataVisitaLinha,
              medicoes,
            });
          }
        }
      }

      if (!linhaTemErro) {
        const obrigatoriasEstudo = variaveisExistentes.filter(
          (v) => v.obrigatoria && v.dataType !== DataType.calculated
        );
        if (obrigatoriasEstudo.length > 0) {
          for (const v of visitasLinha) {
            const chavesPresentes = new Set(v.medicoes.map((m) => m.variavelChave));
            for (const reqVar of obrigatoriasEstudo) {
              if (!chavesPresentes.has(`id:${reqVar.id}`)) {
                avisos.push({
                  linha: numeroLinha,
                  coluna: reqVar.nome,
                  valor: null,
                  mensagem: `Variável obrigatória "${reqVar.nome}" não preenchida nesta linha (a visita será salva como Rascunho).`,
                });
              }
            }
          }
        }

        linhasNormalizadas.push({
          numeroLinha,
          participante: {
            ...(codigo !== undefined ? { codigo } : {}),
            ...(nome !== undefined ? { nome } : {}),
            ...(sexo !== undefined ? { sexo } : {}),
            ...(nascimento !== undefined ? { nascimento } : {}),
            ...(telefone !== undefined ? { telefone } : {}),
          },
          visitas: visitasLinha,
        });
      }
    }

    const totalMedicoes = linhasNormalizadas.reduce(
      (acc, l) => acc + l.visitas.reduce((a, v) => a + v.medicoes.length, 0),
      0
    );
    const totalVisitas = linhasNormalizadas.reduce((acc, l) => acc + l.visitas.length, 0);

    return {
      estudo,
      access,
      sessao,
      aba,
      linhasNormalizadas,
      novosTiposVisitaEfetivos,
      erros,
      avisos,
      resumo: {
        totalLinhasArquivo: aba.linhas.length,
        linhasValidas: linhasNormalizadas.length,
        linhasComErro: aba.linhas.length - linhasNormalizadas.length,
        participantesNovosEstimados: codigosNovos.size,
        participantesExistentesEncontrados: codigosExistentes.size,
        visitasEstimadas: totalVisitas,
        medicoesEstimadas: totalMedicoes,
        novasVariaveisCriar: data.novasVariaveis.length,
        novosTiposVisitaCriar: novosTiposVisitaEfetivos.length,
        totalAvisos: avisos.length,
      },
    };
  }

  async validar(userId: number, estudoId: number, data: ExecutarImportacaoInput) {
    const sim = await this.prepararSimulacao(userId, estudoId, data);
    return {
      valido: sim.erros.length === 0,
      resumo: sim.resumo,
      erros: sim.erros.slice(0, 100),
      totalErros: sim.erros.length,
      avisos: sim.avisos.slice(0, 100),
      totalAvisos: sim.avisos.length,
    };
  }

  async confirmar(userId: number, estudoId: number, data: ExecutarImportacaoInput) {
    const sim = await this.prepararSimulacao(userId, estudoId, data);

    if (sim.estudo.status !== StatusEstudo.EM_ANDAMENTO) {
      throw new AppError(
        'STUDY_NOT_COLLECTING',
        'Para confirmar a importação de dados, o estudo deve estar com status EM_ANDAMENTO.',
        HttpStatus.CONFLICT
      );
    }

    if (sim.erros.length > 0 && !data.pularLinhasInvalidas) {
      throw new AppError(
        'IMPORT_VALIDATION_ERRORS',
        `Foram encontrados ${sim.erros.length} erros de validação. Corrija a planilha ou habilite pularLinhasInvalidas.`,
        HttpStatus.BAD_REQUEST
      );
    }

    const resultado = await prisma.$transaction(
      async (tx) => {
        // 1. Criar novas variáveis e tipos de visita solicitados no mapeamento
        const mapaVarChaveId = new Map<string, number>();
        const varsAtuais = await tx.variavel.findMany({ where: { estudoId, deletedAt: null } });
        const varAtualPorNome = new Map(
          varsAtuais.map((v) => [normalizarTextoChave(v.nome), v.id])
        );
        let nextVarOrdem = varsAtuais.reduce((m, v) => Math.max(m, v.ordem), -1) + 1;
        for (const v of varsAtuais) mapaVarChaveId.set(`id:${v.id}`, v.id);

        for (const nv of data.novasVariaveis) {
          const nomeKey = normalizarTextoChave(nv.nome);
          const existenteId = varAtualPorNome.get(nomeKey);
          if (existenteId !== undefined) {
            mapaVarChaveId.set(`new:${nv.nome}`, existenteId);
            continue;
          }
          const criada = await tx.variavel.create({
            data: {
              estudoId,
              nome: nv.nome,
              unidade: nv.unidade ?? null,
              dataType: nv.dataType,
              allowMultiple: nv.dataType === DataType.choice ? nv.allowMultiple : false,
              options:
                nv.dataType === DataType.choice ? serializeVariableOptions(nv.options) : null,
              ordem: nextVarOrdem++,
            },
          });
          varAtualPorNome.set(nomeKey, criada.id);
          mapaVarChaveId.set(`new:${nv.nome}`, criada.id);
        }

        const mapaTvChaveId = new Map<string, number>();
        const tvsAtuais = await tx.tipoVisita.findMany({ where: { estudoId, deletedAt: null } });
        const tvAtualPorNome = new Map(
          tvsAtuais.map((t) => [normalizarTextoChave(t.nome), t.id])
        );
        let nextTvOrdem = tvsAtuais.reduce((m, t) => Math.max(m, t.ordem), -1) + 1;
        for (const t of tvsAtuais) mapaTvChaveId.set(`id:${t.id}`, t.id);

        for (const ntv of sim.novosTiposVisitaEfetivos) {
          const nomeKey = normalizarTextoChave(ntv.nome);
          const existenteId = tvAtualPorNome.get(nomeKey);
          if (existenteId !== undefined) {
            mapaTvChaveId.set(`new:${ntv.nome}`, existenteId);
            continue;
          }
          const criado = await tx.tipoVisita.create({
            data: {
              estudoId,
              nome: ntv.nome,
              descricao: ntv.descricao ?? null,
              ordem: nextTvOrdem++,
            },
          });
          tvAtualPorNome.set(nomeKey, criado.id);
          mapaTvChaveId.set(`new:${ntv.nome}`, criado.id);
        }

        // 2. Cache de participações existentes e códigos ocupados (inclusive soft-deleted)
        const participacoesExistentes = await tx.participacaoEstudo.findMany({
          where: { estudoId, deletedAt: null },
          include: { participante: true },
        });
        const todasParticipacoes = await tx.participacaoEstudo.findMany({
          where: { estudoId },
          select: { codigo: true },
        });
        const visitasExistentes = await tx.visita.findMany({
          where: { participacaoEstudo: { estudoId } },
          select: {
            id: true,
            participacaoEstudoId: true,
            tipoVisitaId: true,
            data: true,
            deletedAt: true,
          },
        });

        const partPorCodigo = new Map(
          participacoesExistentes.map((p) => [p.codigo.toLowerCase(), p])
        );
        const partPorNome = new Map(
          participacoesExistentes
            .filter((p) => p.participante !== null)
            .map((p) => [normalizarTextoChave(p.participante!.nome), p])
        );

        const codigosOcupados = new Set<string>();
        let ultimoNumeroCodigo = 0;
        for (const p of todasParticipacoes) {
          codigosOcupados.add(p.codigo.toLowerCase());
          const parts = p.codigo.split('-');
          const n = parts[1] ? parseInt(parts[1], 10) : NaN;
          if (Number.isFinite(n) && n > ultimoNumeroCodigo) ultimoNumeroCodigo = n;
        }

        const visitaPorChave = new Map<
          string,
          { id: number; participacaoEstudoId: number; tipoVisitaId: number; deletedAt: Date | null }
        >();
        for (const v of visitasExistentes) {
          visitaPorChave.set(`${v.participacaoEstudoId}:${v.tipoVisitaId}`, v);
        }

        let participantesCriados = 0;
        let visitasCriadas = 0;
        let medicoesCriadas = 0;
        const createdByLabel = `${sim.access.usuario.nome} (Importação)`.slice(0, 150);
        const createdById = sim.access.usuario.id;

        // 3. Resolver/criar participantes e agrupar visitas + medições em memória
        type VisitaPlanejada = {
          participacaoEstudoId: number;
          tipoVisitaId: number;
          data: Date;
        };
        type MedicaoPlanejada = {
          visitaChave: string;
          variavelId: number;
          valorNum: number | null;
          valorText: string | null;
        };

        const novasVisitasPorChave = new Map<string, VisitaPlanejada>();
        const visitasRestaurar = new Map<number, Date>();
        const medicoesPlanejadas: MedicaoPlanejada[] = [];
        const chavesVisitasAfetadas = new Set<string>();

        for (const linha of sim.linhasNormalizadas) {
          let participacao =
            (linha.participante.codigo
              ? partPorCodigo.get(linha.participante.codigo.toLowerCase())
              : undefined) ??
            (linha.participante.nome
              ? partPorNome.get(normalizarTextoChave(linha.participante.nome))
              : undefined);

          if (!participacao) {
            let codigoFinal = linha.participante.codigo;
            if (!codigoFinal || codigosOcupados.has(codigoFinal.toLowerCase())) {
              do {
                ultimoNumeroCodigo += 1;
                codigoFinal = `${sim.estudo.sigla}-${ultimoNumeroCodigo.toString().padStart(3, '0')}`;
              } while (codigosOcupados.has(codigoFinal.toLowerCase()));
            }

            participacao = await tx.participacaoEstudo.create({
              data: {
                estudo: { connect: { id: estudoId } },
                codigo: codigoFinal,
                participante: {
                  create: {
                    nome: linha.participante.nome ?? linha.participante.codigo ?? 'Sem Nome',
                    telefone: linha.participante.telefone ?? null,
                    sexo: linha.participante.sexo ?? Sexo.OUTRO,
                    nascimento: linha.participante.nascimento ?? new Date(Date.UTC(1900, 0, 1)),
                  },
                },
              },
              include: { participante: true },
            });

            codigosOcupados.add(participacao.codigo.toLowerCase());
            partPorCodigo.set(participacao.codigo.toLowerCase(), participacao);
            if (participacao.participante) {
              partPorNome.set(normalizarTextoChave(participacao.participante.nome), participacao);
            }
            participantesCriados += 1;
          } else if (participacao.tcleRevogadoEm !== null) {
            throw new AppError(
              'CONSENT_REVOKED',
              `O participante ${participacao.codigo} revogou o TCLE; remova suas linhas da planilha para importar.`,
              HttpStatus.CONFLICT
            );
          }

          for (const visitaData of linha.visitas) {
            const tipoVisitaId = mapaTvChaveId.get(visitaData.tipoVisitaChave);
            if (!tipoVisitaId) continue;

            const visitaChave = `${participacao.id}:${tipoVisitaId}`;
            const visitaExistente = visitaPorChave.get(visitaChave);

            if (!visitaExistente) {
              if (!novasVisitasPorChave.has(visitaChave)) {
                novasVisitasPorChave.set(visitaChave, {
                  participacaoEstudoId: participacao.id,
                  tipoVisitaId,
                  data: visitaData.data,
                });
              }
            } else if (visitaExistente.deletedAt !== null && data.politicaConflito === 'atualizar') {
              visitasRestaurar.set(visitaExistente.id, visitaData.data);
            }

            chavesVisitasAfetadas.add(visitaChave);

            for (const med of visitaData.medicoes) {
              const variavelId = mapaVarChaveId.get(med.variavelChave);
              if (!variavelId) continue;
              medicoesPlanejadas.push({
                visitaChave,
                variavelId,
                valorNum: med.valorNum,
                valorText: med.valorText,
              });
            }
          }
        }

        // 4. Persistir novas visitas em lote (elimina N+1 de findUnique + create)
        const obrigatoriasIds = new Set(
          varsAtuais
            .filter((v) => v.obrigatoria && v.dataType !== DataType.calculated)
            .map((v) => v.id)
        );
        const varsPresentesPorVisitaChave = new Map<string, Set<number>>();
        for (const m of medicoesPlanejadas) {
          const set = varsPresentesPorVisitaChave.get(m.visitaChave) ?? new Set<number>();
          set.add(m.variavelId);
          varsPresentesPorVisitaChave.set(m.visitaChave, set);
        }

        const novasVisitasLista = Array.from(novasVisitasPorChave.values());
        if (novasVisitasLista.length > 0) {
          for (let i = 0; i < novasVisitasLista.length; i += BATCH_INSERT_CHUNK_SIZE) {
            const chunk = novasVisitasLista.slice(i, i + BATCH_INSERT_CHUNK_SIZE);
            const res = await tx.visita.createMany({
              data: chunk.map((v) => {
                const chave = `${v.participacaoEstudoId}:${v.tipoVisitaId}`;
                const presentes = varsPresentesPorVisitaChave.get(chave) ?? new Set<number>();
                let todasObrigatorias = true;
                for (const reqId of obrigatoriasIds) {
                  if (!presentes.has(reqId)) {
                    todasObrigatorias = false;
                    break;
                  }
                }
                const statusInicial =
                  todasObrigatorias && presentes.size > 0
                    ? StatusVisita.CONCLUIDA
                    : StatusVisita.RASCUNHO;
                return {
                  participacaoEstudoId: v.participacaoEstudoId,
                  tipoVisitaId: v.tipoVisitaId,
                  data: v.data,
                  status: statusInicial,
                  createdBy: createdByLabel,
                  createdById,
                };
              }),
              skipDuplicates: true,
            });
            visitasCriadas += res.count;
          }

          const participacoesComNovasVisitas = Array.from(
            new Set(novasVisitasLista.map((v) => v.participacaoEstudoId))
          );
          const visitasRecemCriadas = await tx.visita.findMany({
            where: { participacaoEstudoId: { in: participacoesComNovasVisitas } },
            select: {
              id: true,
              participacaoEstudoId: true,
              tipoVisitaId: true,
              deletedAt: true,
            },
          });
          for (const v of visitasRecemCriadas) {
            visitaPorChave.set(`${v.participacaoEstudoId}:${v.tipoVisitaId}`, v);
          }
        }

        for (const [visitaId, novaData] of visitasRestaurar.entries()) {
          await tx.visita.update({
            where: { id: visitaId },
            data: { deletedAt: null, data: novaData },
          });
        }

        // 5. Carregar medições existentes das visitas pré-existentes afetadas e persistir em lote
        const visitasExistentesIds = new Set(visitasExistentes.map((v) => v.id));
        const visitasAfetadasIds = Array.from(chavesVisitasAfetadas)
          .map((chave) => visitaPorChave.get(chave)?.id)
          .filter((id): id is number => id !== undefined);
        const visitasPreExistentesAfetadasIds = visitasAfetadasIds.filter((id) =>
          visitasExistentesIds.has(id)
        );

        const medExistentePorChave = new Map<string, number>();
        if (visitasPreExistentesAfetadasIds.length > 0 && medicoesPlanejadas.length > 0) {
          for (
            let i = 0;
            i < visitasPreExistentesAfetadasIds.length;
            i += BATCH_INSERT_CHUNK_SIZE
          ) {
            const chunkIds = visitasPreExistentesAfetadasIds.slice(
              i,
              i + BATCH_INSERT_CHUNK_SIZE
            );
            const medicoesAtuais = await tx.medicao.findMany({
              where: { visitaId: { in: chunkIds } },
              select: { id: true, visitaId: true, variavelId: true },
            });
            for (const m of medicoesAtuais) {
              const key = `${m.visitaId}:${m.variavelId}`;
              if (!medExistentePorChave.has(key)) {
                medExistentePorChave.set(key, m.id);
              }
            }
          }
        }

        const novasMedicoesPorChave = new Map<
          string,
          {
            visitaId: number;
            variavelId: number;
            valorNum: number | null;
            valorText: string | null;
          }
        >();
        const medicoesAtualizarPorId = new Map<
          number,
          { valorNum: number | null; valorText: string | null }
        >();

        for (const med of medicoesPlanejadas) {
          const visita = visitaPorChave.get(med.visitaChave);
          if (!visita) continue;

          const medKey = `${visita.id}:${med.variavelId}`;
          const existingId = medExistentePorChave.get(medKey);

          if (existingId === undefined) {
            if (
              !novasMedicoesPorChave.has(medKey) ||
              data.politicaConflito === 'atualizar'
            ) {
              novasMedicoesPorChave.set(medKey, {
                visitaId: visita.id,
                variavelId: med.variavelId,
                valorNum: med.valorNum,
                valorText: med.valorText,
              });
            }
          } else if (data.politicaConflito === 'atualizar') {
            medicoesAtualizarPorId.set(existingId, {
              valorNum: med.valorNum,
              valorText: med.valorText,
            });
          }
        }

        const novasMedicoesLista = Array.from(novasMedicoesPorChave.values());
        if (novasMedicoesLista.length > 0) {
          for (let i = 0; i < novasMedicoesLista.length; i += BATCH_INSERT_CHUNK_SIZE) {
            const chunk = novasMedicoesLista.slice(i, i + BATCH_INSERT_CHUNK_SIZE);
            const res = await tx.medicao.createMany({
              data: chunk.map((m) => ({
                visitaId: m.visitaId,
                variavelId: m.variavelId,
                valorNum: m.valorNum,
                valorText: m.valorText,
                createdBy: createdByLabel,
                createdById,
              })),
            });
            medicoesCriadas += res.count;
          }
        }

        for (const [medicaoId, valores] of medicoesAtualizarPorId.entries()) {
          await tx.medicao.update({
            where: { id: medicaoId },
            data: {
              valorNum: valores.valorNum,
              valorText: valores.valorText,
              deletedAt: null,
            },
          });
          medicoesCriadas += 1;
        }

        // 6. Recalcular variáveis calculadas somente quando o estudo possuir fórmulas
        const temVariavelCalculada = varsAtuais.some(
          (v) => v.dataType === DataType.calculated
        );
        if (temVariavelCalculada) {
          for (const visitaId of visitasAfetadasIds) {
            await FormulaEvaluationService.recalcularVisita(visitaId, tx);
          }
        }

        // 7. Registrar auditoria
        const log = await tx.importacaoLog.create({
          data: {
            estudoId,
            usuarioId: sim.access.usuario.id,
            usuarioNome: sim.access.usuario.nome.slice(0, 150),
            nomeArquivo: sim.sessao.nomeArquivo.slice(0, 255),
            layout: data.layout,
            participantesCriados,
            visitasCriadas,
            medicoesCriadas,
            linhasIgnoradas: sim.aba.linhas.length - sim.linhasNormalizadas.length,
            resumo: {
              errosIgnorados: sim.erros.slice(0, 50).map((e) => ({
                linha: e.linha,
                coluna: e.coluna,
                mensagem: e.mensagem,
              })),
            } as unknown as Prisma.InputJsonValue,
          },
        });

        return log;
      },
      {
        maxWait: TRANSACTION_MAX_WAIT_MS,
        timeout: TRANSACTION_TIMEOUT_MS,
      }
    );

    sessoesEmMemoria.delete(data.sessionId);
    return resultado;
  }

  async listarLogs(userId: number, estudoId: number) {
    await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canView(userId, estudoId);

    return prisma.importacaoLog.findMany({
      where: { estudoId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async gerarModeloPlanilha(
    userId: number,
    estudoId: number,
    layout: 'long' | 'wide' = 'long'
  ): Promise<{ buffer: Buffer; filename: string }> {
    const estudo = await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canManageStudy(userId, estudoId);

    const [variaveis, tiposVisita] = await Promise.all([
      prisma.variavel.findMany({
        where: { estudoId, deletedAt: null },
        orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
      }),
      prisma.tipoVisita.findMany({
        where: { estudoId, deletedAt: null },
        orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
      }),
    ]);

    const variaveisColetaveis = variaveis.filter((v) => v.dataType !== DataType.calculated);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'BioRehab Lab';
    wb.created = new Date();

    const dataSheet = wb.addWorksheet('Dados', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    const listSheet = wb.addWorksheet('_Listas', { state: 'veryHidden' });
    const guideSheet = wb.addWorksheet('Instrucoes', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    let nextListCol = 1;
    const registerListRange = (values: string[]): string | null => {
      if (values.length === 0) return null;
      const colIdx = nextListCol++;
      const colLetter = listSheet.getColumn(colIdx).letter;
      values.forEach((v, i) => {
        listSheet.getCell(i + 1, colIdx).value = v;
      });
      return `'_Listas'!$${colLetter}$1:$${colLetter}$${values.length}`;
    };

    const sexoRange = registerListRange(['Masculino', 'Feminino', 'Outro']);
    const boolRange = registerListRange(['Sim', 'Não']);
    const visitaRange =
      tiposVisita.length > 0 ? registerListRange(tiposVisita.map((t) => t.nome)) : null;

    type ColSpec = {
      header: string;
      width: number;
      dataType?: DataType;
      allowMultiple?: boolean;
      options?: string[];
      obrigatoria?: boolean;
      valorMin?: number | null;
      valorMax?: number | null;
      bloqueioLimite?: boolean;
      unidade?: string | null;
      listFormula?: string | null;
      descricao: string;
    };

    const colSpecs: ColSpec[] = [
      {
        header: 'Codigo',
        width: 14,
        descricao: 'Código do participante no estudo (máx. 20 caracteres; opcional se Nome for informado).',
      },
      {
        header: 'Nome',
        width: 26,
        descricao: 'Nome completo do participante (obrigatório para novos participantes).',
      },
      {
        header: 'Sexo',
        width: 14,
        listFormula: sexoRange,
        descricao: 'Masculino, Feminino ou Outro.',
      },
      {
        header: 'Data_Nascimento',
        width: 18,
        descricao: 'Data de nascimento no formato DD/MM/AAAA.',
      },
      {
        header: 'Telefone',
        width: 18,
        descricao: 'Telefone com DDD (10 a 15 dígitos; opcional).',
      },
    ];

    if (layout === 'long') {
      colSpecs.push({
        header: 'Visita',
        width: 18,
        listFormula: visitaRange,
        descricao:
          tiposVisita.length > 0
            ? `Tipo de visita cadastrado: ${tiposVisita.map((t) => t.nome).join(', ')}.`
            : 'Nome do tipo de visita (ex.: Pré, Pós).',
      });
      colSpecs.push({
        header: 'Data_Visita',
        width: 16,
        descricao: 'Data da avaliação no formato DD/MM/AAAA (opcional se informar data padrão).',
      });

      for (const v of variaveisColetaveis) {
        const opts = parseVariableOptions(v.options);
        const listFormula =
          v.dataType === DataType.boolean
            ? boolRange
            : v.dataType === DataType.choice && !v.allowMultiple
              ? registerListRange(opts)
              : null;
        const min = toNullableNumber(v.valorMin);
        const max = toNullableNumber(v.valorMax);
        const faixaDesc =
          min !== null && max !== null
            ? `Faixa esperada: ${min} a ${max}`
            : min !== null
              ? `Mínimo: ${min}`
              : max !== null
                ? `Máximo: ${max}`
                : '';

        colSpecs.push({
          header: v.nome,
          width: Math.max(18, Math.min(36, v.nome.length + 6)),
          dataType: v.dataType,
          allowMultiple: v.allowMultiple,
          options: opts,
          obrigatoria: v.obrigatoria,
          valorMin: min,
          valorMax: max,
          bloqueioLimite: v.bloqueioLimite,
          unidade: v.unidade,
          listFormula,
          descricao: [
            v.unidade ? `Unidade: ${v.unidade}` : null,
            v.obrigatoria ? 'Obrigatória na visita' : 'Opcional',
            faixaDesc || null,
            v.dataType === DataType.choice && opts.length > 0
              ? `${v.allowMultiple ? 'Múltipla escolha (separe com ";")' : 'Opções'}: ${opts.join(', ')}`
              : null,
          ]
            .filter(Boolean)
            .join(' | '),
        });
      }
    } else {
      colSpecs.push({
        header: 'Data_Visita',
        width: 16,
        descricao: 'Data da avaliação no formato DD/MM/AAAA.',
      });

      const visitasParaWide =
        tiposVisita.length > 0 ? tiposVisita : [{ id: 0, nome: 'Visita 1' }];

      for (const tv of visitasParaWide) {
        for (const v of variaveisColetaveis) {
          const opts = parseVariableOptions(v.options);
          const listFormula =
            v.dataType === DataType.boolean
              ? boolRange
              : v.dataType === DataType.choice && !v.allowMultiple
                ? registerListRange(opts)
                : null;
          const min = toNullableNumber(v.valorMin);
          const max = toNullableNumber(v.valorMax);
          const header = `${tv.nome} - ${v.nome}`;

          colSpecs.push({
            header,
            width: Math.max(20, Math.min(40, header.length + 4)),
            dataType: v.dataType,
            allowMultiple: v.allowMultiple,
            options: opts,
            obrigatoria: v.obrigatoria,
            valorMin: min,
            valorMax: max,
            bloqueioLimite: v.bloqueioLimite,
            unidade: v.unidade,
            listFormula,
            descricao: `Visita "${tv.nome}" · Variável "${v.nome}"${v.unidade ? ` (${v.unidade})` : ''}`,
          });
        }
      }
    }

    dataSheet.columns = colSpecs.map((c) => ({ header: c.header, width: c.width }));
    const headerRow = dataSheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF122B78' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
    headerRow.height = 24;

    // Aplica validações nativas do Excel nas linhas 2..500
    const MAX_TEMPLATE_ROWS = 500;
    colSpecs.forEach((spec, idx) => {
      const colLetter = dataSheet.getColumn(idx + 1).letter;
      const applyValidation = (validation: ExcelJS.DataValidation) => {
        for (let r = 2; r <= MAX_TEMPLATE_ROWS; r++) {
          dataSheet.getCell(`${colLetter}${r}`).dataValidation = validation;
        }
      };

      if (spec.listFormula) {
        applyValidation({
          type: 'list',
          allowBlank: true,
          formulae: [spec.listFormula],
          showErrorMessage: true,
          errorStyle: 'warning',
          errorTitle: 'Valor fora da lista',
          error: 'Selecione um valor da lista ou verifique a grafia esperada.',
        });
      } else if (
        (spec.dataType === DataType.numeric || spec.dataType === DataType.integer) &&
        (spec.valorMin !== null || spec.valorMax !== null)
      ) {
        const type = spec.dataType === DataType.integer ? 'whole' : 'decimal';
        const min = spec.valorMin ?? -999999;
        const max = spec.valorMax ?? 999999;
        applyValidation({
          type,
          operator: 'between',
          allowBlank: true,
          formulae: [min, max],
          showInputMessage: true,
          promptTitle: spec.header,
          prompt: `Faixa esperada: ${min} a ${max}${spec.unidade ? ` ${spec.unidade}` : ''}`,
          showErrorMessage: true,
          errorStyle: spec.bloqueioLimite ? 'stop' : 'warning',
          errorTitle: 'Valor fora da faixa',
          error: `Informe um valor entre ${min} e ${max}${spec.unidade ? ` ${spec.unidade}` : ''}.`,
        });
      }
    });

    // Aba de instruções e dicionário de colunas
    guideSheet.columns = [
      { header: 'Coluna', width: 32 },
      { header: 'Tipo', width: 16 },
      { header: 'Unidade', width: 12 },
      { header: 'Obrigatória', width: 14 },
      { header: 'Limites (Min - Max)', width: 22 },
      { header: 'Orientações', width: 64 },
    ];
    const gHeader = guideSheet.getRow(1);
    gHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    gHeader.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF122B78' },
    };

    for (const spec of colSpecs) {
      const limiteTxt =
        spec.valorMin !== null || spec.valorMax !== null
          ? `${spec.valorMin ?? '—'} a ${spec.valorMax ?? '—'}${spec.bloqueioLimite ? ' (bloqueio)' : ' (alerta)'}`
          : '—';
      guideSheet.addRow([
        spec.header,
        spec.dataType ?? 'identificação',
        spec.unidade ?? '—',
        spec.obrigatoria ? 'Sim' : 'Não',
        limiteTxt,
        spec.descricao,
      ]);
    }

    if (tiposVisita.length > 0) {
      guideSheet.addRow([]);
      const tvTitle = guideSheet.addRow(['Tipos de Visita do Estudo', 'Dia alvo', 'Tolerância (± dias)', 'Descrição']);
      tvTitle.font = { bold: true };
      for (const tv of tiposVisita) {
        guideSheet.addRow([
          tv.nome,
          tv.diaAlvo !== null ? `D+${tv.diaAlvo}` : 'Sem agenda',
          tv.toleranciaDias !== null ? `±${tv.toleranciaDias}` : '—',
          tv.descricao ?? '—',
        ]);
      }
    }

    const raw = await wb.xlsx.writeBuffer();
    const safeSigla = estudo.sigla.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return {
      buffer: Buffer.from(raw),
      filename: `modelo-importacao-${safeSigla || estudo.id}-${layout}.xlsx`,
    };
  }
}

export default ImportacaoService;
