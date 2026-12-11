-- AlterTable
ALTER TABLE `usuarios` ADD COLUMN `email_verified_at` DATETIME(3) NULL,
    ADD COLUMN `password_changed_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `auth_tokens` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `usuario_id` INTEGER NOT NULL,
    `tipo` ENUM('EMAIL_VERIFICATION', 'PASSWORD_RESET') NOT NULL,
    `token_hash` VARCHAR(64) NOT NULL,
    `tentativas` INTEGER NOT NULL DEFAULT 0,
    `expires_at` DATETIME(3) NOT NULL,
    `used_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `auth_tokens_usuario_id_tipo_idx`(`usuario_id`, `tipo`),
    INDEX `auth_tokens_token_hash_idx`(`token_hash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `auth_tokens` ADD CONSTRAINT `auth_tokens_usuario_id_fkey` FOREIGN KEY (`usuario_id`) REFERENCES `usuarios`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: preserva funcionamento dos usuários já existentes (ativos e pendentes anteriores)
UPDATE `usuarios` SET `email_verified_at` = COALESCE(`created_at`, CURRENT_TIMESTAMP(3)) WHERE `deleted_at` IS NULL AND `email_verified_at` IS NULL;
