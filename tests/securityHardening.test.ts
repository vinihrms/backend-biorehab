import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from '../src/config/prisma';
import auditService from '../src/modules/auditoria/AuditService';
import { redefinirSenhaSchema } from '../src/modules/auth/schemas/email-auth.schema';
import { cadastrarUsuarioSchema } from '../src/modules/auth/schemas/register.schema';
import AuthService from '../src/modules/auth/services/AuthService';
import { atualizarUsuarioSchema } from '../src/modules/usuarios/schemas/usuario.schema';
import UsuarioService from '../src/modules/usuarios/services/UsuarioService';
import { loginThrottle } from '../src/security/loginThrottle';
import { strongPasswordSchema } from '../src/security/passwordPolicy';
import { tokenRevocationStore } from '../src/security/tokenRevocation';
import { createApp } from '../src/server';

function invokeExpressApp(
  app: ReturnType<typeof createApp>,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = { ...headers };

    const rawBody = body !== undefined ? JSON.stringify(body) : '';
    if (body !== undefined) {
      req.headers['content-type'] = 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(rawBody));
    }

    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const result = (origEnd as (...a: unknown[]) => ServerResponse)(chunk, ...rest);
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve({
          status: res.statusCode,
          headers: res.getHeaders(),
          body: text ? JSON.parse(text) : {},
        });
      } catch {
        resolve({
          status: res.statusCode,
          headers: res.getHeaders(),
          body: { raw: text },
        });
      }
      return result;
    }) as typeof res.end;

    res.on('error', reject);

    app(req, res, (err: unknown) => {
      if (err) reject(err);
    });

    if (rawBody) {
      req.push(rawBody);
    }
    req.push(null);
  });
}

