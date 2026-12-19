import type { NextFunction, Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import prisma from '../config/prisma';
import { AppError } from '../errors/app-error';
import { extractAuthCookieToken } from '../security/authCookie';
import { tokenRevocationStore } from '../security/tokenRevocation';
import { HttpStatus } from '../utils/http-status';

export type RequestAutenticado = Request;

type JwtPayload = {
  id: number;
  isAdmin: boolean;
  jti?: string;
  iat?: number;
  exp?: number;
};

export default async function autenticacaoMiddleware(
  req: RequestAutenticado,
  _res: Response,
  next: NextFunction
) {
  const loginHeader = req.headers.authorization;
  let token: string | null = null;

  if (loginHeader) {
    const partes = loginHeader.split(' ');

    if (partes.length !== 2) {
      return next(
        new AppError('AUTH_TOKEN_MALFORMED', 'Não foi possível autenticar a solicitação.', HttpStatus.UNAUTHORIZED)
      );
    }

    const esquema = partes[0];
    const headerToken = partes[1];

    if (!esquema || !headerToken || !/^Bearer$/i.test(esquema)) {
      return next(
        new AppError('AUTH_TOKEN_MALFORMED', 'Não foi possível autenticar a solicitação.', HttpStatus.UNAUTHORIZED)
      );
    }

    token = headerToken;
  } else {
    token = extractAuthCookieToken(req);
  }

  if (!token) {
    return next(
      new AppError('AUTH_TOKEN_MISSING', 'Não foi possível autenticar a solicitação.', HttpStatus.UNAUTHORIZED)
    );
  }

  const secret = process.env.JWT_SECRET;

  if (!secret) {
    return next(new AppError('CONFIG_ERROR', 'Erro interno do servidor.', HttpStatus.INTERNAL_SERVER_ERROR));
  }

  try {
    const jwtSecret: string = secret;
    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });

    if (!decoded || typeof decoded === 'string') {
      throw new AppError('INVALID_TOKEN', 'Não foi possível autenticar a solicitação.', HttpStatus.UNAUTHORIZED);
    }

    const payload = decoded as JwtPayload;

    if (typeof payload.id !== 'number' || typeof payload.isAdmin !== 'boolean') {
      throw new AppError('INVALID_TOKEN', 'Invalid or expired token.', HttpStatus.UNAUTHORIZED);
    }

    if (payload.jti && tokenRevocationStore.isRevoked(payload.jti)) {
      return next(
        new AppError('TOKEN_REVOKED', 'Sua sessão foi encerrada. Faça login novamente.', HttpStatus.UNAUTHORIZED)
      );
    }

    const usuario = await prisma.usuario.findUnique({
      where: { id: payload.id },
      select: {
        id: true,
        isAdmin: true,
        isActive: true,
        canCreateStudy: true,
        passwordChangedAt: true,
        deletedAt: true,
      },
    });

    if (!usuario || usuario.deletedAt !== null) {
      return next(new AppError('INVALID_TOKEN', 'Usuário não encontrado ou removido.', HttpStatus.UNAUTHORIZED));
    }

    if (!usuario.isActive) {
      return next(new AppError('USER_INACTIVE', 'Sua conta está inativa. Entre em contato com o administrador.', HttpStatus.FORBIDDEN));
    }

    if (
      usuario.passwordChangedAt &&
      typeof payload.iat === 'number' &&
      payload.iat * 1000 < usuario.passwordChangedAt.getTime() - 1000
    ) {
      return next(new AppError('TOKEN_REVOKED', 'Sua senha foi alterada. Faça login novamente.', HttpStatus.UNAUTHORIZED));
    }

    req.usuarioLogado = {
      id: usuario.id,
      isAdmin: usuario.isAdmin,
      canCreateStudy: usuario.canCreateStudy,
      ...(typeof payload.jti === 'string' ? { tokenJti: payload.jti } : {}),
      ...(typeof payload.exp === 'number' ? { tokenExp: payload.exp } : {}),
    };

    return next();
  } catch (err) {
    return next(new AppError('INVALID_TOKEN', 'Não foi possível autenticar a solicitação.', HttpStatus.UNAUTHORIZED));
  }
}
