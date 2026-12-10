# Auditoria AppSec & Adequação LGPD — BioRehab Backend

> **Diretrizes Inegociáveis para o Agente Executor:**
> 1. **NÃO ALTERE AS REGRAS DE NEGÓCIO:** O fluxo funcional, os cálculos científicos, os relacionamentos clínicos, as regras de cegamento e a experiência operacional do pesquisador devem permanecer intactos.
> 2. **PRESERVE OS CONTRATOS COM O FRONTEND NA FASE 1:** Já existe um frontend separado em produção consumindo esta API. Na **Fase 1**, mantenha os formatos de envelope (`{ success, data, message }`), nomes de campos e status HTTP esperados pelos fluxos legítimos.
> 3. **EXECUÇÃO EM ETAPAS:** Execute **apenas a Fase 1** inicialmente (ou a fase explicitamente solicitada pelo usuário). As **Fases 2 e 3** exigem migrations Prisma e alinhamento coordenado com o frontend — não altere `prisma/schema.prisma` sem confirmação explícita.
> 4. **VALIDAÇÃO OBRIGATÓRIA:** Ao final de cada bloco de alterações, valide a compilação TypeScript com `npx tsc --noEmit`.

---

## 1. Mapa de Fluxo de Dados Sensíveis

### 1.1. Inventário e Classificação de Dados (`prisma/schema.prisma`)

* **Dados Pessoais Identificáveis Diretos (Art. 5º, I — LGPD):**
  * **Sujeitos de pesquisa (`participantes`, linhas 92–105):** `nome`, `telefone`, `nascimento`, `sexo`.
  * **Voluntários em triagem (`candidatos_estudo`, linhas 320–340):** `nome`, `telefone`, `email`, `nascimento`, `sexo`.
  * **Equipe científica (`usuarios`, linhas 74–90):** `nome`, `email`, `ra`, `password` (hash bcrypt).
  * **Snapshots textuais de operadores:** `visitas.created_by`, `medicoes.created_by`, `alocacoes_grupo.alocado_por_nome`, `alocacoes_grupo.quebrado_por_nome`, `registros_intervencao.realizado_por` e `importacoes_log.usuario_nome`.
* **Dados Pessoais Sensíveis de Saúde e Clínicos (Art. 5º, II e Art. 11 — LGPD):**
  * **Medições fisioterapêuticas (`medicoes`, linhas 203–218):** `valor_num` e `valor_text` — armazenam escalas álgicas (EVA), goniometria, escores funcionais (KOOS), IMC e relatos abertos de dor/limitações.
  * **Visitas clínicas (`visitas`, linhas 148–165):** `data` e `notes` (evoluções e observações clínicas).
  * **Randomização, Cegamento e Intervenções (`alocacoes_grupo` e `registros_intervencao`, linhas 236–271):** `grupo_estudo_id`, `observacoes`, `motivo_quebra` (justificativa clínica/evento adverso em quebra emergencial) e `notas` de sessão.
  * **Triagem clínica (`candidatos_estudo`, linhas 329–331):** `respostas_triagem` (coluna `Json` com respostas de elegibilidade clínica/comorbidades) e `notas_contato`.
* **Identificador Pseudonimizado:**
  * `participacoes_estudo.codigo` (ex.: `DCJ-001`, linhas 167–185) — atua como código de sujeito no estudo, mas permanece diretamente ligado por chave estrangeira (`participante_id`) à tabela civil `participantes` no mesmo banco de dados.

### 1.2. Ciclo de Vida Técnico (Entrada → Processamento → Armazenamento → Saída)

1. **Entrada (Ingress):**
   * **Captação Pública (Não Autenticada):** `POST /api/public/recrutamento/:tokenPublico/inscricoes` (`src/routes.ts:64-67`) recebe PII e `respostasTriagem` de candidatos externos.
   * **Cadastro/Vínculo Interno (Autenticado):** `POST /api/participantes` (`src/routes.ts:443`), `POST /api/estudos/:estudoId/participantes` (`src/routes.ts:190-194`) e conversão de candidato em `POST /api/estudos/:estudoId/candidatos/:candidatoId/converter` (`src/routes.ts:396-400`).
   * **Coleta Clínica e Intervenção:** `POST/PATCH` em `/visitas`, `/medicoes`, `/alocacoes` e `/intervencoes` (`src/routes.ts:325-365`, `src/routes.ts:475-522`).
   * **Importação em Lote de Planilhas (`.csv`/`.xlsx` até 15 MB):** `POST /api/estudos/:estudoId/importacao/analisar` → `/validar` → `/confirmar` (`src/routes.ts:406-421`).
