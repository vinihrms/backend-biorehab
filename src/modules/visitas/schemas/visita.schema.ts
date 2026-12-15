import { StatusVisita } from '@prisma/client';
import { z } from 'zod';

export const criarVisitaSchema = z.object({
  tipoVisitaId: z.number().int().positive(),
  data: z.coerce.date(),
  notes: z.string().max(1000).optional(),
  status: z.nativeEnum(StatusVisita).optional(),
});

export const atualizarVisitaSchema = z.object({
  data: z.coerce.date().optional(),
  notes: z.string().max(1000).optional(),
  status: z.nativeEnum(StatusVisita).optional(),
});

export const atualizarStatusVisitaSchema = z.object({
  status: z.nativeEnum(StatusVisita),
});

export type CriarVisitaInput = z.infer<typeof criarVisitaSchema>;
export type AtualizarVisitaInput = z.infer<typeof atualizarVisitaSchema>;
export type AtualizarStatusVisitaInput = z.infer<typeof atualizarStatusVisitaSchema>;