import type { Request, Response } from 'express';
import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiSpec } from './openapi.spec';

const docsRouter = Router();

const docsEnabled =
  process.env.NODE_ENV !== 'production'
    ? process.env.ENABLE_API_DOCS !== 'false'
    : process.env.ENABLE_API_DOCS === 'true';

if (docsEnabled) {
  docsRouter.get('/api/docs.json', (_req: Request, res: Response) => {
    const spec = buildOpenApiSpec(process.env.API_PUBLIC_URL || undefined);
    return res.status(200).json(spec);
  });

  docsRouter.use('/api/docs', swaggerUi.serve);
  docsRouter.get(
    '/api/docs',
    swaggerUi.setup(null, {
      customSiteTitle: 'BioRehab Lab — Documentação da API',
      swaggerOptions: {
        url: '/api/docs.json',
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
      },
    })
  );
}

export default docsRouter;
