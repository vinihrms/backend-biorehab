import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { StatusEstudo } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import ParticipacaoEstudoService from '../src/modules/participacao_estudo/services/ParticipacaoEstudoService';
import { inscricaoPublicaSchema } from '../src/modules/recrutamento/schemas/recrutamento.schema';
import RecrutamentoService from '../src/modules/recrutamento/services/RecrutamentoService';
import StatusService from '../src/modules/status/services/StatusService';
import { createApp, resolveTrustProxy } from '../src/server';
import StudyStatusValidation from '../src/validation/StudyStatusValidation';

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

describe('Infraestrutura HTTP, Rate Limit, Status e Contratos', () => {
  it('resolveTrustProxy configura proxy seguro em produção sem usar boolean true', () => {
    const oldEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    expect(resolveTrustProxy(undefined)).toBe(1);
    expect(resolveTrustProxy('true')).toBe(1);
    expect(resolveTrustProxy('false')).toBe(false);
    expect(resolveTrustProxy('0')).toBe(false);
    expect(resolveTrustProxy('2')).toBe(2);
    process.env.NODE_ENV = oldEnv;
  });

  it('GET /api/health responde 200 e X-Forwarded-For não quebra express-rate-limit', async () => {
    process.env.TRUST_PROXY = '1';
    const app = createApp();

    const health = await invokeExpressApp(app, 'GET', '/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    // Simula requisição vinda atrás de proxy reverso (Render/Nginx/Cloudflare)
    const loginValidationErr = await invokeExpressApp(
      app,
      'POST',
      '/api/auth/login',
      { 'x-forwarded-for': '203.0.113.10' },
      {}
    );

    // Deve cair na validação Zod (422), nunca em 500 ERR_ERL_UNEXPECTED_X_FORWARDED_FOR
    expect(loginValidationErr.status).toBe(422);
    expect(loginValidationErr.body.success).toBe(false);
  });

  it('CORS permite origem configurada e expõe headers de exportação', async () => {
    const prevOrigins = process.env.CORS_ORIGINS;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    process.env.CORS_ORIGINS = 'https://biorehab.vercel.app';

    const app = createApp();
    const allowed = await invokeExpressApp(app, 'OPTIONS', '/api/health', {
      origin: 'https://biorehab.vercel.app',
      'access-control-request-method': 'POST',
    });
    expect(allowed.headers['access-control-allow-origin']).toBe('https://biorehab.vercel.app');

    const preflightGet = await invokeExpressApp(app, 'GET', '/api/health', {
      origin: 'https://biorehab.vercel.app',
    });
    expect(String(preflightGet.headers['access-control-expose-headers'] ?? '')).toContain(
      'X-Export-SHA256'
    );

    const blocked = await invokeExpressApp(app, 'GET', '/api/health', {
      origin: 'https://evil.example.com',
    });
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();

    process.env.CORS_ORIGINS = prevOrigins;
    process.env.NODE_ENV = prevNodeEnv;
  });

  it('StudyStatusValidation bloqueia edição/coleta em estudos encerrados e arquivados', async () => {
    await expect(
      StudyStatusValidation.canCollectData({ status: StatusEstudo.COLETA_ENCERRADA } as never)
    ).rejects.toThrow();

    await expect(
      StudyStatusValidation.canCollectData({ status: StatusEstudo.ARQUIVADO } as never)
    ).rejects.toThrow();

    await expect(
      StudyStatusValidation.ensureNotClosed({ status: StatusEstudo.ARQUIVADO } as never)
    ).rejects.toThrow();

    await expect(
      StudyStatusValidation.canCollectData({ status: StatusEstudo.EM_ANDAMENTO } as never)
    ).resolves.toBeUndefined();
  });

  it('ParticipacaoEstudoService.restaurar e RecrutamentoService.atualizarCandidato respeitam imutabilidade de status', async () => {
    const partService = new ParticipacaoEstudoService() as unknown as {
      studyAuthorization: { estudoExiste: ReturnType<typeof vi.fn>; canLinkParticipant: ReturnType<typeof vi.fn> };
      restaurar: ParticipacaoEstudoService['restaurar'];
    };
    partService.studyAuthorization = {
      estudoExiste: vi.fn().mockResolvedValue({ id: 1, status: StatusEstudo.ARQUIVADO }),
      canLinkParticipant: vi.fn().mockResolvedValue(undefined),
    };
    await expect(partService.restaurar(1, 1, 10)).rejects.toMatchObject({
      code: 'STUDY_NOT_COLLECTING',
    });

    const recService = new RecrutamentoService() as unknown as {
      studyAuthorization: { estudoExiste: ReturnType<typeof vi.fn>; canLinkParticipant: ReturnType<typeof vi.fn> };
      atualizarCandidato: RecrutamentoService['atualizarCandidato'];
    };
    recService.studyAuthorization = {
      estudoExiste: vi.fn().mockResolvedValue({ id: 1, status: StatusEstudo.COLETA_ENCERRADA }),
      canLinkParticipant: vi.fn().mockResolvedValue(undefined),
    };
    await expect(recService.atualizarCandidato(1, 1, 5, { status: 'CONTATADO' })).rejects.toMatchObject({
      code: 'STUDY_CLOSED',
    });
  });

  it('StatusService bloqueia regressão de status (EM_ANDAMENTO -> PLANEJAMENTO)', async () => {
    const statusService = new StatusService() as unknown as {
      estudoRepository: { findById: ReturnType<typeof vi.fn> };
      studyAuthorization: { canManageStudy: ReturnType<typeof vi.fn> };
      alterarStatus: StatusService['alterarStatus'];
    };
    statusService.estudoRepository = {
      findById: vi.fn().mockResolvedValue({ id: 1, status: StatusEstudo.EM_ANDAMENTO }),
    };
    statusService.studyAuthorization = {
      canManageStudy: vi.fn().mockResolvedValue(undefined),
    };

    await expect(
      statusService.alterarStatus(1, 1, { status: StatusEstudo.PLANEJAMENTO })
    ).rejects.toMatchObject({
      code: 'INVALID_STATUS_TRANSITION',
    });
  });

  it('schema de inscrição pública valida campos obrigatórios, aceiteTcle e limites de payload', () => {
    const valid = inscricaoPublicaSchema.safeParse({
      nome: 'João Voluntário',
      sexo: 'MASCULINO',
      nascimento: '1995-05-10',
      aceiteTcle: true,
      respostasTriagem: { q1: 'Sim' },
    });
    expect(valid.success).toBe(true);

    const withoutTcle = inscricaoPublicaSchema.safeParse({
      nome: 'João Voluntário',
      sexo: 'MASCULINO',
      nascimento: '1995-05-10',
      aceiteTcle: false,
    });
    expect(withoutTcle.success).toBe(false);

    const invalid = inscricaoPublicaSchema.safeParse({
      nome: 'Jo',
      sexo: 'MASCULINO',
      nascimento: '1995-05-10',
      aceiteTcle: true,
    });
    expect(invalid.success).toBe(false);
  });
});
