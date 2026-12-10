import 'dotenv/config';
import prisma from '../config/prisma';
import candidatoRetencaoService from '../modules/recrutamento/services/CandidatoRetencaoService';

async function main() {
  const resultado = await candidatoRetencaoService.executarExpurgo(null);
  console.log(
    `[job:purge-candidates] Expurgo concluído: ${resultado.totalExpurgados} candidato(s) removido(s) em ${resultado.estudosAfetados} estudo(s).`
  );
}

main()
  .catch((err) => {
    console.error('[job:purge-candidates] Erro no expurgo de candidatos:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
