-- AlterTable
ALTER TABLE `candidatos_estudo` ADD COLUMN `tcle_aceito_em` DATETIME(3) NULL,
    ADD COLUMN `tcle_versao` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `formularios_recrutamento` ADD COLUMN `tcle_texto` TEXT NULL,
    ADD COLUMN `tcle_url` VARCHAR(500) NULL,
    ADD COLUMN `tcle_versao` VARCHAR(30) NOT NULL DEFAULT 'v1.0';

-- AlterTable
ALTER TABLE `participacoes_estudo` ADD COLUMN `tcle_aceito_em` DATETIME(3) NULL,
    ADD COLUMN `tcle_motivo_revogacao` TEXT NULL,
    ADD COLUMN `tcle_revogado_em` DATETIME(3) NULL,
    ADD COLUMN `tcle_revogado_por_id` INTEGER NULL,
    ADD COLUMN `tcle_versao` VARCHAR(30) NULL;
