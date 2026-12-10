import { createOperation, intPathParam, type OpenApiPaths } from '../openapi.helper';

const estudoIdParam = intPathParam('estudoId', 'ID do estudo');

export const auditoriaPaths: OpenApiPaths = {
  '/api/estudos/{estudoId}/auditoria': {
    get: createOperation({
      tag: 'Auditoria e Integridade',
      summary: 'Listar trilha de auditoria do estudo (sem PII)',
      description:
        'Retorna eventos append-only encadeados por hash SHA-256 (`previousHash` / `entryHash`). Restrito a `isAdmin`, `owner` ou `study_admin`.',
      parameters: [
        estudoIdParam,
        {
          name: 'page',
          in: 'query',
          required: false,
          description: 'Número da página (padrão 1)',
          schema: { type: 'integer', minimum: 1, default: 1 },
        },
        {
          name: 'limit',
          in: 'query',
          required: false,
          description: 'Itens por página (1 a 100, padrão 25)',
          schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
        },
        {
          name: 'acao',
          in: 'query',
          required: false,
          description: 'Filtrar eventos por código de ação (ex: EXPORT_DATASET)',
          schema: { type: 'string' },
        },
      ],
      errors: [403, 404],
    }),
  },

  '/api/estudos/{estudoId}/auditoria/relatorio': {
    get: createOperation({
      tag: 'Auditoria e Integridade',
      summary: 'Gerar dossiê de auditoria LGPD e integridade do cegamento',
      description:
        'Verifica a cadeia de hashes do `AuditLog` e consolida evidências de cegamento, quebras emergenciais, permissões e hashes SHA-256 de exportações para publicação científica / CEP.',
      parameters: [estudoIdParam],
      errors: [403, 404],
    }),
  },
};