2. **Processamento:**
   * **Memória Volátil (RAM):** Planilhas enviadas via `multer.memoryStorage()` (`src/middlewares/upload.middleware.ts:12-17`) ficam parseadas integralmente no `Map` global `sessoesEmMemoria` com TTL de 30 minutos (`src/modules/importacao/services/ImportacaoService.ts:63-64`).
   * **Motor de Fórmulas Científicas:** `src/modules/medicoes/services/FormulaEvaluationService.ts:244-375` cruza `participantes.nascimento` com `visitas.data` para calcular `{sys:idade_anos}` e avalia expressões matemáticas via `expr-eval`.
   * **Regras de Cegamento:** `src/authorization/StudyAuthorization.ts:179-232` filtra visibilidade de grupos e intervenções conforme `estudoCego`, `cegamentoQuebradoEm` e `quebradoEm`.
3. **Armazenamento (At Rest):**
   * Instância única MySQL (`DATABASE_URL`), em texto claro (sem criptografia de coluna/aplicação para PII ou dados clínicos), mantendo `Participante` e `Medicao` no mesmo schema relacional e retendo registros excluídos indefinidamente via soft delete (`deletedAt`).
   * Arquivos SQL versionados no repositório Git: `backup.sql` e `src/seed/usuarios.sql`.
4. **Saída (Egress):**
   * **Exportação de Datasets (`.csv` e `.xlsx`):** `POST /api/estudos/:estudoId/exportar` (`src/modules/export/controllers/ExportController.ts:8-18`) — exporta `codigo`, `sexo`, `nascimento` exato, `grupo` (respeitando visibilidade de cegamento) e todas as variáveis/visitas.
   * **Respostas JSON da API:** Listagens e detalhes de participantes (`GET /api/participantes*`), participações, candidatos, visitas, medições, alocações, amostras de importação (`amostra` de 5 linhas) e logs de importação (`GET /api/estudos/:estudoId/importacao/logs`).
   * **Logs de Erro em Console:** `console.error('Unexpected error:', err)` (`src/middlewares/error.middleware.ts:53`).

---

## 2. Relatório de Vulnerabilidades de Segurança

### [CRÍTICA] VULN-01 — Controle de Acesso Quebrado (BOLA/IDOR) e Exposição Integral de Prontuários no Módulo Global de Participantes

* **Localização Exata:**
  * `src/modules/participantes/services/ParticipanteService.ts` (linhas 11–106 — métodos `create`, `listar`, `getById`, `atualizar`, `deletar`, `buscarExcluidos`, `restaurar`; linha 12 com autorização comentada)
  * `src/modules/participantes/repositories/ParticipanteRepository.ts` (linhas 22–43 — `findAll` e `findById`)
  * `src/modules/participantes/controllers/ParticipanteController.ts` (linhas 26–105 — não repassa `req.usuarioLogado.id` exceto em `criar`)
* **Descrição Técnica e Cenário de Risco:**
  Nenhum método de `ParticipanteService` verifica permissões ou vínculo do `req.usuarioLogado.id` com estudos. Qualquer usuário autenticado ativo (inclusive um `viewer` restrito a um único estudo ou um usuário recém-ativado sem vínculo com nenhum estudo) consegue:
  1. Listar todos os participantes ativos e excluídos de toda a instituição (`GET /api/participantes` e `GET /api/participantes/excluidos`), obtendo `nome`, `telefone`, `nascimento` e `sexo`.
  2. Consultar `GET /api/participantes/:participanteId`, onde `ParticipanteRepository.findById` executa `include: { participacoes: { include: { estudo: true, visitas: { include: { medicoes: true } } } } }` sem filtrar `estudoId` nem `deletedAt: null` nas relações aninhadas — expondo **todos os estudos, visitas, anotações clínicas e medições (inclusive excluídas)** do paciente em estudos alheios.
  3. Alterar, excluir ou restaurar dados cadastrais de qualquer participante (`PATCH/DELETE /api/participantes/:participanteId`).
