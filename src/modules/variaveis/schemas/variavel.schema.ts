import { DataType } from '@prisma/client';
import { z } from 'zod';

const optionalLimitNumber = z.preprocess(
  (val) => (val === '' || val === null || val === undefined ? null : Number(val)),
  z.number().finite().min(-999999.9999).max(999999.9999).nullable().optional()
);

const variavelBaseSchema = z.object({
  nome: z.string().min(2).max(100),
  unidade: z.string().max(20).nullable().optional(),
  dataType: z.nativeEnum(DataType),
  allowMultiple: z.boolean().optional().default(false),
  options: z.union([z.string().max(4000), z.array(z.string().min(1).max(200))]).nullable().optional(),
  ordem: z.number().int().min(0).optional(),
  formula: z.string().max(2000).nullable().optional(),
  casasDecimais: z.number().int().min(0).max(4).optional(),
  obrigatoria: z.boolean().optional().default(false),
  valorMin: optionalLimitNumber,
  valorMax: optionalLimitNumber,
  bloqueioLimite: z.boolean().optional().default(false),
});

export const criarVariavelSchema = variavelBaseSchema.superRefine((data, ctx) => {
  if (
    data.valorMin !== null &&
    data.valorMin !== undefined &&
    data.valorMax !== null &&
    data.valorMax !== undefined &&
    data.valorMin > data.valorMax
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['valorMax'],
      message: 'O valor máximo deve ser maior ou igual ao valor mínimo.',
    });
  }
});

export const atualizarVariavelSchema = variavelBaseSchema.partial().superRefine((data, ctx) => {
  if (
    data.valorMin !== null &&
    data.valorMin !== undefined &&
    data.valorMax !== null &&
    data.valorMax !== undefined &&
    data.valorMin > data.valorMax
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['valorMax'],
      message: 'O valor máximo deve ser maior ou igual ao valor mínimo.',
    });
  }
});

export const reordenarVariaveisSchema = z.object({
  itens: z
    .array(
      z.object({
        id: z.number().int().positive(),
        ordem: z.number().int().min(0),
      })
    )
    .min(1),
});

export type CriarVariavelInput = z.infer<typeof criarVariavelSchema>;
export type AtualizarVariavelInput = z.infer<typeof atualizarVariavelSchema>;
export type ReordenarVariaveisInput = z.infer<typeof reordenarVariaveisSchema>;
