import { DataType, Papel, StatusEstudo, StatusVisita } from '@prisma/client';
import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/config/prisma';
import auditService from '../src/modules/auditoria/AuditService';
import studyFollowupService from '../src/modules/estudos/services/StudyFollowupService';
import ImportacaoService from '../src/modules/importacao/services/ImportacaoService';
import FormulaEvaluationService from '../src/modules/medicoes/services/FormulaEvaluationService';
import MedicaoService from '../src/modules/medicoes/services/MedicaoService';
import VisitaService from '../src/modules/visitas/services/VisitaService';
import type { UploadedFile } from '../src/types/express';
import {
  avaliarFaixaVariavel,
  calcularJanelaVisita,
  resolverDataAncoraParticipante,
} from '../src/utils/quality-rules';

describe('Coleta e Qualidade de Dados (Fase 1)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('avaliarFaixaVariavel detecta valores fora da faixa com bloqueio rígido ou alerta suave', () => {
    const varSoft = {
      nome: 'Salto',
      unidade: 'cm',
      dataType: DataType.numeric,
      valorMin: 50,
      valorMax: 250,
      bloqueioLimite: false,
    };

    expect(avaliarFaixaVariavel(varSoft, 120).foraDaFaixa).toBe(false);
    const softOut = avaliarFaixaVariavel(varSoft, 310);
    expect(softOut.foraDaFaixa).toBe(true);
    expect(softOut.bloqueioLimite).toBe(false);
    expect(softOut.mensagem).toContain('50 a 250 cm');

    const varHard = { ...varSoft, bloqueioLimite: true };
    const hardOut = avaliarFaixaVariavel(varHard, 10);
    expect(hardOut.foraDaFaixa).toBe(true);
    expect(hardOut.bloqueioLimite).toBe(true);
  });

  it('MedicaoService bloqueia fora da faixa com bloqueioLimite=true e retorna alerta com bloqueioLimite=false', async () => {
    const service = new MedicaoService() as unknown as {
      studyAuthorization: { canCollectMeasurements: ReturnType<typeof vi.fn> };
      visitaRepository: { buscaVisitaPorId: ReturnType<typeof vi.fn> };
      variavelRepository: { findById: ReturnType<typeof vi.fn> };
      estudoRepository: { findById: ReturnType<typeof vi.fn> };
      medicaoRepository: {
        existeMesmaVariavel: ReturnType<typeof vi.fn>;
        existeMesmaVariavelcomDeleted: ReturnType<typeof vi.fn>;
        criar: ReturnType<typeof vi.fn>;
      };
      criar: MedicaoService['criar'];
    };

    service.studyAuthorization = { canCollectMeasurements: vi.fn().mockResolvedValue(undefined) };
    service.visitaRepository = {
      buscaVisitaPorId: vi.fn().mockResolvedValue({
        id: 10,
        deletedAt: null,
        participacaoEstudo: {
          id: 5,
          estudoId: 7,
          deletedAt: null,
          tcleRevogadoEm: null,
        },
      }),
    };
    service.estudoRepository = {
      findById: vi.fn().mockResolvedValue({ id: 7, status: StatusEstudo.EM_ANDAMENTO }),
    };
    service.medicaoRepository = {
      existeMesmaVariavel: vi.fn().mockResolvedValue(null),
      existeMesmaVariavelcomDeleted: vi.fn().mockResolvedValue(null),
      criar: vi.fn().mockResolvedValue({ id: 99, visitaId: 10, variavelId: 1, valorNum: 300, valorText: null }),
    };
    vi.spyOn(FormulaEvaluationService, 'recalcularVisita').mockResolvedValue([]);

    // Bloqueio rígido -> 400 VALUE_OUT_OF_RANGE
    service.variavelRepository = {
      findById: vi.fn().mockResolvedValue({
        id: 1,
        estudoId: 7,
        nome: 'Massa',
        unidade: 'kg',
        dataType: DataType.numeric,
        valorMin: 20,
        valorMax: 200,
        bloqueioLimite: true,
        deletedAt: null,
      }),
    };

    await expect(
      service.criar(1, 10, { variavelId: 1, valorNum: 300 })
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALUE_OUT_OF_RANGE' });

    // Alerta suave -> salva e sinaliza foraDaFaixa
    service.variavelRepository.findById = vi.fn().mockResolvedValue({
      id: 1,
      estudoId: 7,
      nome: 'Massa',
      unidade: 'kg',
      dataType: DataType.numeric,
      valorMin: 20,
      valorMax: 200,
      bloqueioLimite: false,
      deletedAt: null,
    });

    const created = await service.criar(1, 10, { variavelId: 1, valorNum: 300 });
    expect(created.foraDaFaixa).toBe(true);
    expect(created.alertaFaixa).toContain('20 a 200 kg');
  });

  it('VisitaService.atualizarStatus exige variáveis obrigatórias e permissão de gestão para VERIFICADA', async () => {
    const service = new VisitaService() as unknown as {
      studyAuthorization: {
        canCollectMeasurements: ReturnType<typeof vi.fn>;
        canManageStudy: ReturnType<typeof vi.fn>;
      };
      participacaoRepository: { buscaParticipacaoPorId: ReturnType<typeof vi.fn> };
      visitaRepository: {
        buscaPorId: ReturnType<typeof vi.fn>;
        atualizar: ReturnType<typeof vi.fn>;
      };
      atualizarStatus: VisitaService['atualizarStatus'];
    };

    service.studyAuthorization = {
      canCollectMeasurements: vi.fn().mockResolvedValue(undefined),
      canManageStudy: vi.fn().mockResolvedValue(undefined),
    };
    service.participacaoRepository = {
      buscaParticipacaoPorId: vi.fn().mockResolvedValue({
        id: 5,
        codigo: 'BIO-001',
        estudoId: 7,
        deletedAt: null,
        tcleRevogadoEm: null,
        estudo: { id: 7, status: StatusEstudo.EM_ANDAMENTO },
      }),
    };
    service.visitaRepository = {
      buscaPorId: vi.fn().mockResolvedValue({
        id: 10,
        status: StatusVisita.RASCUNHO,
      }),
      atualizar: vi.fn().mockResolvedValue({ id: 10, status: StatusVisita.VERIFICADA }),
    };

    vi.spyOn(prisma.variavel, 'findMany').mockResolvedValue([
      { id: 100, nome: 'Salto horizontal' },
    ] as never);
    vi.spyOn(prisma.medicao, 'findMany').mockResolvedValue([] as never);

    // Falta variável obrigatória -> 400 REQUIRED_VARIABLES_MISSING
    await expect(
      service.atualizarStatus(1, 5, 10, StatusVisita.CONCLUIDA)
    ).rejects.toMatchObject({ statusCode: 400, code: 'REQUIRED_VARIABLES_MISSING' });

    // Com variável obrigatória preenchida -> VERIFICADA exige canManageStudy e registra auditoria
    vi.spyOn(prisma.medicao, 'findMany').mockResolvedValue([{ variavelId: 100 }] as never);
    const auditSpy = vi.spyOn(auditService, 'registrar').mockResolvedValue({} as never);

    const updated = await service.atualizarStatus(1, 5, 10, StatusVisita.VERIFICADA);
    expect(service.studyAuthorization.canManageStudy).toHaveBeenCalledWith(1, 7);
    expect(updated.status).toBe(StatusVisita.VERIFICADA);
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'CLINICAL_VISIT_STATUS_CHANGED' })
    );
  });

  it('ImportacaoService.gerarModeloPlanilha gera .xlsx com cabeçalhos, validações e aba Instrucoes', async () => {
    const service = new ImportacaoService();
    const auth = (service as unknown as {
      studyAuthorization: {
        estudoExiste: ReturnType<typeof vi.fn>;
        canManageStudy: ReturnType<typeof vi.fn>;
      };
    }).studyAuthorization;

    auth.estudoExiste = vi.fn().mockResolvedValue({ id: 7, sigla: 'BIO', nome: 'Biomecânica' });
    auth.canManageStudy = vi.fn().mockResolvedValue({ usuario: { id: 1 } });

    vi.spyOn(prisma.variavel, 'findMany').mockResolvedValue([
      {
        id: 1,
        nome: 'Salto',
        unidade: 'cm',
        dataType: DataType.numeric,
        allowMultiple: false,
        options: null,
        obrigatoria: true,
        valorMin: 50,
        valorMax: 250,
        bloqueioLimite: true,
      },
      {
        id: 2,
        nome: 'Dor',
        unidade: null,
        dataType: DataType.choice,
        allowMultiple: false,
        options: JSON.stringify(['Leve', 'Moderada', 'Intensa']),
        obrigatoria: false,
        valorMin: null,
        valorMax: null,
        bloqueioLimite: false,
      },
      {
        id: 3,
        nome: 'IMC',
        unidade: 'kg/m2',
        dataType: DataType.calculated,
        allowMultiple: false,
        options: null,
        obrigatoria: false,
        valorMin: null,
        valorMax: null,
        bloqueioLimite: false,
      },
    ] as never);

    vi.spyOn(prisma.tipoVisita, 'findMany').mockResolvedValue([
      { id: 1, nome: 'Pré', diaAlvo: 0, toleranciaDias: 0, descricao: 'Baseline' },
      { id: 2, nome: 'Pós', diaAlvo: 30, toleranciaDias: 5, descricao: '30 dias' },
    ] as never);

    const { buffer, filename } = await service.gerarModeloPlanilha(1, 7, 'long');
    expect(filename).toBe('modelo-importacao-bio-long.xlsx');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);

    const dadosSheet = wb.getWorksheet('Dados');
    const guideSheet = wb.getWorksheet('Instrucoes');
    const listsSheet = wb.getWorksheet('_Listas');

    expect(dadosSheet).toBeDefined();
    expect(guideSheet).toBeDefined();
    expect(listsSheet?.state).toBe('veryHidden');

    const headers = (dadosSheet!.getRow(1).values as unknown[]).slice(1);
    // Não inclui variável calculada (IMC)
    expect(headers).toEqual([
      'Codigo',
      'Nome',
      'Sexo',
      'Data_Nascimento',
      'Telefone',
      'Visita',
      'Data_Visita',
      'Salto',
      'Dor',
    ]);
    // Verifica validação numérica na coluna Salto (H2) e lista na coluna Dor (I2)
    expect(dadosSheet!.getCell('H2').dataValidation?.type).toBe('decimal');
    expect(dadosSheet!.getCell('H2').dataValidation?.errorStyle).toBe('stop');
    expect(dadosSheet!.getCell('I2').dataValidation?.type).toBe('list');
  });

  it('ImportacaoService.validar diferencia bloqueio rígido (erro) de alerta suave (aviso)', async () => {
    const csv = ['Codigo;Nome;Visita;Salto;Peso', 'P1;Ana;Pré;350;15', 'P2;Bruno;Pré;120;250'].join(
      '\n'
    );
    const file: UploadedFile = {
      fieldname: 'arquivo',
      originalname: 'limites.csv',
      encoding: '7bit',
      mimetype: 'text/csv',
      size: Buffer.byteLength(csv),
      buffer: Buffer.from(csv, 'utf8'),
    };

    const variaveis = [
      {
        id: 1,
        estudoId: 7,
        nome: 'Salto',
        unidade: 'cm',
        dataType: DataType.numeric,
        allowMultiple: false,
        options: null,
        obrigatoria: true,
        valorMin: 50,
        valorMax: 250,
        bloqueioLimite: true,
        ordem: 0,
        deletedAt: null,
      },
      {
        id: 2,
        estudoId: 7,
        nome: 'Peso',
        unidade: 'kg',
        dataType: DataType.numeric,
        allowMultiple: false,
        options: null,
        obrigatoria: false,
        valorMin: 30,
        valorMax: 200,
        bloqueioLimite: false,
        ordem: 1,
        deletedAt: null,
      },
    ];
    const tipos = [{ id: 1, estudoId: 7, nome: 'Pré', ordem: 0, deletedAt: null }];

    vi.spyOn(prisma.variavel, 'findMany').mockResolvedValue(variaveis as never);
    vi.spyOn(prisma.tipoVisita, 'findMany').mockResolvedValue(tipos as never);
    vi.spyOn(prisma.participacaoEstudo, 'findMany').mockResolvedValue([] as never);

    const service = new ImportacaoService();
    const auth = (service as unknown as {
      studyAuthorization: {
        estudoExiste: ReturnType<typeof vi.fn>;
        canManageStudy: ReturnType<typeof vi.fn>;
      };
    }).studyAuthorization;
    auth.estudoExiste = vi.fn().mockResolvedValue({
      id: 7,
      sigla: 'BIO',
      status: StatusEstudo.EM_ANDAMENTO,
    });
    auth.canManageStudy = vi.fn().mockResolvedValue({ usuario: { id: 1, nome: 'Pesq' } });

    const analise = await service.analisarArquivo(1, 7, file);
    const validacao = await service.validar(1, 7, {
      sessionId: analise.sessionId,
      layout: 'long',
      politicaConflito: 'pular',
      pularLinhasInvalidas: true,
      permitirCriarEstrutura: false,
      novasVariaveis: [],
      novosTiposVisita: [],
      mapeamento: [
        { coluna: 'Codigo', destino: 'participante_codigo' },
        { coluna: 'Nome', destino: 'participante_nome' },
        { coluna: 'Visita', destino: 'visita_tipo' },
        { coluna: 'Salto', destino: 'variavel', variavelId: 1 },
        { coluna: 'Peso', destino: 'variavel', variavelId: 2 },
      ],
    });

    // Linha 2 (Salto=350 > 250 com bloqueioLimite=true) -> erro bloqueante
    expect(validacao.resumo.linhasComErro).toBe(1);
    expect(validacao.erros[0]?.coluna).toBe('Salto');
    // Linha 3 (Peso=250 > 200 com bloqueioLimite=false) -> linha válida + aviso
    expect(validacao.resumo.linhasValidas).toBe(1);
    expect(validacao.totalAvisos).toBeGreaterThanOrEqual(1);
    expect(validacao.avisos.some((a) => a.coluna === 'Peso')).toBe(true);
  });

  it('StudyFollowupService calcula matriz de completude, alertas de atraso e pseudonimiza para viewer', async () => {
    const auth = (studyFollowupService as unknown as {
      studyAuthorization: {
        estudoExiste: ReturnType<typeof vi.fn>;
        canView: ReturnType<typeof vi.fn>;
      };
    }).studyAuthorization;

    auth.estudoExiste = vi.fn().mockResolvedValue({
      id: 7,
      nome: 'Estudo Longitudinal',
      sigla: 'LONG',
      status: StatusEstudo.EM_ANDAMENTO,
    });
    auth.canView = vi.fn().mockResolvedValue({
      usuario: { id: 5, isAdmin: false },
      papel: Papel.viewer,
    });

    vi.spyOn(prisma.tipoVisita, 'findMany').mockResolvedValue([
      { id: 1, nome: 'Pré', ordem: 0, diaAlvo: 0, toleranciaDias: 0 },
      { id: 2, nome: 'Pós-30d', ordem: 1, diaAlvo: 30, toleranciaDias: 5 },
    ] as never);

    vi.spyOn(prisma.variavel, 'findMany').mockResolvedValue([
      {
        id: 10,
        nome: 'Salto',
        unidade: 'cm',
        dataType: DataType.numeric,
        obrigatoria: true,
        valorMin: 50,
        valorMax: 250,
        bloqueioLimite: false,
      },
      {
        id: 11,
        nome: 'Dor',
        unidade: null,
        dataType: DataType.integer,
        obrigatoria: false,
        valorMin: 0,
        valorMax: 10,
        bloqueioLimite: false,
      },
    ] as never);

    vi.spyOn(prisma.participacaoEstudo, 'findMany').mockResolvedValue([
      {
        id: 101,
        participanteId: 501,
        codigo: 'LONG-001',
        tcleRevogadoEm: null,
        anonimizadoEm: null,
        participante: {
          id: 501,
          nome: 'Nome Confidencial',
          telefone: '45999998888',
        },
        visitas: [
          {
            id: 1001,
            tipoVisitaId: 1,
            data: new Date('2026-10-01T00:00:00Z'),
            status: StatusVisita.VERIFICADA,
            medicoes: [
              { id: 1, variavelId: 10, valorNum: 300 }, // fora da faixa (> 250)
              { id: 2, variavelId: 11, valorNum: 3 },
            ],
          },
        ],
      },
    ] as never);

    const hoje = new Date('2026-11-15T00:00:00Z'); // D+45 após 01/10 -> Pós-30d (±5d, fim 05/11) está ATRASADA!
    const res = await studyFollowupService.obterAcompanhamento(5, 7, hoje);

    // Pseudonimização LGPD para viewer
    expect(res.matriz[0]?.nome).toBeNull();
    expect(res.alertasRetorno[0]?.nome).toBeNull();

    // Resumo e alertas
    expect(res.resumo.visitasVerificadas).toBe(1);
    expect(res.resumo.medicoesForaDaFaixa).toBe(1);
    expect(res.resumo.retornosAtrasados).toBe(1);
    expect(res.resumo.taxaCompletudePercent).toBe(50); // 2 de 4 medições (2 vars x 2 visitas)
    expect(res.alertasRetorno).toHaveLength(1);
    expect(res.alertasRetorno[0]).toMatchObject({
      codigo: 'LONG-001',
      tipoVisitaNome: 'Pós-30d',
      statusJanela: 'ATRASADA',
    });

    // Checa cálculo puro da janela
    const ancora = resolverDataAncoraParticipante(
      [
        { id: 1, ordem: 0, diaAlvo: 0 },
        { id: 2, ordem: 1, diaAlvo: 30 },
      ],
      new Map([[1, { data: new Date('2026-10-01T00:00:00Z') }]])
    );
    const win = calcularJanelaVisita({
      tipoVisita: { diaAlvo: 30, toleranciaDias: 5 },
      ancora,
      dataRealizada: null,
      hoje: new Date('2026-10-28T00:00:00Z'), // dentro da janela [26/10, 05/11]
    });
    expect(win.statusJanela).toBe('NA_JANELA');
  });
});
