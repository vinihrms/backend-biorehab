-- DropForeignKey
ALTER TABLE `participacoes_estudo` DROP FOREIGN KEY `participacoes_estudo_participante_id_fkey`;

-- DropIndex
DROP INDEX `participacoes_estudo_participante_id_fkey` ON `participacoes_estudo`;

-- AlterTable
ALTER TABLE `estudos` ADD COLUMN `anonimizado_em` DATETIME(3) NULL,
    ADD COLUMN `anonimizado_por_id` INTEGER NULL,
    ADD COLUMN `consort_aprovados` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `consort_expurgados` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `consort_inscritos` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `consort_recusados` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `ultimo_expurgo_em` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `participacoes_estudo` ADD COLUMN `anonimizado_em` DATETIME(3) NULL,
    ADD COLUMN `sexo_congelado` ENUM('MASCULINO', 'FEMININO', 'OUTRO') NULL,
    MODIFY `participante_id` INTEGER NULL;

-- AlterTable
ALTER TABLE `visitas` ADD COLUMN `idade_anos_congelada` DECIMAL(7, 4) NULL;

-- AddForeignKey
ALTER TABLE `participacoes_estudo` ADD CONSTRAINT `participacoes_estudo_participante_id_fkey` FOREIGN KEY (`participante_id`) REFERENCES `participantes`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill CONSORT counters for existing studies
UPDATE `estudos` e
SET
  `consort_inscritos` = (SELECT COUNT(*) FROM `candidatos_estudo` c WHERE c.`estudo_id` = e.`id`),
  `consort_aprovados` = (SELECT COUNT(*) FROM `candidatos_estudo` c WHERE c.`estudo_id` = e.`id` AND c.`status` = 'APROVADO'),
  `consort_recusados` = (SELECT COUNT(*) FROM `candidatos_estudo` c WHERE c.`estudo_id` = e.`id` AND c.`status` = 'RECUSADO');
