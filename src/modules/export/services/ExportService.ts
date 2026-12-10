import crypto from 'node:crypto';
import { Papel } from '@prisma/client';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import { AppError } from '../../../errors/app-error';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import auditService from '../../auditoria/AuditService';
import ExportBuilder from '../Builders/ExportBuilder';
import ExportRepository from '../repositories/ExportRepository';
import { ExportarEstudoInput } from '../schemas/export.schema';
import CsvExporter from './CsvExportes';
import XlsxExporter from './XlsxExporter';

export type ExportResult = {
  contentType: string;
  filename: string;
  content: string | Buffer;
  sha256: string;
};

class ExportService extends BaseService {
  private studyAuthorization = new StudyAuthorization();
  private exportRepository = new ExportRepository();
  private exportBuilder = new ExportBuilder();
  private csvExporter = new CsvExporter();
  private xlsxExporter = new XlsxExporter();

  async exportar(
    usuarioId: number,
    estudoId: number,
    data: ExportarEstudoInput,
    ip?: string
  ): Promise<ExportResult> {
    const estudoMeta = await this.studyAuthorization.estudoExiste(estudoId);
    const blinding = await this.studyAuthorization.getBlindingVisibility(usuarioId, estudoMeta);

    if (
      data.incluirDataNascimento &&
      !blinding.access.usuario.isAdmin &&
      blinding.access.papel !== Papel.owner
    ) {
      throw new AppError(
        'FORBIDDEN',
        'A inclusão da data de nascimento exata na exportação é restrita ao proprietário ou administradores.',
        HttpStatus.FORBIDDEN
      );
    }

    if (data.incluirDataNascimento && estudoMeta.anonimizadoEm != null) {
      throw new AppError(
        'STUDY_ANONYMIZED',
        'Este estudo foi anonimizado irreversivelmente; não há datas de nascimento civis disponíveis.',
        HttpStatus.CONFLICT
      );
    }

    const estudo = await this.exportRepository.buscarDadosDoEstudo(estudoId);
    const dataset = this.exportBuilder.montar(estudo, data, {
      canViewAll: blinding.canViewAll,
      canViewOnlyUnblinded: blinding.canViewOnlyUnblinded,
    });

    const sufixoLayout = data.layout === 'wide' ? 'curto' : 'longo';
    const usuarioPapel = blinding.access.usuario.isAdmin
      ? 'admin'
      : (blinding.access.papel ?? null);

    if (data.formato === 'xlsx') {
      const buffer = await this.xlsxExporter.exportar(dataset);
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

      await auditService.registrar({
        estudoId,
        usuarioId,
        usuarioPapel,
        acao: 'EXPORT_DATASET',
        entidade: 'Estudo',
        entidadeId: estudoId,
        ip: ip ?? null,
        metadados: {
          formato: data.formato,
          layout: data.layout,
          incluirParticipantes: data.incluirParticipantes,
          incluirDataNascimento: data.incluirDataNascimento,
          incluirGrupo: data.incluirGrupo,
          linhas: dataset.linhas.length,
          sha256,
        },
      });

      return {
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filename: `estudo-${estudoId}-${sufixoLayout}.xlsx`,
        content: buffer,
        sha256,
      };
    }

    const csv = this.csvExporter.exportar(dataset.colunas, dataset.linhas, data.separadorCsv);
    const sha256 = crypto.createHash('sha256').update(csv, 'utf8').digest('hex');

    await auditService.registrar({
      estudoId,
      usuarioId,
      usuarioPapel,
      acao: 'EXPORT_DATASET',
      entidade: 'Estudo',
      entidadeId: estudoId,
      ip: ip ?? null,
      metadados: {
        formato: data.formato,
        layout: data.layout,
        incluirParticipantes: data.incluirParticipantes,
        incluirGrupo: data.incluirGrupo,
        linhas: dataset.linhas.length,
        sha256,
      },
    });

    return {
      contentType: 'text/csv; charset=utf-8',
      filename: `estudo-${estudoId}-${sufixoLayout}.csv`,
      content: csv,
      sha256,
    };
  }
}

export default ExportService;
