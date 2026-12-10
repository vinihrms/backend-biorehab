import { z } from 'zod';

export const criarMedicaoSchema = z.object({
  variavelId: z.number().int().positive(),
  valorNum: z.number().optional(),
  valorText: z.string().max(5000).optional(),
  valorOpcoes: z.array(z.string().min(1).max(200)).max(100).optional(),
});

export const atualizarMedicaoSchema = z.object({
  valorNum: z.number().optional(),
  valorText: z.string().max(5000).optional(),
  valorOpcoes: z.array(z.string().min(1).max(200)).max(100).optional(),
});

export type CriarMedicaoInput = z.infer<typeof criarMedicaoSchema>;
export type AtualizarMedicaoInput = z.infer<typeof atualizarMedicaoSchema>;
