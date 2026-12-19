import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const PASSWORD_POLICY_MESSAGE =
  'A senha deve ter entre 8 e 128 caracteres, contendo pelo menos uma letra e um número.';

export const strongPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Senha deve ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`)
  .max(PASSWORD_MAX_LENGTH, `Senha pode ter no máximo ${PASSWORD_MAX_LENGTH} caracteres.`)
  .refine((value) => /[A-Za-z]/.test(value) && /\d/.test(value), {
    message: 'A senha deve conter pelo menos uma letra e um número.',
  });
