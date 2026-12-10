import type { Request, Response } from 'express';
import { z } from 'zod';
import { HttpStatus } from '../../utils/http-status';
import { sendSuccess } from '../../utils/response';
import auditService from './AuditService';

const listarAuditoriaQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  acao: z.string().trim().max(64).optional(),
});

class AuditController {
  listar = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId);
    const query = listarAuditoriaQuerySchema.parse(req.query);

    const data = await auditService.listarEventos(req.usuarioLogado.id, estudoId, query);
    return sendSuccess(
      res,
      {
        data,
        message: 'Trilha de auditoria listada com sucesso!',
      },
      HttpStatus.OK
    );
  };

  relatorio = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId);

    const data = await auditService.gerarRelatorioIntegridade(req.usuarioLogado.id, estudoId);
    return sendSuccess(
      res,
      {
        data,
        message: 'Dossiê de auditoria e integridade gerado com sucesso!',
      },
      HttpStatus.OK
    );
  };
}

export default new AuditController();
