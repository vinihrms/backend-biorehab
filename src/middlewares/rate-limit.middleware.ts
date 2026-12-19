import rateLimit from 'express-rate-limit';
import { HttpStatus } from '../utils/http-status';

function createRateLimitHandler(message: string) {
  return {
    success: false,
    error: {
      code: 'RATE_LIMIT_EXCEEDED',
      message,
    },
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  statusCode: HttpStatus.TOO_MANY_REQUESTS,
  message: createRateLimitHandler('Muitas tentativas de autenticação. Tente novamente em alguns minutos.'),
});

export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: () => parsePositiveInt(process.env.LOGIN_RATE_LIMIT_MAX, 20),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  statusCode: HttpStatus.TOO_MANY_REQUESTS,
  message: createRateLimitHandler('Muitas tentativas de login a partir deste endereço. Aguarde alguns minutos.'),
});

export const emailAuthRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  statusCode: HttpStatus.TOO_MANY_REQUESTS,
  message: createRateLimitHandler('Muitas solicitações de e-mail. Aguarde alguns minutos antes de tentar novamente.'),
});

export const publicRecruitmentReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  statusCode: HttpStatus.TOO_MANY_REQUESTS,
  message: createRateLimitHandler('Limite de requisições excedido. Aguarde alguns minutos.'),
});

export const publicRecruitmentSubmitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  statusCode: HttpStatus.TOO_MANY_REQUESTS,
  message: createRateLimitHandler('Muitas inscrições enviadas a partir deste endereço. Aguarde alguns minutos.'),
});

export const heavyOperationRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  statusCode: HttpStatus.TOO_MANY_REQUESTS,
  message: createRateLimitHandler('Limite de operações de importação/exportação excedido. Aguarde alguns minutos.'),
});
