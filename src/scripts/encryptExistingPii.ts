import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { encryptPii, isEncryptedPii } from '../security/piiCrypto';

const BATCH_SIZE = 100;

export async function encryptExistingPii(client?: PrismaClient) {
  const rawPrisma = client ?? new PrismaClient();
  const shouldDisconnect = !client;

  let participantesAtualizados = 0;
  let candidatosAtualizados = 0;

  try {
    let lastParticipanteId = 0;
    while (true) {
      const lote = await rawPrisma.participante.findMany({
        where: { id: { gt: lastParticipanteId } },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
        select: { id: true, nome: true, telefone: true },
      });

      if (lote.length === 0) break;
      lastParticipanteId = lote[lote.length - 1]!.id;

      for (const row of lote) {
        const data: { nome?: string; telefone?: string | null } = {};
        if (!isEncryptedPii(row.nome)) {
          data.nome = encryptPii(row.nome);
        }
        if (row.telefone !== null && !isEncryptedPii(row.telefone)) {
          data.telefone = encryptPii(row.telefone);
        }

        if (Object.keys(data).length > 0) {
          await rawPrisma.participante.update({
            where: { id: row.id },
            data,
          });
          participantesAtualizados += 1;
        }
      }
    }

    let lastCandidatoId = 0;
    while (true) {
      const lote = await rawPrisma.candidatoEstudo.findMany({
        where: { id: { gt: lastCandidatoId } },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
        select: { id: true, nome: true, telefone: true, email: true, notasContato: true },
      });

      if (lote.length === 0) break;
      lastCandidatoId = lote[lote.length - 1]!.id;

      for (const row of lote) {
        const data: {
          nome?: string;
          telefone?: string | null;
          email?: string | null;
          notasContato?: string | null;
        } = {};

        if (!isEncryptedPii(row.nome)) {
          data.nome = encryptPii(row.nome);
        }
        if (row.telefone !== null && !isEncryptedPii(row.telefone)) {
          data.telefone = encryptPii(row.telefone);
        }
        if (row.email !== null && !isEncryptedPii(row.email)) {
          data.email = encryptPii(row.email);
        }
        if (row.notasContato !== null && !isEncryptedPii(row.notasContato)) {
          data.notasContato = encryptPii(row.notasContato);
        }

        if (Object.keys(data).length > 0) {
          await rawPrisma.candidatoEstudo.update({
            where: { id: row.id },
            data,
          });
          candidatosAtualizados += 1;
        }
      }
    }

    return { participantesAtualizados, candidatosAtualizados };
  } finally {
    if (shouldDisconnect) {
      await rawPrisma.$disconnect();
    }
  }
}

if (require.main === module) {
  encryptExistingPii()
    .then((res) => {
      console.log(
        `[pii:encrypt-existing] Concluído: ${res.participantesAtualizados} participantes e ${res.candidatosAtualizados} candidatos criptografados.`
      );
    })
    .catch((err) => {
      console.error('[pii:encrypt-existing] Erro ao criptografar registros existentes:', err);
      process.exit(1);
    });
}
