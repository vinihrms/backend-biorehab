-- AlterTable
ALTER TABLE `candidatos_estudo` MODIFY `nome` TEXT NOT NULL,
    MODIFY `telefone` TEXT NULL,
    MODIFY `email` TEXT NULL;

-- AlterTable
ALTER TABLE `estudos` ADD COLUMN `caae` VARCHAR(50) NULL;

-- AlterTable
ALTER TABLE `medicoes` ADD COLUMN `created_by_id` INTEGER NULL;

-- AlterTable
ALTER TABLE `participantes` MODIFY `telefone` TEXT NULL,
    MODIFY `nome` TEXT NOT NULL;

-- AlterTable
ALTER TABLE `registros_intervencao` ADD COLUMN `created_by_id` INTEGER NULL;

-- AlterTable
ALTER TABLE `visitas` ADD COLUMN `created_by_id` INTEGER NULL;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `estudo_id` INTEGER NULL,
    `usuario_id` INTEGER NULL,
    `usuario_papel` VARCHAR(30) NULL,
    `acao` VARCHAR(64) NOT NULL,
    `entidade` VARCHAR(50) NOT NULL,
    `entidade_id` INTEGER NULL,
    `metadados` JSON NULL,
    `ip_hash` VARCHAR(64) NULL,
    `previous_hash` VARCHAR(64) NULL,
    `entry_hash` VARCHAR(64) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `audit_logs_estudo_id_id_idx`(`estudo_id`, `id`),
    INDEX `audit_logs_estudo_id_created_at_idx`(`estudo_id`, `created_at`),
    INDEX `audit_logs_acao_created_at_idx`(`acao`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `visitas` ADD CONSTRAINT `visitas_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `usuarios`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `medicoes` ADD CONSTRAINT `medicoes_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `usuarios`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `registros_intervencao` ADD CONSTRAINT `registros_intervencao_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `usuarios`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_estudo_id_fkey` FOREIGN KEY (`estudo_id`) REFERENCES `estudos`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_usuario_id_fkey` FOREIGN KEY (`usuario_id`) REFERENCES `usuarios`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
