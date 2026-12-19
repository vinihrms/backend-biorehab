import { z } from 'zod';
import { strongPasswordSchema } from '../../../security/passwordPolicy';

export const cadastrarUsuarioSchema = z.object({
  email: z.string().email('Email invalido.').max(254),
  password: strongPasswordSchema,
  ra: z.string().length(6, 'RA deve conter exatamente 6 caracteres.'),
  nome: z.string().min(2, 'Nome deve ter pelo menos 2 caracteres.').max(150),
});

export type CadastrarUsuarioInput = z.infer<typeof cadastrarUsuarioSchema>;