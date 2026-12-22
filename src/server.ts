import cors, { type CorsOptions } from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import helmet from 'helmet';
import docsRouter from './openapi/docs.router';
import errorMiddleware from './middlewares/error.middleware';
import routes from './routes';
import { validateProductionSecurityConfig } from './security/securityConfig';
import { HttpStatus } from './utils/http-status';
import { sendError } from './utils/response';

dotenv.config();

const LOCAL_DEV_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function resolveTrustProxy(raw: string | undefined): number | boolean {
  if (!raw || raw.trim() === '') {
    return process.env.NODE_ENV === 'production' ? 1 : false;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  if (normalized === 'true') {
    return 1;
  }
  const parsed = Number(normalized);
  if (Number.isInteger(parsed) && parsed >= 0) {
    return parsed;
  }
  return 1;
}

export function createApp() {
  validateProductionSecurityConfig();
  const app = express();

  app.set('trust proxy', resolveTrustProxy(process.env.TRUST_PROXY));

  const rawOrigins = process.env.CORS_ORIGINS ?? process.env.FRONTEND_URL ?? '';
  const configuredOrigins = rawOrigins
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (process.env.NODE_ENV === 'production' && configuredOrigins.length === 0 && !process.env.VITEST) {
    console.warn(
      '[server] CORS_ORIGINS não configurado em produção; requisições cross-origin de browsers serão bloqueadas.'
    );
  }

  const corsOptions: CorsOptions = {
    origin: (origin, callback) => {
      if (!origin) {
        return callback(null, true);
      }

      if (configuredOrigins.length > 0) {
        if (configuredOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      }

      if (process.env.NODE_ENV !== 'production' && LOCAL_DEV_ORIGIN_REGEX.test(origin)) {
        return callback(null, true);
      }

      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: ['Content-Disposition', 'X-Export-SHA256'],
    credentials: true,
  };

  app.use(
    helmet({
      referrerPolicy: { policy: 'no-referrer' },
      frameguard: { action: 'deny' },
      contentSecurityPolicy: false,
      hsts:
        process.env.NODE_ENV === 'production'
          ? { maxAge: 31536000, includeSubDomains: true }
          : false,
    })
  );
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/auth', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  const isMaintenanceMode = () =>
    !process.env.VITEST && process.env.MAINTENANCE_MODE !== 'false';

  app.get('/api/health', (_req, res) => {
    if (isMaintenanceMode()) {
      return res.json({
        status: 'maintenance',
        message: 'Sistema do BioRehab Lab temporariamente em manutenção para migração de infraestrutura.',
      });
    }
    return res.json({
      status: 'ok',
      message: 'Backend do BioRehab Lab online!',
    });
  });

  app.use((_req, res, next) => {
    if (isMaintenanceMode()) {
      res.setHeader('Retry-After', '3600');
      return sendError(
        res,
        {
          code: 'SERVICE_UNAVAILABLE',
          message:
            'Sistema temporariamente em manutenção para migração de infraestrutura. Voltaremos em breve.',
        },
        HttpStatus.SERVICE_UNAVAILABLE
      );
    }
    return next();
  });

  app.use(routes);
  app.use(docsRouter);

  app.use((_req, res) => {
    return sendError(
      res,
      {
        code: 'RESOURCE_NOT_FOUND',
        message: 'Recurso não encontrado.',
      },
      HttpStatus.NOT_FOUND
    );
  });

  app.use(errorMiddleware);

  return app;
}

const app = createApp();

const PORT = process.env.PORT || 3000;

if (!process.env.VITEST) {
  app.listen(PORT, () => {
    console.log(`🚀 Servidor rodando com sucesso em http://localhost:${PORT}`);
  });
}

export default app;
