import { z } from 'zod';
import { strongPasswordSchema } from '../../../security/passwordPolicy';

export const esqueciSenhaSchema = z.object({
  email: z.string().trim().email('Email inválido.').max(254),
});

export const validarResetTokenQuerySchema = z.object({
  token: z.string().trim().min(16, 'Token inválido.').max(128),
});

export const redefinirSenhaSchema = z.object({
  token: z.string().trim().min(16, 'Token inválido.').max(128),
  password: strongPasswordSchema,
});

export const verificarEmailSchema = z.object({
  email: z.string().trim().email('Email inválido.').max(254),
  codigo: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Informe o código numérico de 6 dígitos.'),
});

export const reenviarVerificacaoSchema = z.object({
  email: z.string().trim().email('Email inválido.').max(254),
});

export type EsqueciSenhaInput = z.infer<typeof esqueciSenhaSchema>;
export type RedefinirSenhaInput = z.infer<typeof redefinirSenhaSchema>;
export type VerificarEmailInput = z.infer<typeof verificarEmailSchema>;
export type ReenviarVerificacaoInput = z.infer<typeof reenviarVerificacaoSchema>;