* **Correção Recomendada (Preservando a Regra de Negócio):**
  * Nota de compatibilidade com o fluxo de negócio: pesquisadores com papel de vínculo/gestão (`isAdmin`, `canCreateStudy`, ou papéis `owner`, `study_admin`, `collector`, `interventionist` em ao menos um estudo ativo) precisam poder cadastrar e buscar participantes na base para vinculá-los a estudos, mas `viewer` ou usuários sem papel em nenhum estudo não devem ter acesso de escrita, e `GET /api/participantes/:participanteId` só deve retornar `participacoes`/`visitas`/`medicoes` dos estudos que o usuário logado tem permissão de visualizar (`canView`), sempre filtrando `deletedAt: null`.

```typescript
// src/modules/participantes/repositories/ParticipanteRepository.ts
async findByIdScoped(participanteId: number, allowedStudyIds?: number[]) {
  return this.prisma.participante.findFirst({
    where: {
      id: participanteId,
      deletedAt: null,
      ...(allowedStudyIds
        ? { participacoes: { some: { estudoId: { in: allowedStudyIds }, deletedAt: null } } }
        : {}),
    },
    include: {
      participacoes: {
        where: {
          deletedAt: null,
          ...(allowedStudyIds ? { estudoId: { in: allowedStudyIds } } : {}),
        },
        include: {
          estudo: { select: { id: true, nome: true, sigla: true, status: true } },
          visitas: {
            where: { deletedAt: null },
            include: {
              medicoes: { where: { deletedAt: null } },
            },
          },
        },
      },
    },
  });
}
```

```typescript
// src/modules/participantes/services/ParticipanteService.ts
async getById(participanteId: number, userId: number) {
  const usuario = await this.usuarioRepository.findById(userId);
  if (!usuario || usuario.deletedAt !== null) {
    throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
  }

  let allowedStudyIds: number[] | undefined;
  if (!usuario.isAdmin) {
    const permissoes = await this.permissaoEstudoRepository.listarEstudosPorUsuario(userId);
    allowedStudyIds = permissoes.map((p) => p.estudoId);
  }

  const participante = await this.participanteRepository.findByIdScoped(participanteId, allowedStudyIds);
  if (!participante) {
    throw new AppError('PARTICIPANT_NOT_FOUND', 'Participante não encontrado.', HttpStatus.NOT_FOUND);
  }
  return participante;
}
```

---

### [CRÍTICA] VULN-02 — Quebra Silenciosa de Cegamento Científico via Escalação de Papel no Estudo e Regressão Livre de Status

* **Localização Exata:**
  * `src/modules/permissao_estudos/services/PermissaoEstudoService.ts` (linhas 30–107 — `create` e `atualizar`)
  * `src/modules/status/services/StatusService.ts` (linhas 19–30 — `alterarStatus`)
  * `src/authorization/StudyAuthorization.ts` (linhas 179–204 — `canViewGroups`)
* **Descrição Técnica e Cenário de Risco:**
  1. Em `PermissaoEstudoService.atualizar`, um `study_admin` (que não tem permissão para revelar cegamento em `canRevealBlinding`) ou o próprio `owner` pode alterar o próprio papel (ou atribuir conta secundária) para `Papel.interventionist` com o estudo já `EM_ANDAMENTO`, obtendo `canViewAll: true` sobre alocações e protocolos sem deixar registro de quebra de cegamento (além de permitir sobrescrever o papel `owner` atual, deixando o estudo sem proprietário).
  2. Em `StatusService.alterarStatus`, não há validação de transição de estados: um `study_admin` pode reverter `EM_ANDAMENTO` para `PLANEJAMENTO`, estado em que `StudyAuthorization.canViewGroups` libera leitura de todos os grupos e descrições de método, voltando o status em seguida para `EM_ANDAMENTO`.
* **Correção Recomendada (Preservando a Regra de Negócio):**

