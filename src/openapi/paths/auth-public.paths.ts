import {
  createOperation,
  jsonBody,
  type OpenApiPaths,
  strPathParam,
} from '../openapi.helper';
import {
  esqueciSenhaSchema,
  redefinirSenhaSchema,
  reenviarVerificacaoSchema,
  verificarEmailSchema,
} from '../../modules/auth/schemas/email-auth.schema';
import { loginSchema } from '../../modules/auth/schemas/login.schema';
import { cadastrarUsuarioSchema } from '../../modules/auth/schemas/register.schema';
import { inscricaoPublicaSchema } from '../../modules/recrutamento/schemas/recrutamento.schema';

export const authAndPublicPaths: OpenApiPaths = {
  '/api/health': {
    get: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Health check do servidor',
      isPublic: true,
      successDescription: 'Servidor online.',
      responses: {
        '200': {
          description: 'Servidor online.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  status: { type: 'string', example: 'ok' },
                  message: { type: 'string', example: 'Backend do BioRehab Lab online!' },
                },
              },
            },
          },
        },
      },
    }),
  },

  '/api/ping': {
    get: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Ping de conectividade',
      isPublic: true,
      responses: {
        '200': {
          description: 'Pong com timestamp ISO.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  status: { type: 'string', example: 'success' },
                  message: { type: 'string', example: 'pong' },
                  timestamp: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
      },
    }),
  },

  '/api/auth/cadastro': {
    post: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Cadastrar novo usuário (etapa 1 — envia código 6 dígitos)',
      description:
        'Cria uma conta não verificada (`emailVerifiedAt = null, isActive = false`) e envia código de 6 dígitos por e-mail.',
      isPublic: true,
      requestBody: jsonBody(cadastrarUsuarioSchema),
      successStatus: '201',
      successDescription: 'Usuário cadastrado; aguarda validação do código de 6 dígitos.',
      errors: [409],
    }),
  },

  '/api/auth/verificar-email': {
    post: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Confirmar e-mail com código de 6 dígitos (etapa 2)',
      description:
        'Valida o código de 6 dígitos e encaminha a conta para a fila de aprovação do administrador.',
      isPublic: true,
      requestBody: jsonBody(verificarEmailSchema),
      successDescription: 'E-mail confirmado com sucesso.',
      errors: [400],
    }),
  },

  '/api/auth/reenviar-verificacao': {
    post: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Reenviar código de verificação de 6 dígitos',
      description: 'Gera e reenvia um novo código de 6 dígitos respeitando o intervalo de cooldown.',
      isPublic: true,
      requestBody: jsonBody(reenviarVerificacaoSchema),
      successDescription: 'Solicitação de reenvio processada.',
      errors: [400],
    }),
  },

  '/api/auth/esqueci-senha': {
    post: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Solicitar link de redefinição de senha',
      description:
        'Envia link de uso único (expira em 30 min) para contas ativas. Retorna resposta genérica anti-enumeração.',
      isPublic: true,
      requestBody: jsonBody(esqueciSenhaSchema),
      successDescription: 'Solicitação processada.',
      errors: [400],
    }),
  },

  '/api/auth/redefinir-senha/validar': {
    get: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Validar token de redefinição de senha',
      description: 'Verifica se o token informado em query (`?token=...`) ainda é válido.',
      isPublic: true,
      successDescription: 'Status de validade do token.',
      errors: [400],
    }),
  },

  '/api/auth/redefinir-senha': {
    post: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Redefinir senha com token do e-mail',
      description: 'Atualiza a senha da conta, revoga tokens JWT antigos e invalida o link de reset.',
      isPublic: true,
      requestBody: jsonBody(redefinirSenhaSchema),
      successDescription: 'Senha redefinida com sucesso.',
      errors: [400],
    }),
  },

  '/api/auth/login': {
    post: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Autenticar usuário (JWT)',
      description:
        'Retorna o token JWT para uso no cabeçalho `Authorization: Bearer <token>` (e opcionalmente define cookie HttpOnly quando `AUTH_COOKIE_ENABLED=true`). Possui proteção contra força bruta por IP e por conta.',
      isPublic: true,
      requestBody: jsonBody(loginSchema),
      successDescription: 'Login efetuado com sucesso.',
      errors: [401, 403],
    }),
  },

  '/api/auth/logout': {
    post: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Encerrar sessão e revogar token atual',
      description:
        'Revoga o `jti` do token JWT atual no servidor, limpa o cookie HttpOnly (se habilitado) e registra evento `AUTH_LOGOUT` no `AuditLog`.',
      successDescription: 'Sessão encerrada com sucesso.',
    }),
  },

  '/api/auth/me': {
    get: createOperation({
      tag: 'Autenticação e Saúde',
      summary: 'Consultar dados da sessão autenticada',
      description: 'Retorna `id`, `isAdmin` e `canCreateStudy` do usuário autenticado.',
    }),
  },

  '/api/public/recrutamento/{tokenPublico}': {
    get: createOperation({
      tag: 'Recrutamento Público',
      summary: 'Obter formulário público de triagem',
      description: 'Rota pública acessada por voluntários através do link compartilhável do estudo.',
      isPublic: true,
      parameters: [strPathParam('tokenPublico', 'Token público do formulário de recrutamento')],
      errors: [404],
    }),
  },

  '/api/public/recrutamento/{tokenPublico}/inscricoes': {
    post: createOperation({
      tag: 'Recrutamento Público',
      summary: 'Enviar inscrição pública de voluntário',
      description: 'Registra um novo candidato na triagem do estudo sem necessidade de autenticação.',
      isPublic: true,
      parameters: [strPathParam('tokenPublico', 'Token público do formulário de recrutamento')],
      requestBody: jsonBody(inscricaoPublicaSchema),
      successStatus: '201',
      successDescription: 'Inscrição enviada com sucesso.',
      errors: [400, 404],
    }),
  },
};
