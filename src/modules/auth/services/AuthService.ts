import crypto from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { AuthTokenType } from '@prisma/client';
import prisma from '../../../config/prisma';
import { AppError } from '../../../errors/app-error';
import { loginThrottle } from '../../../security/loginThrottle';
import { getJwtExpiresIn } from '../../../security/securityConfig';
import { tokenRevocationStore } from '../../../security/tokenRevocation';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import auditService from '../../auditoria/AuditService';
import mailService from '../../mail/MailService';
import UsuarioRepository, { UsuarioPublic } from '../../usuarios/repositories/UsuarioRepository';
import AuthTokenRepository, { hashAuthToken, safeEqualHash } from '../repositories/AuthTokenRepository';
import {
  EsqueciSenhaInput,
  RedefinirSenhaInput,
  ReenviarVerificacaoInput,
  VerificarEmailInput,
} from '../schemas/email-auth.schema';
import { LoginInput } from '../schemas/login.schema';
import { CadastrarUsuarioInput } from '../schemas/register.schema';

const DUMMY_BCRYPT_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

const EMAIL_VERIFICATION_TTL_MINUTES = 15;
const EMAIL_VERIFICATION_MAX_ATTEMPTS = 5;
const EMAIL_VERIFICATION_COOLDOWN_MS = 60 * 1000;
const PASSWORD_RESET_TTL_MINUTES = 30;
const PASSWORD_RESET_COOLDOWN_MS = 60 * 1000;
const STALE_UNVERIFIED_REPLACE_MS = 24 * 60 * 60 * 1000;

const GENERIC_RESET_MESSAGE =
  'Se o e-mail estiver cadastrado e ativo, você receberá as instruções para redefinir sua senha.';

type LoginResponse = {
  user: {
    id: number;
    nome: string;
    email: string;
    ra: string;
    isAdmin: boolean;
    canCreateStudy: boolean;
  };
  token: string;
};

type RegisterResponse = UsuarioPublic & {
  requiresEmailVerification: boolean;
};

class AuthService extends BaseService {
  private usuarioRepository = new UsuarioRepository();
  private authTokenRepository = new AuthTokenRepository();

  private generateSixDigitCode(): string {
    return String(crypto.randomInt(100000, 1000000));
  }

  private async issueEmailVerificationCode(usuario: {
    id: number;
    email: string;
    nome: string;
  }): Promise<void> {
    const code = this.generateSixDigitCode();
    const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MINUTES * 60 * 1000);

    await this.authTokenRepository.invalidateActive(usuario.id, AuthTokenType.EMAIL_VERIFICATION);
    await this.authTokenRepository.create({
      usuarioId: usuario.id,
      tipo: AuthTokenType.EMAIL_VERIFICATION,
      tokenHash: hashAuthToken(code),
      expiresAt,
    });

