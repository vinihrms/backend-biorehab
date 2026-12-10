import { z } from 'zod';

export const criarParticipacaoEstudo = z.object({
  participanteId: z.number().int().positive(),
  tcleVersao: z.string().trim().min(1).max(30).optional(),
  tcleAceitoEm: z.coerce.date().optional(),
});

export const atualizarParticipacaoEstudo = criarParticipacaoEstudo.partial();

export const aceitarTcleSchema = z.object({
  tcleVersao: z.string().trim().min(1).max(30),
  tcleAceitoEm: z.coerce.date().optional(),
});

export const revogarTcleSchema = z.object({
  motivo: z.string().trim().min(5).max(2000),
});

export type CriarParticipacaoInput = z.infer<typeof criarParticipacaoEstudo>;
export type atualizarParticipacaoEstudo = z.infer<typeof atualizarParticipacaoEstudo>;
export type AceitarTcleInput = z.infer<typeof aceitarTcleSchema>;
export type RevogarTcleInput = z.infer<typeof revogarTcleSchema>;
