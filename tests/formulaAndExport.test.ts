import { DataType } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import ExportBuilder from '../src/modules/export/Builders/ExportBuilder';
import CsvExporter from '../src/modules/export/services/CsvExportes';
import XlsxExporter from '../src/modules/export/services/XlsxExporter';
import FormulaEvaluationService from '../src/modules/medicoes/services/FormulaEvaluationService';

describe('Fórmulas Científicas & Exportação Segura', () => {
  it('calcula idade_anos corretamente a partir de nascimento e data de referência', () => {
    const nasc = new Date('1996-06-10T00:00:00.000Z');
    const visita = new Date('2026-06-10T00:00:00.000Z');
    const idade = FormulaEvaluationService.calcularIdadeAnos(nasc, visita);
    expect(idade).toBeCloseTo(29.9986, 2);
  });

  it('bloqueia acesso a membros, arrays e funções arbitrárias no avaliador de fórmulas', async () => {
    await expect(
      FormulaEvaluationService.validarFormula(1, 'process.exit(1)')
    ).rejects.toThrow();

    await expect(
      FormulaEvaluationService.validarFormula(1, 'map([1, 2], x => x)')
    ).rejects.toThrow();
  });

  it('neutraliza Formula Injection em CSV preservando números negativos e datas', () => {
    const csvExporter = new CsvExporter();
    const csv = csvExporter.exportar(
      ['codigo', 'relato', 'delta', 'data'],
      [
        {
          codigo: 'DCJ-001',
          relato: '=CMD|"/C calc"!A0',
          delta: -4.5,
          data: new Date('2026-12-10T00:00:00.000Z'),
        },
        {
          codigo: 'DCJ-002',
          relato: '+SUM(1,2)',
          delta: 10,
          data: null,
        },
      ],
      ';'
    );

    expect(csv).toContain("'=CMD|");
    expect(csv).toContain("'+SUM(1,2)");
    expect(csv).toContain(';-4.5;2026-12-10'); // Número negativo não recebe apóstrofo!
  });

  it('exporta XLSX preservando cegamento para usuário cegado', async () => {
    const builder = new ExportBuilder();
    const xlsxExporter = new XlsxExporter();

    const estudoMock = {
      id: 1,
      estudoCego: true,
      cegamentoQuebradoEm: null,
      grupos: [{ id: 10, nome: 'Grupo Experimental', descricaoMetodo: 'Protocolo A' }],
      tipoVisitas: [{ id: 100, nome: 'Baseline', ordem: 1 }],
      variaveis: [
        {
          id: 200,
          nome: 'EVA',
          unidade: 'pts',
          dataType: DataType.numeric,
          allowMultiple: false,
          options: null,
          ordem: 1,
          formula: null,
        },
      ],
      participacoes: [
        {
          codigo: 'DCJ-001',
          participante: {
            sexo: 'FEMININO',
            nascimento: new Date('1995-01-01T00:00:00.000Z'),
          },
          alocacao: {
            quebradoEm: null,
            grupoEstudo: { nome: 'Grupo Experimental' },
          },
          visitas: [
            {
              data: new Date('2026-12-01T00:00:00.000Z'),
              tipoVisitaId: 100,
              tipoVisita: { id: 100, nome: 'Baseline' },
              medicoes: [
                {
                  variavelId: 200,
                  variavel: { id: 200, dataType: DataType.numeric, allowMultiple: false },
                  valorNum: 6,
                  valorText: null,
                },
              ],
            },
          ],
        },
      ],
    };

    const datasetCego = builder.montar(
      estudoMock,
      {
        formato: 'xlsx',
        layout: 'long',
        separadorCsv: ';',
        formatoMultiEscolha: 'concatenado',
        incluirParticipantes: true,
        incluirDataNascimento: false,
        incluirGrupo: true,
        incluirVisitas: [],
        incluirVariaveis: [],
      },
      { canViewAll: false, canViewOnlyUnblinded: false }
    );

    expect(datasetCego.colunas).toContain('idade_anos');
    expect(datasetCego.colunas).not.toContain('nascimento');
    expect(datasetCego.linhas[0]!.idade_anos).toBeGreaterThan(30);
    expect(datasetCego.colunas).not.toContain('grupo');
    expect(datasetCego.linhas[0]!.grupo).toBeUndefined();
    expect(datasetCego.gruposVisiveis).toHaveLength(0);

    const datasetComNascimento = builder.montar(
      estudoMock,
      {
        formato: 'xlsx',
        layout: 'wide',
        separadorCsv: ';',
        formatoMultiEscolha: 'concatenado',
        incluirParticipantes: true,
        incluirDataNascimento: true,
        incluirGrupo: true,
        incluirVisitas: [],
        incluirVariaveis: [],
      },
      { canViewAll: true, canViewOnlyUnblinded: false }
    );
    expect(datasetComNascimento.colunas).toContain('nascimento');
    expect(datasetComNascimento.colunas).toContain('idade_anos');
    expect(datasetComNascimento.linhas[0]!.nascimento).toBeInstanceOf(Date);
    expect(datasetComNascimento.linhas[0]!.idade_anos).toBeGreaterThan(30);

    const buffer = await xlsxExporter.exportar(datasetCego);
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.byteLength).toBeGreaterThan(100);
  });
});