    await mailService.sendEmailVerificationCode({
      to: usuario.email,
      nome: usuario.nome,
      code,
      expiresMinutes: EMAIL_VERIFICATION_TTL_MINUTES,
    });
  }

  async cadastrar(data: CadastrarUsuarioInput): Promise<RegisterResponse> {
    const email = data.email.trim().toLowerCase();
    const ra = data.ra.trim();
    const nome = data.nome.trim();

    const existentes = await this.usuarioRepository.findAllByEmailOrRa(email, ra);
    const now = Date.now();
    let reusavelId: number | null = null;

    for (const existente of existentes) {
      const isUnverifiedPending =
        existente.emailVerifiedAt === null &&
        !existente.isActive &&
        existente.deletedAt === null;

      if (!isUnverifiedPending) {
        throw new AppError(
          'USER_ALREADY_EXISTS',
          'Email ou RA já registrados.',
          HttpStatus.CONFLICT
        );
      }

      const sameOwner =
        existente.email.trim().toLowerCase() === email && existente.ra.trim() === ra;
      if (sameOwner) {
        reusavelId = existente.id;
        continue;
      }

      const ageMs = now - existente.createdAt.getTime();
      if (ageMs >= STALE_UNVERIFIED_REPLACE_MS) {
        await this.usuarioRepository.delete(existente.id);
      } else {
        throw new AppError(
          'USER_ALREADY_EXISTS',
          'Email ou RA já registrados.',
          HttpStatus.CONFLICT
        );
      }
    }

    const salt = await bcrypt.genSalt(10);
    const senhaCriptografada = await bcrypt.hash(data.password, salt);

    const usuario =
      reusavelId !== null
        ? await this.usuarioRepository.update(reusavelId, {
            nome,
            password: senhaCriptografada,
          })
        : await this.usuarioRepository.create({
            email,
            password: senhaCriptografada,
            ra,
            nome,
            emailVerifiedAt: null,
            isActive: false,
          });

    await this.issueEmailVerificationCode({
      id: usuario.id,
      email: usuario.email,
      nome: usuario.nome,
    });

    return {
      ...usuario,
      requiresEmailVerification: true,
    };
  }

  async verificarEmail(data: VerificarEmailInput): Promise<{
    verified: boolean;
    alreadyVerified: boolean;
    awaitingAdminApproval: boolean;
  }> {
    const email = data.email.trim().toLowerCase();
    const codigo = data.codigo.trim();

    const usuario = await this.usuarioRepository.findByEmail(email);
    if (!usuario || usuario.deletedAt !== null) {
      throw new AppError(
        'INVALID_VERIFICATION_CODE',
        'Código de verificação inválido ou expirado.',
        HttpStatus.BAD_REQUEST
      );
    }

    if (usuario.emailVerifiedAt !== null) {
      return {
        verified: true,
        alreadyVerified: true,
        awaitingAdminApproval: !usuario.isActive,
      };
    }

    const activeToken = await this.authTokenRepository.findLatestActive(
      usuario.id,
      AuthTokenType.EMAIL_VERIFICATION
    );

    if (!activeToken || activeToken.expiresAt <= new Date()) {
      throw new AppError(
        'VERIFICATION_CODE_EXPIRED',
        'Código expirado. Solicite um novo código de verificação.',
        HttpStatus.BAD_REQUEST
      );
    }

    if (activeToken.tentativas >= EMAIL_VERIFICATION_MAX_ATTEMPTS) {
      await this.authTokenRepository.invalidateActive(
        usuario.id,
        AuthTokenType.EMAIL_VERIFICATION
      );
      throw new AppError(
        'VERIFICATION_MAX_ATTEMPTS',
        'Limite de tentativas excedido. Solicite um novo código de verificação.',
        HttpStatus.TOO_MANY_REQUESTS
      );
    }

    const inputHash = hashAuthToken(codigo);
    if (!safeEqualHash(inputHash, activeToken.tokenHash)) {
      const nextAttempts = activeToken.tentativas + 1;
      const exceeded = nextAttempts >= EMAIL_VERIFICATION_MAX_ATTEMPTS;
      await this.authTokenRepository.incrementAttempts(activeToken.id, exceeded);

      if (exceeded) {
        throw new AppError(
          'VERIFICATION_MAX_ATTEMPTS',
          'Limite de tentativas excedido. Solicite um novo código de verificação.',
          HttpStatus.TOO_MANY_REQUESTS
        );
      }

      throw new AppError(
        'INVALID_VERIFICATION_CODE',
        'Código de verificação incorreto. Confira o código enviado ao seu e-mail.',
        HttpStatus.BAD_REQUEST
      );
    }

    const now = new Date();
    await prisma.$transaction([
      prisma.usuario.update({
        where: { id: usuario.id },
        data: { emailVerifiedAt: now },
      }),
      prisma.authToken.updateMany({
        where: {
          usuarioId: usuario.id,
          tipo: AuthTokenType.EMAIL_VERIFICATION,
          usedAt: null,
        },
        data: { usedAt: now },
      }),
    ]);

    if (!usuario.isActive) {
      const adminEmails = await this.usuarioRepository.findActiveAdminEmails();
      await mailService.notifyAdminsPendingUser({
        adminEmails,
        usuarioNome: usuario.nome,
        usuarioEmail: usuario.email,
        usuarioRa: usuario.ra,
      });
    }

    return {
      verified: true,
      alreadyVerified: false,
      awaitingAdminApproval: !usuario.isActive,
    };
  }

  async reenviarVerificacao(data: ReenviarVerificacaoInput): Promise<{
    sent: boolean;
    cooldownSeconds: number;
  }> {
    const email = data.email.trim().toLowerCase();
    const usuario = await this.usuarioRepository.findByEmail(email);

    if (!usuario || usuario.deletedAt !== null || usuario.emailVerifiedAt !== null) {
      return {
        sent: true,
        cooldownSeconds: Math.floor(EMAIL_VERIFICATION_COOLDOWN_MS / 1000),
      };
    }

    const latest = await this.authTokenRepository.findLatestAny(
      usuario.id,
      AuthTokenType.EMAIL_VERIFICATION
    );
    if (latest) {
      const elapsed = Date.now() - latest.createdAt.getTime();
      if (elapsed < EMAIL_VERIFICATION_COOLDOWN_MS) {
        const remaining = Math.ceil((EMAIL_VERIFICATION_COOLDOWN_MS - elapsed) / 1000);
        throw new AppError(
          'RESEND_COOLDOWN',
          `Aguarde ${remaining}s antes de solicitar um novo código.`,
          HttpStatus.TOO_MANY_REQUESTS
        );
      }
    }

    await this.issueEmailVerificationCode({
      id: usuario.id,
      email: usuario.email,
      nome: usuario.nome,
    });

    return {
      sent: true,
      cooldownSeconds: Math.floor(EMAIL_VERIFICATION_COOLDOWN_MS / 1000),
    };
  }

  async solicitarRedefinicaoSenha(data: EsqueciSenhaInput): Promise<{ message: string }> {
    const email = data.email.trim().toLowerCase();
    const usuario = await this.usuarioRepository.findByEmail(email);

    if (
      !usuario ||
      usuario.deletedAt !== null ||
      !usuario.isActive ||
      usuario.emailVerifiedAt === null
    ) {
      return { message: GENERIC_RESET_MESSAGE };
    }

    const latest = await this.authTokenRepository.findLatestAny(
      usuario.id,
      AuthTokenType.PASSWORD_RESET
    );
    if (latest && Date.now() - latest.createdAt.getTime() < PASSWORD_RESET_COOLDOWN_MS) {
      return { message: GENERIC_RESET_MESSAGE };
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

    await this.authTokenRepository.invalidateActive(usuario.id, AuthTokenType.PASSWORD_RESET);
    await this.authTokenRepository.create({
      usuarioId: usuario.id,
      tipo: AuthTokenType.PASSWORD_RESET,
      tokenHash: hashAuthToken(rawToken),
      expiresAt,
    });

    await mailService.sendPasswordReset({
      to: usuario.email,
      nome: usuario.nome,
      rawToken,
      expiresMinutes: PASSWORD_RESET_TTL_MINUTES,
    });

    return { message: GENERIC_RESET_MESSAGE };
  }

  async validarTokenRedefinicao(token: string): Promise<{ valid: boolean }> {
    const record = await this.authTokenRepository.findValidByHash(
      hashAuthToken(token.trim()),
      AuthTokenType.PASSWORD_RESET
    );

    const valid = Boolean(
      record &&
        record.usuario &&
        record.usuario.deletedAt === null &&
        record.usuario.isActive
    );

    return { valid };
  }

  private async recordAuthAudit(params: {
    acao: string;
    usuarioId?: number | null | undefined;
    metadados?: Record<string, unknown> | undefined;
    ip?: string | undefined;
  }): Promise<void> {
    try {
      await auditService.registrar({
        estudoId: null,
        usuarioId: params.usuarioId ?? null,
        acao: params.acao,
        entidade: 'Auth',
        entidadeId: params.usuarioId ?? null,
        metadados: params.metadados,
        ip: params.ip,
      });
    } catch (err) {
      if (!process.env.VITEST) {
        console.warn('[auth-audit] Falha ao registrar evento de autenticação no AuditLog:', err);
      }
    }
  }

  async redefinirSenha(
    data: RedefinirSenhaInput,
    context?: { ip?: string | undefined }
  ): Promise<{ reset: boolean }> {
    const tokenHash = hashAuthToken(data.token.trim());
    const record = await this.authTokenRepository.findValidByHash(
      tokenHash,
      AuthTokenType.PASSWORD_RESET
    );

    if (
      !record ||
      !record.usuario ||
      record.usuario.deletedAt !== null ||
      !record.usuario.isActive
    ) {
      throw new AppError(
        'INVALID_OR_EXPIRED_TOKEN',
        'Link de redefinição inválido ou expirado. Solicite um novo link.',
        HttpStatus.BAD_REQUEST
      );
    }

    const salt = await bcrypt.genSalt(10);
    const novaSenhaHash = await bcrypt.hash(data.password, salt);
    const now = new Date();

    await prisma.$transaction([
      prisma.usuario.update({
        where: { id: record.usuario.id },
        data: {
          password: novaSenhaHash,
          passwordChangedAt: now,
        },
      }),
      prisma.authToken.updateMany({
        where: {
          usuarioId: record.usuario.id,
          tipo: AuthTokenType.PASSWORD_RESET,
          usedAt: null,
        },
        data: { usedAt: now },
      }),
    ]);

    loginThrottle.clear(record.usuario.email);

    await this.recordAuthAudit({
      acao: 'AUTH_PASSWORD_RESET_COMPLETED',
      usuarioId: record.usuario.id,
      metadados: { tokensRevogados: true },
      ip: context?.ip,
    });

    await mailService.sendPasswordChanged({
      to: record.usuario.email,
      nome: record.usuario.nome,
      changedAt: now,
    });

    return { reset: true };
  }

  async login(data: LoginInput, context?: { ip?: string | undefined }): Promise<LoginResponse> {
    const email = data.email.trim().toLowerCase();

    const lockState = loginThrottle.checkLock(email);
    if (lockState.locked) {
      const waitMinutes = Math.max(1, Math.ceil(lockState.retryAfterSeconds / 60));
      await this.recordAuthAudit({
        acao: 'AUTH_LOGIN_LOCKED',
        usuarioId: null,
        metadados: { retryAfterSeconds: lockState.retryAfterSeconds },
        ip: context?.ip,
      });
      throw new AppError(
        'ACCOUNT_TEMPORARILY_LOCKED',
        `Muitas tentativas de login falhas. Aguarde ${waitMinutes} minuto(s) antes de tentar novamente.`,
        HttpStatus.TOO_MANY_REQUESTS
      );
    }

    const usuario = await this.usuarioRepository.findByEmail(email);
    const hashAlvo = usuario?.password ?? DUMMY_BCRYPT_HASH;
    const senhaValida = await bcrypt.compare(data.password, hashAlvo);

    if (!usuario || usuario.deletedAt !== null || !senhaValida) {
      const failureState = loginThrottle.recordFailure(email);
      await this.recordAuthAudit({
        acao: 'AUTH_LOGIN_FAILED',
        usuarioId: usuario && usuario.deletedAt === null ? usuario.id : null,
        metadados: {
          reason: 'INVALID_CREDENTIALS',
          accountLocked: failureState.locked,
        },
        ip: context?.ip,
      });

      if (failureState.locked) {
        const waitMinutes = Math.max(1, Math.ceil(failureState.retryAfterSeconds / 60));
        throw new AppError(
          'ACCOUNT_TEMPORARILY_LOCKED',
          `Muitas tentativas de login falhas. Aguarde ${waitMinutes} minuto(s) antes de tentar novamente.`,
          HttpStatus.TOO_MANY_REQUESTS
        );
      }

      throw new AppError(
        'INVALID_CREDENTIALS',
        'Email ou senha inválidas.',
        HttpStatus.UNAUTHORIZED
      );
    }

    const secret = process.env.JWT_SECRET;

    if (!secret) {
      throw new AppError(
        'CONFIG_ERROR',
        'JWT secret not configured.',
        HttpStatus.INTERNAL_SERVER_ERROR
      );
    }

    if (usuario.emailVerifiedAt === null) {
      await this.recordAuthAudit({
        acao: 'AUTH_LOGIN_FAILED',
        usuarioId: usuario.id,
        metadados: { reason: 'EMAIL_NOT_VERIFIED' },
        ip: context?.ip,
      });
      throw new AppError(
        'EMAIL_NOT_VERIFIED',
        'Confirme seu e-mail com o código de 6 dígitos enviado antes de acessar.',
        HttpStatus.FORBIDDEN
      );
    }

    if (!usuario.isActive) {
      await this.recordAuthAudit({
        acao: 'AUTH_LOGIN_FAILED',
        usuarioId: usuario.id,
        metadados: { reason: 'USER_INACTIVE' },
        ip: context?.ip,
      });
      throw new AppError(
        'USER_INACTIVE',
        'Sua conta está aguardando aprovação de um administrador.',
        HttpStatus.FORBIDDEN
      );
    }

    loginThrottle.clear(email);

    const tokenJti = crypto.randomUUID();
    const token = jwt.sign(
      { id: usuario.id, isAdmin: usuario.isAdmin },
      secret,
      {
        algorithm: 'HS256',
        expiresIn: getJwtExpiresIn() as NonNullable<jwt.SignOptions['expiresIn']>,
        jwtid: tokenJti,
      }
    );

    await this.recordAuthAudit({
      acao: 'AUTH_LOGIN_SUCCESS',
      usuarioId: usuario.id,
      metadados: { isAdmin: usuario.isAdmin },
      ip: context?.ip,
    });

    return {
      user: {
        id: usuario.id,
        nome: usuario.nome,
        email: usuario.email,
        ra: usuario.ra,
        isAdmin: usuario.isAdmin,
        canCreateStudy: usuario.canCreateStudy,
      },
      token,
    };
  }

  async logout(params: {
    usuarioId: number;
    tokenJti?: string | undefined;
    tokenExp?: number | undefined;
    ip?: string | undefined;
  }): Promise<void> {
    if (params.tokenJti) {
      const expiresAtMs =
        typeof params.tokenExp === 'number'
          ? params.tokenExp * 1000
          : Date.now() + 24 * 60 * 60 * 1000;
      tokenRevocationStore.revoke(params.tokenJti, expiresAtMs);
    }

    await this.recordAuthAudit({
      acao: 'AUTH_LOGOUT',
      usuarioId: params.usuarioId,
      metadados: { tokenRevoked: Boolean(params.tokenJti) },
      ip: params.ip,
    });
  }
}

export default AuthService;
