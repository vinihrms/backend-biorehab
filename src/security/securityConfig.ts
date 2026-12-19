export const DEFAULT_JWT_EXPIRES_IN = '8h';
export const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;

export function getJwtExpiresIn(): string {
  const raw = process.env.JWT_EXPIRES_IN?.trim();
  return raw && raw.length > 0 ? raw : DEFAULT_JWT_EXPIRES_IN;
}

export function validateProductionSecurityConfig(): void {
  if (process.env.NODE_ENV !== 'production' || process.env.VITEST) {
    return;
  }

  const jwtSecret = process.env.JWT_SECRET?.trim() ?? '';
  if (jwtSecret.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
    throw new Error(
      `[security] JWT_SECRET em produção deve ter pelo menos ${MIN_PRODUCTION_JWT_SECRET_LENGTH} caracteres.`
    );
  }

  if (!process.env.PII_ENCRYPTION_KEY?.trim()) {
    throw new Error(
      '[security] PII_ENCRYPTION_KEY é obrigatória em produção para criptografar dados pessoais.'
    );
  }

  if (!process.env.AUDIT_IP_SALT?.trim()) {
    console.warn(
      '[security] AUDIT_IP_SALT não configurado em produção; recomenda-se definir um salt dedicado para anonimização de IP no AuditLog.'
    );
  }
}
