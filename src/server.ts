import cors, { type CorsOptions } from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import helmet from 'helmet';
import docsRouter from './openapi/docs.router';
import errorMiddleware from './middlewares/error.middleware';
import routes from './routes';
import { HttpStatus } from './utils/http-status';
import { sendError } from './utils/response';

dotenv.config();

const app = express();

const configuredOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const LOCAL_DEV_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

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
};

app.use(
  helmet({
    referrerPolicy: { policy: 'no-referrer' },
    contentSecurityPolicy: false,
  })
);
app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    message: 'Backend do BioRehab Lab online!'
  });
});

app.use(routes);
app.use(docsRouter);

app.use((_req, res) => {
  return sendError(
    res,
    {
      code: 'RESOURCE_NOT_FOUND',
      message: 'Recurso não encontrado.'
    },
    HttpStatus.NOT_FOUND
  );
});

app.use(errorMiddleware);

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`🚀 Servidor rodando com sucesso em http://localhost:${PORT}`);
});