```typescript
// src/modules/permissao_estudos/services/PermissaoEstudoService.ts (dentro de atualizar)
if (permissao.papel === Papel.owner) {
  throw new AppError(
    'OWNER_PERMISSION_IMMUTABLE',
    'O papel do proprietário do estudo não pode ser alterado.',
    HttpStatus.CONFLICT
  );
}

if (
  estudo.estudoCego &&
  estudo.status !== 'PLANEJAMENTO' &&
  estudo.cegamentoQuebradoEm === null &&
  (data.papel === Papel.interventionist || permissao.papel === Papel.interventionist)
) {
  if (usuarioLogadoId === usuarioId) {
    throw new AppError(
      'BLINDING_CONFLICT_OF_INTEREST',
      'Não é permitido assumir ou deixar o papel de intervencionista na própria conta com o estudo cego em andamento.',
      HttpStatus.FORBIDDEN
    );
  }
}
```

```typescript
// src/modules/status/services/StatusService.ts
const TRANSICOES_PERMITIDAS: Record<StatusEstudo, StatusEstudo[]> = {
  PLANEJAMENTO: [StatusEstudo.EM_ANDAMENTO, StatusEstudo.ARQUIVADO],
  EM_ANDAMENTO: [StatusEstudo.COLETA_ENCERRADA],
  COLETA_ENCERRADA: [StatusEstudo.ARQUIVADO],
  ARQUIVADO: [],
};

if (!TRANSICOES_PERMITIDAS[estudo.status].includes(data.status as StatusEstudo)) {
  throw new AppError(
    'INVALID_STATUS_TRANSITION',
    `Transição de status inválida de ${estudo.status} para ${data.status}.`,
    HttpStatus.CONFLICT
  );
}
```

---

### [CRÍTICA] VULN-03 — Dependência Descontinuada com CVE Crítica (`expr-eval@2.0.2`) e Avaliador de Fórmulas Permissivo

* **Localização Exata:**
  * `package.json` (linha 36 — `"expr-eval": "^2.0.2"`)
  * `src/modules/medicoes/services/FormulaEvaluationService.ts` (linhas 10–19 — `new Parser(...)`)
* **Descrição Técnica e Cenário de Risco:**
  A biblioteca `expr-eval@2.0.2` está sem manutenção desde 2019 e é afetada pela vulnerabilidade crítica **CVE-2025-12735** (GHSA-jc85-fpwf-qm7x — acesso irrestrito a funções/propriedades no `Parser`). Em `FormulaEvaluationService.ts`, o `Parser` é instanciado sem `allowMemberAccess: false`, mantendo o operador de indexação `array: true` (`[`) e funções internas de ordem superior (`map`, `fold`, `filter`, `join`, `if`) habilitadas no escopo de avaliação.
* **Correção Recomendada (Preservando a Regra de Negócio):**

```typescript
// src/modules/medicoes/services/FormulaEvaluationService.ts
const parser = new Parser({
  allowMemberAccess: false,
  operators: {
    logical: false,
    comparison: false,
    conditional: false,
    assignment: false,
    concatenate: false,
    in: false,
    array: false,
    fndef: false,
  },
});

const ALLOWED_FUNCTIONS = new Set(['min', 'max', 'pow', 'hypot', 'roundTo']);
for (const fnName of Object.keys(parser.functions)) {
  if (!ALLOWED_FUNCTIONS.has(fnName)) {
    delete parser.functions[fnName];
  }
}
```

---

### [ALTA] VULN-04 — IDOR Cross-Study na Restauração de Tipos de Visita

* **Localização Exata:**
  * `src/modules/tipos_visita/services/TiposVisitaService.ts` (linhas 128–151 — `restaura`)
  * `src/modules/tipos_visita/repositories/TiposVisitaRepository.ts` (linhas 88–99 — `buscaPorIdComDeletado`)
* **Descrição Técnica e Cenário de Risco:**
  `TiposVisitaService.restaura` valida a permissão do usuário no `:estudoId` da URL, mas chama `buscaPorIdComDeletado(tipoVisitaId)` filtrando exclusivamente por `{ id: tipoVisitaId }`. Um gestor do Estudo A pode informar o `tipoVisitaId` de um registro excluído do Estudo B, restaurando-o indevidamente e recebendo o objeto completo pertencente ao Estudo B.
* **Correção Recomendada (Preservando a Regra de Negócio):**

```typescript
// src/modules/tipos_visita/repositories/TiposVisitaRepository.ts
async buscaPorIdComDeletado(estudoId: number, tipoVisitaId: number) {
  return this.prisma.tipoVisita.findFirst({
    where: { id: tipoVisitaId, estudoId },
  });
}
```

---