describe('Endurecimento de Segurança — Senha, Força Bruta, Logout/Revogação, Cookies e Auditoria', () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalCookieEnabled = process.env.AUTH_COOKIE_ENABLED;
  const originalMaxAttempts = process.env.LOGIN_MAX_ATTEMPTS;
  const originalTrustProxy = process.env.TRUST_PROXY;

  beforeEach(() => {
    vi.restoreAllMocks();
    loginThrottle.resetAllForTests();
    tokenRevocationStore.resetAllForTests();
    process.env.JWT_SECRET = 'segredo-de-teste-super-forte-com-mais-de-32-caracteres-12345';
    process.env.TRUST_PROXY = '1';
    delete process.env.AUTH_COOKIE_ENABLED;
    delete process.env.LOGIN_MAX_ATTEMPTS;
  });

  afterEach(() => {
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    if (originalCookieEnabled === undefined) delete process.env.AUTH_COOKIE_ENABLED;
    else process.env.AUTH_COOKIE_ENABLED = originalCookieEnabled;
    if (originalMaxAttempts === undefined) delete process.env.LOGIN_MAX_ATTEMPTS;
    else process.env.LOGIN_MAX_ATTEMPTS = originalMaxAttempts;
    if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = originalTrustProxy;
  });

  it('exige política de senha forte (>= 8 chars com letras e números) em cadastro, reset e edição', () => {
    for (const weak of ['123456', 'abcdef', 'abcdefgh', '12345678', 'abc123', 'a'.repeat(129) + '1']) {
      expect(strongPasswordSchema.safeParse(weak).success).toBe(false);
    }

    for (const strong of ['Senha123', 'biorehab2026', 'Ab123456!']) {
      expect(strongPasswordSchema.safeParse(strong).success).toBe(true);
    }

    expect(
      cadastrarUsuarioSchema.safeParse({
        nome: 'Ana Silva',
        email: 'ana@unioeste.br',
        ra: '123456',
        password: '123456',
      }).success
    ).toBe(false);

    expect(
      redefinirSenhaSchema.safeParse({
        token: 'a'.repeat(32),
        password: 'somenteletras',
      }).success
    ).toBe(false);

    expect(
      atualizarUsuarioSchema.safeParse({
        password: '12345678',
      }).success
    ).toBe(false);
  });

  it('bloqueia força bruta por conta (inclusive para e-mail inexistente) e registra auditoria sem vazar PII', async () => {
    process.env.LOGIN_MAX_ATTEMPTS = '3';
    const auditSpy = vi.spyOn(auditService, 'registrar').mockResolvedValue({} as never);

    const authService = new AuthService() as unknown as {
      usuarioRepository: { findByEmail: ReturnType<typeof vi.fn> };
      login: AuthService['login'];
    };

    authService.usuarioRepository = {
      findByEmail: vi.fn().mockResolvedValue(null),
    };

    // 1ª e 2ª falhas retornam 401 INVALID_CREDENTIALS
    await expect(
      authService.login({ email: 'fantasma@unioeste.br', password: 'errada' }, { ip: '198.51.100.10' })
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });

    await expect(
      authService.login({ email: 'fantasma@unioeste.br', password: 'errada' }, { ip: '198.51.100.10' })
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });

    // 3ª falha aciona bloqueio temporário 429 ACCOUNT_TEMPORARILY_LOCKED
    await expect(
      authService.login({ email: 'fantasma@unioeste.br', password: 'errada' }, { ip: '198.51.100.10' })
    ).rejects.toMatchObject({ statusCode: 429, code: 'ACCOUNT_TEMPORARILY_LOCKED' });

    // Tentativa seguinte bloqueia imediatamente sem consultar banco novamente
    const callsBefore = authService.usuarioRepository.findByEmail.mock.calls.length;
    await expect(
      authService.login({ email: 'fantasma@unioeste.br', password: 'errada' }, { ip: '198.51.100.10' })
    ).rejects.toMatchObject({ statusCode: 429, code: 'ACCOUNT_TEMPORARILY_LOCKED' });
    expect(authService.usuarioRepository.findByEmail.mock.calls.length).toBe(callsBefore);

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        estudoId: null,
        acao: 'AUTH_LOGIN_FAILED',
        entidade: 'Auth',
        ip: '198.51.100.10',
      })
    );
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        estudoId: null,
        acao: 'AUTH_LOGIN_LOCKED',
        entidade: 'Auth',
      })
    );
  });

  it('emite JWT com jti, revoga imediatamente no POST /api/auth/logout e envia Cache-Control: no-store', async () => {
    const auditSpy = vi.spyOn(auditService, 'registrar').mockResolvedValue({} as never);
    const hash = await bcrypt.hash('SenhaForte123', 10);

    vi.spyOn(prisma.usuario, 'findUnique').mockResolvedValue({
      id: 42,
      nome: 'Pesquisador Teste',
      email: 'pesq@unioeste.br',
      ra: '123456',
      password: hash,
      isAdmin: false,
      isActive: true,
      canCreateStudy: true,
      emailVerifiedAt: new Date(),
      passwordChangedAt: null,
      deletedAt: null,
    } as never);

    const app = createApp();

    const loginRes = await invokeExpressApp(
      app,
      'POST',
      '/api/auth/login',
      { 'x-forwarded-for': '203.0.113.55' },
      { email: 'pesq@unioeste.br', password: 'SenhaForte123' }
    );

    expect(loginRes.status).toBe(200);
    expect(loginRes.headers['cache-control']).toBe('no-store');
    const token = (loginRes.body.data as { token: string }).token;
    const decoded = jwt.decode(token) as { jti?: string; id?: number };
    expect(typeof decoded.jti).toBe('string');

    // /api/auth/me funciona com token ativo e não expõe campos internos do token
    const meBefore = await invokeExpressApp(app, 'GET', '/api/auth/me', {
      authorization: `Bearer ${token}`,
    });
    expect(meBefore.status).toBe(200);
    expect(meBefore.body.data).toEqual({
      id: 42,
      isAdmin: false,
      canCreateStudy: true,
    });

    // Logout revoga o jti no servidor
    const logoutRes = await invokeExpressApp(app, 'POST', '/api/auth/logout', {
      authorization: `Bearer ${token}`,
    });
    expect(logoutRes.status).toBe(200);

    // Mesmo token passa a ser recusado imediatamente
    const meAfter = await invokeExpressApp(app, 'GET', '/api/auth/me', {
      authorization: `Bearer ${token}`,
    });
    expect(meAfter.status).toBe(401);
    expect((meAfter.body.error as { code: string }).code).toBe('TOKEN_REVOKED');

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'AUTH_LOGIN_SUCCESS', usuarioId: 42 })
    );
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'AUTH_LOGOUT', usuarioId: 42 })
    );
  });

  it('suporta autenticação via cookie HttpOnly quando AUTH_COOKIE_ENABLED=true', async () => {
    process.env.AUTH_COOKIE_ENABLED = 'true';
    vi.spyOn(auditService, 'registrar').mockResolvedValue({} as never);
    const hash = await bcrypt.hash('SenhaForte123', 10);

    vi.spyOn(prisma.usuario, 'findUnique').mockResolvedValue({
      id: 99,
      nome: 'Admin NTI',
      email: 'admin@unioeste.br',
      ra: '654321',
      password: hash,
      isAdmin: true,
      isActive: true,
      canCreateStudy: true,
      emailVerifiedAt: new Date(),
      passwordChangedAt: null,
      deletedAt: null,
    } as never);

    const app = createApp();

    const loginRes = await invokeExpressApp(
      app,
      'POST',
      '/api/auth/login',
      { 'x-forwarded-for': '203.0.113.77' },
      { email: 'admin@unioeste.br', password: 'SenhaForte123' }
    );
    expect(loginRes.status).toBe(200);

    const setCookieHeader = loginRes.headers['set-cookie'];
    const rawCookie = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
    expect(rawCookie).toContain('biorehab_session=');
    expect(rawCookie).toContain('HttpOnly');
    expect(rawCookie).toContain('SameSite=Lax');

    const cookiePair = (rawCookie ?? '').split(';')[0]!;

    // Autentica em /api/auth/me apenas via Cookie, sem header Authorization
    const meViaCookie = await invokeExpressApp(app, 'GET', '/api/auth/me', {
      cookie: cookiePair,
    });
    expect(meViaCookie.status).toBe(200);
    expect((meViaCookie.body.data as { id: number }).id).toBe(99);

    // Logout limpa cookie e revoga token
    const logoutRes = await invokeExpressApp(app, 'POST', '/api/auth/logout', {
      cookie: cookiePair,
    });
    expect(logoutRes.status).toBe(200);
    const clearedCookie = Array.isArray(logoutRes.headers['set-cookie'])
      ? logoutRes.headers['set-cookie'][0]
      : logoutRes.headers['set-cookie'];
    expect(clearedCookie).toContain('biorehab_session=;');
  });

  it('atualizar senha via UsuarioService atualiza passwordChangedAt, limpa throttle e audita ação admin', async () => {
    const auditSpy = vi.spyOn(auditService, 'registrar').mockResolvedValue({} as never);
    loginThrottle.recordFailure('alvo@unioeste.br');
    loginThrottle.recordFailure('alvo@unioeste.br');
    loginThrottle.recordFailure('alvo@unioeste.br');
    loginThrottle.recordFailure('alvo@unioeste.br');
    loginThrottle.recordFailure('alvo@unioeste.br');
    expect(loginThrottle.checkLock('alvo@unioeste.br').locked).toBe(true);

    const usuarioService = new UsuarioService() as unknown as {
      adminAuthorization: { isAdmin: ReturnType<typeof vi.fn> };
      usuarioRepository: {
        findById: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
      };
      atualizar: UsuarioService['atualizar'];
    };

    usuarioService.adminAuthorization = { isAdmin: vi.fn().mockResolvedValue(undefined) };
    usuarioService.usuarioRepository = {
      findById: vi.fn().mockResolvedValue({
        id: 15,
        email: 'alvo@unioeste.br',
        ra: '111222',
        nome: 'Alvo',
      }),
      update: vi.fn().mockResolvedValue({
        id: 15,
        email: 'alvo@unioeste.br',
        ra: '111222',
        nome: 'Alvo',
      }),
    };

    await usuarioService.atualizar(
      1,
      15,
      { password: 'NovaSenhaAdmin2026' },
      { ip: '198.51.100.20' }
    );

    const updatePayload = usuarioService.usuarioRepository.update.mock.calls[0]?.[1] as {
      password?: string;
      passwordChangedAt?: Date;
    };
    expect(updatePayload.password).toMatch(/^\$2[ab]\$/);
    expect(updatePayload.passwordChangedAt).toBeInstanceOf(Date);
    expect(loginThrottle.checkLock('alvo@unioeste.br').locked).toBe(false);

    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        estudoId: null,
        usuarioId: 1,
        acao: 'USER_PASSWORD_CHANGED_BY_ADMIN',
        entidade: 'Usuario',
        entidadeId: 15,
      })
    );
  });
});
