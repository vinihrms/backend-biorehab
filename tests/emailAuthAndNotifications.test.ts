import { AuthTokenType, Papel } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/config/prisma';
import { hashAuthToken } from '../src/modules/auth/repositories/AuthTokenRepository';
import AuthService from '../src/modules/auth/services/AuthService';
import mailService from '../src/modules/mail/MailService';
import {
  candidateReceiptTemplate,
  emailVerificationCodeTemplate,
  escapeHtml,
  passwordResetTemplate,
  studyGovernanceAlertTemplate,
} from '../src/modules/mail/mailTemplates';
import PermissaoEstudoService from '../src/modules/permissao_estudos/services/PermissaoEstudoService';
import UsuariosPendentesService from '../src/modules/usuarios_pendendes/UsuariosPendentesService';

describe('E-mail, Verificação 6 Dígitos, Redefinição de Senha e Notificações', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mailService.setProviderForTests(null);
  });

  it('templates HTML escapam XSS e não incluem PII proibido em alertas de governança', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
    );

    const reset = passwordResetTemplate({
      nome: 'Dra. <Maria>',
      resetUrl: 'https://biorehab.unioeste.br/redefinir-senha?token=abc123',
      expiresMinutes: 30,
    });
    expect(reset.html).toContain('Dra. &lt;Maria&gt;');
    expect(reset.html).toContain('30 minutos');
    expect(reset.text).toContain('token=abc123');

    const otp = emailVerificationCodeTemplate({
      nome: 'Aluno Teste',
      code: '482910',
      expiresMinutes: 15,
      verifyUrl: 'https://biorehab.unioeste.br/verificar-email?email=a%40b.com',
    });
    expect(otp.subject).toContain('482910');
    expect(otp.html).toContain('482910');

    const gov = studyGovernanceAlertTemplate({
      estudoNome: 'Dor Lombar',
      estudoSigla: 'DL26',
      eventoTitulo: 'Quebra emergencial individual de cegamento',
      detalhes: 'Código do participante: P001 | Motivo clínico: Reação adversa',
      auditUrl: 'https://biorehab.unioeste.br/estudos/1/auditoria',
    });
    expect(gov.html).toContain('P001');
    expect(gov.html).toContain('DL26');

    const receipt = candidateReceiptTemplate({
      estudoNome: 'Dor Lombar',
      estudoSigla: 'DL26',
      tcleVersao: 'v2.0',
      tcleTexto: 'Texto do TCLE',
      tcleUrl: 'https://unioeste.br/tcle.pdf',
    });
    expect(receipt.html).toContain('v2.0');
    expect(receipt.html).toContain('https://unioeste.br/tcle.pdf');
  });

  it('Onda 1 — solicitarRedefinicaoSenha evita enumeração e envia token SHA-256 para conta ativa', async () => {
    const authService = new AuthService() as unknown as {
      usuarioRepository: { findByEmail: ReturnType<typeof vi.fn> };
      authTokenRepository: {
        findLatestAny: ReturnType<typeof vi.fn>;
        invalidateActive: ReturnType<typeof vi.fn>;
        create: ReturnType<typeof vi.fn>;
      };
      solicitarRedefinicaoSenha: AuthService['solicitarRedefinicaoSenha'];
    };

    const sendResetSpy = vi.spyOn(mailService, 'sendPasswordReset').mockResolvedValue();

    // 1. E-mail inexistente retorna mesma resposta genérica sem enviar e-mail
    authService.usuarioRepository = { findByEmail: vi.fn().mockResolvedValue(null) };
    const resUnknown = await authService.solicitarRedefinicaoSenha({ email: 'naoexiste@unioeste.br' });
    expect(resUnknown.message).toMatch(/Se o e-mail estiver cadastrado/i);
    expect(sendResetSpy).not.toHaveBeenCalled();

    // 2. Conta ativa verificada recebe token único (salvo apenas como SHA-256)
    authService.usuarioRepository = {
      findByEmail: vi.fn().mockResolvedValue({
        id: 7,
        email: 'pesq@unioeste.br',
        nome: 'Pesquisador',
        isActive: true,
        deletedAt: null,
        emailVerifiedAt: new Date(),
      }),
    };
    authService.authTokenRepository = {
      findLatestAny: vi.fn().mockResolvedValue(null),
      invalidateActive: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue({ id: 1 }),
    };

    const resKnown = await authService.solicitarRedefinicaoSenha({ email: 'pesq@unioeste.br' });
    expect(resKnown.message).toBe(resUnknown.message);
    expect(sendResetSpy).toHaveBeenCalledTimes(1);
    const rawToken = sendResetSpy.mock.calls[0]?.[0]?.rawToken;
    expect(rawToken).toMatch(/^[0-9a-f]{64}$/);
    expect(authService.authTokenRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        usuarioId: 7,
        tipo: AuthTokenType.PASSWORD_RESET,
        tokenHash: hashAuthToken(rawToken!),
      })
    );
  });

  it('Onda 1 — redefinirSenha atualiza password + passwordChangedAt e envia confirmação S1', async () => {
    const authService = new AuthService() as unknown as {
      authTokenRepository: { findValidByHash: ReturnType<typeof vi.fn> };
      redefinirSenha: AuthService['redefinirSenha'];
    };

    authService.authTokenRepository = {
      findValidByHash: vi.fn().mockResolvedValue({
        id: 10,
        usuarioId: 7,
        usuario: {
          id: 7,
          email: 'pesq@unioeste.br',
          nome: 'Pesquisador',
          isActive: true,
          deletedAt: null,
        },
      }),
    };

    const txSpy = vi.spyOn(prisma, '$transaction').mockResolvedValue([] as any);
    const changedSpy = vi.spyOn(mailService, 'sendPasswordChanged').mockResolvedValue();

    const result = await authService.redefinirSenha({
      token: 'a'.repeat(64),
      password: 'novaSenhaSegura123',
    });

    expect(result).toEqual({ reset: true });
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(changedSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'pesq@unioeste.br',
        nome: 'Pesquisador',
      })
    );
  });

  it('Onda 2 — cadastro gera código 6 dígitos, login bloqueia com EMAIL_NOT_VERIFIED, verificação notifica admins (E1)', async () => {
    const authService = new AuthService() as unknown as {
      usuarioRepository: {
        findAllByEmailOrRa: ReturnType<typeof vi.fn>;
        create: ReturnType<typeof vi.fn>;
        findByEmail: ReturnType<typeof vi.fn>;
        findActiveAdminEmails: ReturnType<typeof vi.fn>;
      };
      authTokenRepository: {
        invalidateActive: ReturnType<typeof vi.fn>;
        create: ReturnType<typeof vi.fn>;
        findLatestActive: ReturnType<typeof vi.fn>;
        incrementAttempts: ReturnType<typeof vi.fn>;
      };
      cadastrar: AuthService['cadastrar'];
      login: AuthService['login'];
      verificarEmail: AuthService['verificarEmail'];
    };

    const sendCodeSpy = vi.spyOn(mailService, 'sendEmailVerificationCode').mockResolvedValue();
    const notifyAdminsSpy = vi.spyOn(mailService, 'notifyAdminsPendingUser').mockResolvedValue();

    authService.usuarioRepository = {
      findAllByEmailOrRa: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({
        id: 42,
        email: 'novo@unioeste.br',
        ra: '654321',
        nome: 'Novo Aluno',
        isActive: false,
        isAdmin: false,
        canCreateStudy: false,
        createdAt: new Date(),
      }),
      findByEmail: vi.fn(),
      findActiveAdminEmails: vi.fn().mockResolvedValue(['admin@unioeste.br']),
    };
    authService.authTokenRepository = {
      invalidateActive: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue({ id: 99 }),
      findLatestActive: vi.fn(),
      incrementAttempts: vi.fn().mockResolvedValue({}),
    };

    const cadastro = await authService.cadastrar({
      nome: 'Novo Aluno',
      email: 'novo@unioeste.br',
      ra: '654321',
      password: 'Password123',
    });

    expect(cadastro.requiresEmailVerification).toBe(true);
    expect(sendCodeSpy).toHaveBeenCalledTimes(1);
    const sentCode = sendCodeSpy.mock.calls[0]?.[0]?.code;
    expect(sentCode).toMatch(/^\d{6}$/);

    // Login antes de verificar e-mail retorna EMAIL_NOT_VERIFIED
    process.env.JWT_SECRET = 'test-secret-key';
    const hash = await bcrypt.hash('Password123', 4);
    authService.usuarioRepository.findByEmail.mockResolvedValue({
      id: 42,
      email: 'novo@unioeste.br',
      ra: '654321',
      nome: 'Novo Aluno',
      password: hash,
      isActive: false,
      isAdmin: false,
      canCreateStudy: false,
      emailVerifiedAt: null,
      deletedAt: null,
    });

    await expect(
      authService.login({ email: 'novo@unioeste.br', password: 'Password123' })
    ).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });

    // Código incorreto incrementa tentativas
    authService.authTokenRepository.findLatestActive.mockResolvedValue({
      id: 99,
      usuarioId: 42,
      tipo: AuthTokenType.EMAIL_VERIFICATION,
      tokenHash: hashAuthToken(sentCode!),
      tentativas: 0,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      usedAt: null,
    });

    await expect(
      authService.verificarEmail({ email: 'novo@unioeste.br', codigo: '000000' })
    ).rejects.toMatchObject({ code: 'INVALID_VERIFICATION_CODE' });
    expect(authService.authTokenRepository.incrementAttempts).toHaveBeenCalledWith(99, false);

    // Código correto marca emailVerifiedAt e notifica admins (E1)
    vi.spyOn(prisma, '$transaction').mockResolvedValue([] as any);
    const verified = await authService.verificarEmail({
      email: 'novo@unioeste.br',
      codigo: sentCode!,
    });

    expect(verified).toEqual({
      verified: true,
      alreadyVerified: false,
      awaitingAdminApproval: true,
    });
    expect(notifyAdminsSpy).toHaveBeenCalledWith({
      adminEmails: ['admin@unioeste.br'],
      usuarioNome: 'Novo Aluno',
      usuarioEmail: 'novo@unioeste.br',
      usuarioRa: '654321',
    });
  });

  it('Onda 3 — aprovação/recusa (E2, S2) e inclusão em estudo (E3) disparam notificações', async () => {
    const pendentesService = new UsuariosPendentesService() as unknown as {
      adminAuthorization: { isAdmin: ReturnType<typeof vi.fn> };
      usuariosPendentesRepository: {
        findById: ReturnType<typeof vi.fn>;
        ativar: ReturnType<typeof vi.fn>;
        hardDelete: ReturnType<typeof vi.fn>;
      };
      ativar: UsuariosPendentesService['ativar'];
      recusar: UsuariosPendentesService['recusar'];
    };

    pendentesService.adminAuthorization = { isAdmin: vi.fn().mockResolvedValue(true) };
    pendentesService.usuariosPendentesRepository = {
      findById: vi.fn().mockResolvedValue({
        id: 42,
        nome: 'Aluno Aprovado',
        email: 'aluno@unioeste.br',
      }),
      ativar: vi.fn().mockResolvedValue({
        id: 42,
        nome: 'Aluno Aprovado',
        email: 'aluno@unioeste.br',
        ra: '123456',
        isActive: true,
        isAdmin: false,
        canCreateStudy: true,
      }),
      hardDelete: vi.fn().mockResolvedValue({}),
    };

    const approvedSpy = vi.spyOn(mailService, 'notifyUserApproved').mockResolvedValue();
    const rejectedSpy = vi.spyOn(mailService, 'notifyUserRejected').mockResolvedValue();

    await pendentesService.ativar(1, 42, true);
    expect(approvedSpy).toHaveBeenCalledWith({
      to: 'aluno@unioeste.br',
      nome: 'Aluno Aprovado',
      canCreateStudy: true,
    });

    await pendentesService.recusar(1, 42);
    expect(rejectedSpy).toHaveBeenCalledWith({
      to: 'aluno@unioeste.br',
      nome: 'Aluno Aprovado',
    });

    const permService = new PermissaoEstudoService() as unknown as {
      studyAuthorization: { canManagePermissions: ReturnType<typeof vi.fn> };
      estudoRepository: { findById: ReturnType<typeof vi.fn> };
      usuarioRepository: { findById: ReturnType<typeof vi.fn> };
      permissaoEstudoRepository: {
        findByUsuarioAndEstudo: ReturnType<typeof vi.fn>;
        create: ReturnType<typeof vi.fn>;
      };
      create: PermissaoEstudoService['create'];
    };

    permService.studyAuthorization = { canManagePermissions: vi.fn().mockResolvedValue(true) };
    permService.estudoRepository = {
      findById: vi.fn().mockResolvedValue({
        id: 9,
        nome: 'Biomecânica Lombar',
        sigla: 'BL26',
        estudoCego: false,
        cegamentoQuebradoEm: null,
      }),
    };
    permService.usuarioRepository = {
      findById: vi.fn().mockResolvedValue({
        id: 42,
        nome: 'Aluno Aprovado',
        email: 'aluno@unioeste.br',
      }),
    };
    permService.permissaoEstudoRepository = {
      findByUsuarioAndEstudo: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 77, estudoId: 9, usuarioId: 42, papel: Papel.collector }),
    };

    const auditMod = await import('../src/modules/auditoria/AuditService');
    vi.spyOn(auditMod.default, 'registrar').mockResolvedValue({} as any);
    const grantedSpy = vi.spyOn(mailService, 'notifyStudyPermissionGranted').mockResolvedValue();

    await permService.create(9, { usuarioId: 42, papel: Papel.collector }, 1);
    expect(grantedSpy).toHaveBeenCalledWith({
      to: 'aluno@unioeste.br',
      nome: 'Aluno Aprovado',
      estudoId: 9,
      estudoNome: 'Biomecânica Lombar',
      estudoSigla: 'BL26',
      papel: Papel.collector,
    });
  });
});
