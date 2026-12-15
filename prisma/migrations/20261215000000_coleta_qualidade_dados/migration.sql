-- AlterTable
ALTER TABLE `tipo_visitas`
    ADD COLUMN `dia_alvo` INTEGER NULL,
    ADD COLUMN `tolerancia_dias` INTEGER NULL;

-- AlterTable
ALTER TABLE `variaveis`
    ADD COLUMN `obrigatoria` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `valor_min` DECIMAL(10, 4) NULL,
    ADD COLUMN `valor_max` DECIMAL(10, 4) NULL,
    ADD COLUMN `bloqueio_limite` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `visitas`
    ADD COLUMN `status` ENUM('RASCUNHO', 'CONCLUIDA', 'VERIFICADA') NOT NULL DEFAULT 'RASCUNHO',
    ADD COLUMN `verificada_por_id` INTEGER NULL,
    ADD COLUMN `verificada_em` DATETIME(3) NULL;