### [ALTA] VULN-05 — Formula Injection (CSV / Spreadsheet Injection — CWE-1236) na Exportação Científica

* **Localização Exata:**
  * `src/modules/export/services/CsvExportes.ts` (linhas 32–49 — `escapar`)
  * `src/modules/export/services/XlsxExporter.ts` (linhas 24–35 — `exportar`)
* **Descrição Técnica e Cenário de Risco:**
  Valores textuais livres (`valorText` em variáveis abertas, opções, nomes importados de planilhas legadas ou candidatos convertidos de formulários públicos) são gravados em células CSV e XLSX sem sanitização de prefixos interpretáveis como fórmulas (`=`, `+`, `-`, `@`, `\t`, `\r`).
* **Correção Recomendada (Preservando a Regra de Negócio):**

```typescript
function neutralizarFormulaPlanilha(valor: unknown): unknown {
  if (typeof valor !== 'string') return valor; // Números negativos (typeof 'number') e Date permanecem intactos
  if (/^[=+\-@\t\r]/.test(valor)) {
    return `'${valor}`;
  }
  return valor;
}
```

---

### [ALTA] VULN-06 — Ausência de Rate Limiting e Validação Permissiva de JSON em Rotas Públicas

* **Localização Exata:**
  * `src/server.ts` (linhas 14–17)
  * `src/routes.ts` (linhas 33–35 e 63–67)
  * `src/modules/recrutamento/schemas/recrutamento.schema.ts` (linha 40 — `respostasTriagem`)
  * `src/modules/recrutamento/services/RecrutamentoService.ts` (linhas 154–183 — `registrarInscricaoPublica`)
* **Descrição Técnica e Cenário de Risco:**
  1. Ausência de `express-rate-limit` expõe `/api/auth/login` a força bruta e `/api/public/recrutamento/:tokenPublico/inscricoes` a spam/flooding.
  2. `respostasTriagem: z.record(z.string(), z.unknown())` aceita chaves extras não previstas em `camposTriagem` e objetos arbitrários aninhados diretamente na coluna `respostas_triagem`.
* **Correção Recomendada (Preservando a Regra de Negócio):**
  Adicionar `express-rate-limit` nas rotas públicas/autenticadas sensíveis e construir `respostasSanitizadas` contendo exclusivamente os `campo.id` definidos em `formulario.camposTriagem` validados pelo respectivo `campo.tipo`.

---

### [ALTA] VULN-07 — Exaustão de Memória (DoS / OOM) em Upload e Sessões de Importação em Memória

* **Localização Exata:**
  * `src/middlewares/upload.middleware.ts` (linhas 12–19)
  * `src/modules/importacao/services/ImportacaoService.ts` (linhas 63–64 e 218–256)
* **Descrição Técnica e Cenário de Risco:**
  `multer.memoryStorage()` aceita até 15 MB sem `fileFilter`, `ExcelJS` expande todo o XML em memória e `sessoesEmMemoria` retém todas as abas/linhas por 30 minutos sem limite por usuário ou teto global.
* **Correção Recomendada (Preservando a Regra de Negócio):**
  Adicionar `fileFilter` de extensão/MIME no `multer`, substituir sessões anteriores do mesmo `(usuarioId, estudoId)` em `sessoesEmMemoria` e impor limite global máximo de sessões simultâneas e de linhas por planilha (ex.: 20.000 linhas).

---

### [ALTA] VULN-08 — Violação da Imutabilidade de Estudos Encerrados/Arquivados em Edições e Exclusões

* **Localização Exata:**
  * `src/modules/medicoes/services/MedicaoService.ts` (linhas 290–396 — `atualizar`, `deletar`, `restaurar`)
  * `src/modules/visitas/services/VisitaService.ts` (linhas 106–155 — `atualizar`, `deletar`, `restaurar`)
  * `src/modules/cegamento/services/CegamentoService.ts` (linhas 441–500 — `atualizarIntervencao`, `deletarIntervencao`)
  * `src/modules/variaveis/services/VariavelService.ts` (linhas 114–218) e `src/modules/tipos_visita/services/TiposVisitaService.ts` (linhas 72–171)
* **Descrição Técnica e Cenário de Risco:**
  Métodos de edição, exclusão e restauração não validam o status do estudo (`StudyStatusValidation.canCollectData`), permitindo modificar ou apagar medições clínicas, visitas e intervenções em estudos `COLETA_ENCERRADA` ou `ARQUIVADO` (inclusive após revelação do cegamento).
* **Correção Recomendada (Preservando a Regra de Negócio):**
  Exigir `StudyStatusValidation.canCollectData(estudo)` em `atualizar`, `deletar` e `restaurar` de visitas, medições e intervenções, e impedir mutação de variáveis/tipos de visita quando o estudo estiver `COLETA_ENCERRADA` ou `ARQUIVADO`.

---

### [MÉDIA] VULN-09 — CORS Irrestrito (`*`) e Ausência de Headers HTTP de Segurança (`Helmet`)

* **Localização Exata:** `src/server.ts` (linhas 12–16)
* **Correção Recomendada:** Configurar `helmet({ referrerPolicy: { policy: 'no-referrer' } })`, restringir `cors({ origin })` a origens permitidas via variável `CORS_ORIGINS` (com fallback seguro em dev) e definir `express.json({ limit: '1mb' })`.

---

### [MÉDIA] VULN-10 — Fragilidades no Ciclo de Vida de JWT, Login de Conta Soft-Deleted e Timing Attack

* **Localização Exata:**
  * `src/modules/auth/services/AuthService.ts` (linhas 45–81)
  * `src/middlewares/auth.middleware.ts` (linhas 50–63)
* **Correção Recomendada:** Comparar senha sempre contra `DUMMY_BCRYPT_HASH` quando usuário não existir, rejeitar `usuario.deletedAt !== null` antes de emitir token em `AuthService.login`, e fixar `{ algorithm: 'HS256' }` / `{ algorithms: ['HS256'] }` em `jwt.sign` e `jwt.verify`.

---

### [MÉDIA] VULN-11 — Over-fetching de Medições Excluídas e Vazamento de Valores Brutos em `ImportacaoLog`

* **Localização Exata:**
  * `src/modules/visitas/repositories/VisitaRepository.ts` (linha 14 — `medicoes: true` sem `where: { deletedAt: null }`)
  * `src/modules/importacao/services/ImportacaoService.ts` (linhas 1002–1004 — `errosIgnorados: sim.erros.slice(0, 50)`)
* **Correção Recomendada:**
  1. Em `VisitaRepository.listaPorParticipacao`, alterar `medicoes: true` para `medicoes: { where: { deletedAt: null } }`.
  2. Em `ImportacaoService.confirmar`, sanitizar `errosIgnorados` persistindo apenas `{ linha, coluna, mensagem }` (omitindo `valor` para não gravar PII/dados clínicos em log acessível a `viewer`).

---

### [MÉDIA] VULN-12 — Vazamento de Dados Sensíveis em Logs de Exceção (`console.error`) e Payload Textual Ilimitado

* **Localização Exata:**
  * `src/middlewares/error.middleware.ts` (linha 53)
  * `src/modules/medicoes/schemas/medicao.schema.ts` (linhas 6–13)
  * `src/modules/estudos/schemas/estudo.schema.ts` (linha 6)
* **Correção Recomendada:** Adicionar `.max(5000)` em `valorText`, `.max(200)` nos itens de `valorOpcoes`, `.max(4000)` em `estudo.descricao` e registrar em `error.middleware.ts` apenas metadados estruturados do erro (`name`, `code`, `method`, `path`, `timestamp`), nunca o objeto bruto com parâmetros de query Prisma.

---

### [BAIXA] VULN-13 — Exposição Pública de `/api/docs` em Produção e Host Header Injection na Spec OpenAPI

* **Localização Exata:** `src/openapi/docs.router.ts` (linhas 8–39) e `src/server.ts` (linhas 18–30)
* **Correção Recomendada:** Habilitar Swagger apenas quando `NODE_ENV !== 'production'` ou `ENABLE_API_DOCS === 'true'`, não refletir `x-forwarded-host` arbitrário sem proxy confiável e registrar `errorMiddleware` após todas as rotas em `src/server.ts`.

---

### [BAIXA] VULN-14 — Dumps SQL e Credenciais de Seed Versionados no Repositório

* **Localização Exata:** `.gitignore`, `backup.sql`, `src/seed/usuarios.sql`, `src/seed/usersSeed.ts`, `src/seed/apresentacaoSeed.ts`
* **Correção Recomendada:** Adicionar `*.sql`, `*.dump` e `*.bak` ao `.gitignore` e impedir execução acidental dos scripts de seed quando `process.env.NODE_ENV === 'production'`.

---

## 3. Relatório de Gaps da LGPD

| ID | Não Conformidade Identificada no Código | Artigo(s) LGPD | Impacto Jurídico e Técnico | Solução Arquitetural Recomendada |
| :--- | :--- | :--- | :--- | :--- |
| **LGPD-01** | **Falta de isolamento entre identificação civil e base científica:** `ParticipacaoEstudo` reside no mesmo schema de `Participante` e repositórios clínicos retornam `include: { participante: true }`. | **Art. 13, caput e § 3º**; **Art. 6º, VII e VIII**; **Art. 11, II, "c"** | Comprometimento de conta de visualizador/coletor expõe identidade civil ligada aos dados clínicos. | Segregar *Vault de Identidade* da base científica, trafegando apenas `participacao.codigo` nos fluxos clínicos e analíticos. |
| **LGPD-02** | **Exposição transversal entre estudos (`GET /api/participantes*`):** ausência de filtro por estudo expõe voluntários de outros projetos. | **Art. 6º, I, II e III**; **Art. 13, § 1º e § 2º**; **Art. 46** | Tratamento fora da finalidade consentida para cada estudo aprovado no CEP. | Escopar consultas de `Participante` pelos estudos vinculados ao pesquisador logado. |
| **LGPD-03** | **Inexistência de gestão de TCLE / Consentimento no banco:** sem registro de versão, data/hora de aceite ou revogação em `CandidatoEstudo` e `ParticipacaoEstudo`. | **Art. 7º, I e IV**; **Art. 8º, § 2º e § 5º**; **Art. 11, I e II, "c"** | Impossibilidade de comprovar consentimento de triagem online ou bloquear coletas após revogação. | Criar rastreio de TCLE (`tcleVersao`, `tcleAceitoEm`, `tcleRevogadoEm`) e bloqueio imediato de novas coletas em caso de retirada. |
| **LGPD-04** | **Ausência de Trilhas de Auditoria (`AuditLog`) e vazamento em `ImportacaoLog`:** exportações de planilhas, leituras e exclusões clínicas não são auditadas. | **Art. 6º, VII e X**; **Art. 37**; **Art. 46**; **Art. 48** | Incapacidade de rastrear exfiltração de datasets CSV/XLSX ou edições indevidas. | Implementar tabela append-only `AuditLog` sem PII para exportações, quebras de cegamento e mutações sensíveis. |
| **LGPD-05** | **PII e dados sensíveis em texto claro em repouso (At Rest):** sem criptografia de campo no MySQL. | **Art. 46, caput e § 2º**; **Art. 48, § 3º** | Vazamento de dump SQL expõe todas as identidades e prontuários em texto claro. | Criptografia transparente `AES-256-GCM` via Prisma Extension nos campos civis (`nome`, `telefone`, `email`) + TLS no banco. |
| **LGPD-06** | **Minimização insuficiente na exportação (`nascimento` exato):** exporta data de nascimento completa junto a `sexo` e datas de visita. | **Art. 6º, III**; **Art. 13, caput** | Alta reidentificação em amostras clínicas pequenas exportadas para Excel/CSV. | Oferecer exportação de `idade_anos` calculada por padrão e restringir `/exportar` aos gestores do estudo. |
| **LGPD-07** | **Retenção perpétua sem rotina de expurgo ou anonimização pós-estudo:** uso exclusivo de soft delete e retenção indefinida de candidatos recusados. | **Art. 12**; **Art. 15**; **Art. 16**; **Art. 18, IV e VI** | Guarda excessiva de dados de candidatos não selecionados e ausência de anonimização irreversível pós-pesquisa. | Job de expurgo de `CandidatoEstudo` recusados após prazo definido e rotina de desidentificação irreversível para estudos `ARQUIVADO`. |
| **LGPD-08** | **Snapshots nominais (`createdBy`, `realizadoPor`) sem FK de usuário:** autoria gravada apenas como string de nome. | **Art. 6º, V e X** | Ambiguidade em auditorias científicas (homônimos/troca de nome). | Adicionar `createdById Int?` mantendo `createdBy` para compatibilidade com o frontend. |

---

## 4. Plano de Ação e Adequação (Roadmap)

### Fase 1 — Quick Wins / Mitigação Imediata (Sem quebra de banco ou de contrato com o Frontend)
* [x] **VULN-01:** Autorização por escopo de estudo e filtro `deletedAt: null` em `ParticipanteController`, `ParticipanteService` e `ParticipanteRepository`.
* [x] **VULN-02:** Proteção do papel `owner`, bloqueio de auto-atribuição de `interventionist` em estudo cego ativo (`PermissaoEstudoService`) e máquina de estados unidirecional em `StatusService`.
* [x] **VULN-03:** Hardening imediato do `Parser` (`allowMemberAccess: false`, `array: false`, `fndef: false`, allowlist de funções matemáticas) em `FormulaEvaluationService` (e substituição segura caso compatível).
* [x] **VULN-04:** Filtro obrigatório de `estudoId` em `TiposVisitaRepository.buscaPorIdComDeletado` e `TiposVisitaService.restaura`.
* [x] **VULN-05:** Sanitização contra Formula Injection (`=`, `+`, `-`, `@`, `\t`, `\r`) em `CsvExportes.ts` e `XlsxExporter.ts` preservando números negativos e datas.
* [x] **VULN-06:** `express-rate-limit` nas rotas públicas/autenticadas e sanitização estrita de `respostasTriagem` contra `camposTriagem` em `RecrutamentoService`.
* [x] **VULN-07:** `fileFilter` no `upload.middleware.ts`, substituição de sessão duplicada por usuário/estudo e limite global de sessões/linhas em `ImportacaoService`.
* [x] **VULN-08:** Validação de status do estudo (`canCollectData` / bloqueio pós-encerramento) nos métodos `atualizar`, `deletar` e `restaurar` de `MedicaoService`, `VisitaService`, `CegamentoService`, `VariavelService` e `TiposVisitaService`.
* [x] **VULN-09:** Configuração de `helmet`, `cors` restrito via `CORS_ORIGINS` (com fallback `true` ou `localhost` em dev para não quebrar ambiente local) e `express.json({ limit: '1mb' })` em `src/server.ts`.
* [x] **VULN-10:** Dummy bcrypt hash contra timing attack, bloqueio de `deletedAt !== null` no `AuthService.login` e algoritmo explícito `HS256` em `AuthService` e `auth.middleware.ts`.
* [x] **VULN-11 & VULN-12:** Filtro `deletedAt: null` nas medições de `VisitaRepository.listaPorParticipacao`, remoção de `valor` bruto em `ImportacaoLog.resumo`, limites `.max(...)` nos schemas Zod e sanitização de `console.error` em `error.middleware.ts`.
* [x] **VULN-13 & VULN-14:** Restrição de `/api/docs` fora de produção, remoção de Host Header reflection em `docs.router.ts`, reordenação do `errorMiddleware` para o final de `src/server.ts`, inclusão de `*.sql` no `.gitignore` e trava `NODE_ENV === 'production'` nos seeds.

### Fase 2 — Adequação Arquitetural LGPD (Requer Migrations Prisma + Alinhamento com Frontend)
* [ ] Criação da tabela append-only `AuditLog` para exportações, quebras de cegamento, leituras de identidade civil e mutações clínicas (**LGPD-04**, **LGPD-08**).
* [ ] Criptografia em nível de aplicação (`AES-256-GCM` + *blind index* `HMAC-SHA256` onde aplicável) para campos civis sensíveis via Prisma Client Extension (**LGPD-05**).
* [ ] Minimização de PII nos endpoints de coleta (`/visitas`, `/medicoes`) e opção padrão de `idade_anos` no lugar de `nascimento` completo na exportação (**LGPD-01**, **LGPD-06**).

### Fase 3 — Governança e Ciclo de Vida (Requer Novas Telas/Fluxos no Frontend)
* [ ] Gestão formal de TCLE (`tcleVersao`, `tcleAceitoEm`, `tcleRevogadoEm`) na triagem pública e na participação do estudo (**LGPD-03**).
* [ ] Job automatizado de expurgo de `CandidatoEstudo` recusados/inativos após janela de retenção (**LGPD-07**).
* [ ] Rotina administrativa de anonimização irreversível pós-guarda regulatória para estudos `ARQUIVADO` (**LGPD-07**).
