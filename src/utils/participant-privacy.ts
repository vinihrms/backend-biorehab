import { Papel, Sexo } from '@prisma/client';

export type ParticipantPrivacyInput = {
  id: number;
  nome: string | null;
  telefone?: string | null;
  sexo?: Sexo;
  nascimento?: Date;
  createdAt?: Date;
  updatedAt?: Date;
  deletedAt?: Date | null;
};

export function sanitizeParticipantByRole<T extends ParticipantPrivacyInput>(
  participante: T,
  papel: Papel | null | undefined,
  isAdmin: boolean
): Omit<T, 'nome' | 'telefone'> & { nome: string | null; telefone: string | null } {
  if (isAdmin || papel === Papel.owner || papel === Papel.study_admin) {
    return {
      ...participante,
      nome: participante.nome,
      telefone: participante.telefone ?? null,
    };
  }

  if (papel === Papel.collector || papel === Papel.interventionist) {
    return {
      ...participante,
      nome: participante.nome,
      telefone: null,
    };
  }

  return {
    ...participante,
    nome: null,
    telefone: null,
  };
}
