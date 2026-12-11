import type { Request, Response } from 'express';
import { HttpStatus } from '../../../utils/http-status';
import { sendSuccess } from '../../../utils/response';
import {
  esqueciSenhaSchema,
  redefinirSenhaSchema,
  reenviarVerificacaoSchema,
  validarResetTokenQuerySchema,
  verificarEmailSchema,
} from '../schemas/email-auth.schema';
import { loginSchema } from '../schemas/login.schema';
import { cadastrarUsuarioSchema } from '../schemas/register.schema';
import AuthService from '../services/AuthService';

class AuthController {
  private authService = new AuthService();

  cadastrar = async (req: Request, res: Response): Promise<Response> => {
    const dadosValidados = cadastrarUsuarioSchema.parse(req.body);
    const usuario = await this.authService.cadastrar(dadosValidados);
    return sendSuccess(res, { data: usuario }, HttpStatus.CREATED);
  };

  verificarEmail = async (req: Request, res: Response): Promise<Response> => {
    const dadosValidados = verificarEmailSchema.parse(req.body);
    const resultado = await this.authService.verificarEmail(dadosValidados);
    return sendSuccess(res, { data: resultado }, HttpStatus.OK);
  };

  reenviarVerificacao = async (req: Request, res: Response): Promise<Response> => {
    const dadosValidados = reenviarVerificacaoSchema.parse(req.body);
    const resultado = await this.authService.reenviarVerificacao(dadosValidados);
    return sendSuccess(res, { data: resultado }, HttpStatus.OK);
  };

  esqueciSenha = async (req: Request, res: Response): Promise<Response> => {
    const dadosValidados = esqueciSenhaSchema.parse(req.body);
    const resultado = await this.authService.solicitarRedefinicaoSenha(dadosValidados);
    return sendSuccess(res, { data: resultado }, HttpStatus.OK);
  };

  validarTokenRedefinicao = async (req: Request, res: Response): Promise<Response> => {
    const { token } = validarResetTokenQuerySchema.parse(req.query);
    const resultado = await this.authService.validarTokenRedefinicao(token);
    return sendSuccess(res, { data: resultado }, HttpStatus.OK);
  };

  redefinirSenha = async (req: Request, res: Response): Promise<Response> => {
    const dadosValidados = redefinirSenhaSchema.parse(req.body);
    const resultado = await this.authService.redefinirSenha(dadosValidados);
    return sendSuccess(res, { data: resultado }, HttpStatus.OK);
  };

  login = async (req: Request, res: Response): Promise<Response> => {
    const dadosValidados = loginSchema.parse(req.body);
    const resultado = await this.authService.login(dadosValidados);
    return sendSuccess(res, { data: resultado }, HttpStatus.OK);
  };
}

export default new AuthController();
