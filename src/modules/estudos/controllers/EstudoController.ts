import { Estudo } from '@prisma/client';
import type { Request, Response } from 'express';
import { HttpStatus } from '../../../utils/http-status';
import { sendSuccess } from '../../../utils/response';
import EstudoService from '../services/EstudoService';
import studyAnonymizationService from '../services/StudyAnonymizationService';
import studyFollowupService from '../services/StudyFollowupService';
import {
  anonimizarEstudoSchema,
  atualizarEstudoSchema,
  criarEstudoSchema,
} from '../schemas/estudo.schema';

class EstudoController {
  private estudoService = new EstudoService();

  criar = async (req: Request, res: Response): Promise<Response> => {
    const dadosValidados = criarEstudoSchema.parse(req.body)

    const estudo = await this.estudoService.create(dadosValidados, req.usuarioLogado.id);

    return sendSuccess(
      res,
      {
        data: estudo,
        message: 'Estudo criado com sucesso!'
      },
      HttpStatus.CREATED
    );
  };

  listar = async (req: Request, res: Response): Promise<Response> => {
    const estudos = await this.estudoService.listaEstudos(req.usuarioLogado.id);
    return sendSuccess(
      res,
      {
        data: estudos,
        message: 'Estudos listados com sucesso!'
      },
      HttpStatus.OK
    );
  }

  buscarPorId = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId)

    const estudo = await this.estudoService.getById(req.usuarioLogado.id, estudoId);
    return sendSuccess(
      res,
      {
        data: estudo,
        message: 'Estudo listado com sucesso!'
      },
      HttpStatus.OK
    );
  }

  atualizar = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId)
    const dadosValidados = atualizarEstudoSchema.parse(req.body)

    const estudo = await this.estudoService.atualizarEstudo(req.usuarioLogado.id, estudoId, dadosValidados);
    return sendSuccess(
      res,
      {
        data: estudo,
        message: 'Estudo atualizado com sucesso!'
      },
      HttpStatus.OK
    );
  }

  deletar = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId)
    await this.estudoService.deletarEstudo(req.usuarioLogado.id, estudoId);

    return sendSuccess(
      res,
      {
        data: null,
        message: 'Estudo deletado com sucesso!'
      },
      HttpStatus.OK
    );
  }

  listarExcluidos = async (req: Request, res: Response): Promise<Response> => {
    const estudos = await this.estudoService.buscarExcluidos(req.usuarioLogado.id);
    return sendSuccess(
      res,
      {
        data: estudos,
        message: 'Estudos deletados listados com sucesso!'
      },
      HttpStatus.OK
    );
  }
  
  restaurar = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId)

    const estudo = await this.estudoService.restaurarEstudo(req.usuarioLogado.id, estudoId);
    return sendSuccess(
      res,
      {
        data: estudo,
        message: 'Estudo restaurado com sucesso!'
      },
      HttpStatus.OK
    );
  }

  anonimizar = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId);
    const { confirmarSigla } = anonimizarEstudoSchema.parse(req.body);

    const resultado = await studyAnonymizationService.anonimizarEstudo(
      req.usuarioLogado.id,
      estudoId,
      confirmarSigla
    );

    return sendSuccess(
      res,
      {
        data: resultado,
        message: 'Estudo anonimizado irreversivelmente com sucesso!',
      },
      HttpStatus.OK
    );
  };

  acompanhamento = async (req: Request, res: Response): Promise<Response> => {
    const estudoId = Number(req.params.estudoId);
    const data = await studyFollowupService.obterAcompanhamento(req.usuarioLogado.id, estudoId);

    return sendSuccess(
      res,
      {
        data,
        message: 'Painel de acompanhamento e completude consultado com sucesso!',
      },
      HttpStatus.OK
    );
  };
  
}
export default new EstudoController();