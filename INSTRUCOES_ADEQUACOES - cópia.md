# Instruções de Execução — Adequações LGPD (Fases 2 e 3) — Multi-Repo BioRehab

> **Objetivo deste documento:** Orientar o agente em uma nova sessão com **Backend e Frontend no mesmo workspace** para planejar e executar as **Fases 2 e 3** descritas em `backend-biorehab/adequações.md` com segurança, sem quebrar regras de negócio nem contratos entre API e interface.

---

## 1. Estrutura do Workspace e Regras de Git

Os dois projetos são **repositórios Git independentes no GitHub**, agrupados apenas localmente para leitura/edição sincronizada:

```text
biorehab/                    (pasta organizadora — SEM .git)
├── backend-biorehab/        (.git próprio — API Node/Express/Prisma/MySQL)
└── frontend-biorehab/       (.git próprio — Interface Web)
```

* **NUNCA** inicialize `git init` na pasta raiz `biorehab/`.
* Execute todos os comandos `git`, `npm`, `npx` e `pnpm` dentro da respectiva subpasta (`backend-biorehab/` ou `frontend-biorehab/`).
* Antes de iniciar alterações de código, crie branches dedicadas e sincronizadas em ambos os repositórios:
  * Fase 2: `feat/lgpd-fase-2`
  * Fase 3: `feat/lgpd-fase-3`

---

## 2. Estado Atual Consolidado

* **Fase 1 (AppSec / Quick Wins):** **Concluída e commitada** na `main` do `backend-biorehab` (`7e17b79` e `203524c`).
  * RBAC/escopo de participantes, proteção de cegamento, máquina de estados de status, imutabilidade pós-coleta, hardening do `expr-eval`, sanitização CSV/XLSX, validação de `respostasTriagem`, limites de upload/importação, `helmet`, `cors` via `CORS_ORIGINS`, `express-rate-limit`, hardening de JWT/login e logs sanitizados.
  * `prisma/schema.prisma` permanece intacto até este momento.
* **Pendências operacionais de produção a incluir na Fase 2 (Onda 2A):**
  * Configurar `app.set('trust proxy', 1)` (condicional via env `TRUST_PROXY`) no `src/server.ts` para evitar `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` no `express-rate-limit` atrás de proxy reverso.
  * Adicionar scripts `build` e `start` no `package.json` do backend.
* **Referência técnica completa:** Leia `backend-biorehab/adequações.md` (seções 1, 3 e 4) para o mapa de dados sensíveis e tabela de gaps da LGPD (`LGPD-01` a `LGPD-08`).

---

## 3. Regras Inegociáveis (Regra de Ouro)

1. **NÃO altere regras de negócio científicas:** cálculos de fórmulas, fluxos de coleta, cegamento (`estudoCego`, quebra emergencial, revelação final) e estrutura de variáveis/visitas devem permanecer íntegros.
2. **Estratégia Expand → Update → Contract:** nunca remova ou altere um campo/payload no backend sem antes verificar e atualizar todos os consumidores no `frontend-biorehab`.
3. **Nenhuma migration sem validação prévia:** antes de modificar `backend-biorehab/prisma/schema.prisma`, alinhe as decisões do **Passo 0** com o usuário e apresente o plano completo.
4. **Validação obrigatória a cada etapa:**
   * Backend: `npx tsc --noEmit` (e testes automatizados assim que adicionados).
   * Frontend: `pnpm test` e `pnpm build` (ou scripts equivalentes do `frontend-biorehab/package.json`).

---

## 4. Roteiro Obrigatório de Trabalho

### Passo 0 — Alinhamento de Decisões de Negócio/LGPD (Perguntar ao usuário antes de codar)
Antes de gerar migrations, confirme com o usuário (pode usar `/grill-me`):
1. **Pseudonimização na coleta (`LGPD-01`):** nas telas de Visitas e Medições, `collector` e `viewer` devem operar exclusivamente pelo `codigo` (`DCJ-001`) ou precisam visualizar o `nome` civil?
2. **Buscas sobre campos criptografados (`LGPD-05`):** quais campos (`nome`, `telefone`, `email`) exigem busca no servidor (para definir *blind indexes* `HMAC-SHA256`) versus filtro apenas no frontend?
3. **Modelo de TCLE (`LGPD-03`):** o TCLE será controlado apenas por `tcleVersao`, `tcleAceitoEm` e `tcleRevogadoEm`, ou cada estudo também armazenará o texto/link do termo para exibição na triagem pública?
4. **Retenção e Anonimização (`LGPD-07`):** qual a janela (em dias) para expurgo de `CandidatoEstudo` com status `RECUSADO`/`PENDENTE` inativo, e quem (`isAdmin` apenas, ou `isAdmin` + `owner`) pode acionar a anonimização irreversível de um estudo `ARQUIVADO`?

---

### Passo 1 — Auditoria Somente Leitura no Frontend (`frontend-biorehab/`)
Inspecione o repositório do frontend sem editar arquivos e mapeie:
1. Onde `participante.nome`, `participante.telefone` e `participante.nascimento` são renderizados a partir de respostas de `/participacoes/:id/visitas` e `/visitas/:id/medicoes`.
2. Como a busca/listagem de participantes e candidatos funciona (filtro local em memória vs query params enviados à API).
3. Quais papéis veem o botão/aba de Exportação e qual payload exato é enviado para `POST /api/estudos/:estudoId/exportar`.
4. Como funciona a página pública de triagem (`/recrutamento/:tokenPublico`) e a visualização de estudos `ARQUIVADO`.

---

### Passo 2 — Execução da Fase 2 (Adequação Arquitetural LGPD)

#### Onda 2A — Backend Aditivo (Zero Breaking Change no Frontend)
* [ ] Criar rede mínima de testes de contrato/integração no `backend-biorehab` para os fluxos críticos (auth, cegamento, coleta, exportação, recrutamento).
* [ ] Adicionar tabela append-only `AuditLog` no Prisma (`LGPD-04`) registrando sem PII: exportações, quebras de cegamento, revelação final, leituras de identidade civil, conversões de candidatos e mutações/exclusões clínicas.
* [ ] Adicionar `createdById Int?` (`onDelete: SetNull`) em `Visita`, `Medicao` e `RegistroIntervencao`, mantendo os campos textuais atuais preenchidos (`LGPD-08`).
* [ ] Implementar criptografia autenticada `AES-256-GCM` transparente via Prisma Client Extension para campos civis sensíveis (`Participante.nome`, `Participante.telefone`, `CandidatoEstudo.nome`, `CandidatoEstudo.telefone`, `CandidatoEstudo.email`, `CandidatoEstudo.notasContato`), com versionamento de chave (`keyVersion`), *blind index* onde necessário e script idempotente de migração dos registros existentes (`LGPD-05`).
* [ ] Adicionar configuração condicional de `trust proxy` no `server.ts` e scripts `build`/`start` no `package.json`.

#### Onda 2B — Contrato Sincronizado (Backend + Frontend)
* [ ] **Exportação (`LGPD-06`):** oferecer exportação de `idade_anos` (calculada na visita/baseline) como padrão no lugar de `nascimento` exato, ajustar controle de acesso conforme papel definido e atualizar a tela de Exportação no `frontend-biorehab`.
* [ ] **Minimização em Rotas Clínicas (`LGPD-01`):** atualizar telas de Visitas/Medições no `frontend-biorehab` para usar `participacaoEstudo.codigo` conforme definido no Passo 0 e remover PII civil excedente das queries de `VisitaRepository` e `MedicaoRepository`.
* [ ] Atualizar documentação OpenAPI (`src/openapi/`) refletindo todas as mudanças.

---

### Passo 3 — Execução da Fase 3 (Governança e Ciclo de Vida)
* [ ] **Gestão de TCLE (`LGPD-03`):**
  * Backend: campos de TCLE em `Estudo`/`FormularioRecrutamento`, `CandidatoEstudo` e `ParticipacaoEstudo`, aceite obrigatório na triagem pública e endpoint de revogação de consentimento que bloqueia novas coletas para a participação.
  * Frontend: aceite do TCLE no formulário público e controle de status/revogação de TCLE na gestão do participante no estudo.
* [ ] **Retenção e Expurgo de Triagem (`LGPD-07`):**
  * Backend: rotina/job de expurgo definitivo (`hard delete`) de `CandidatoEstudo` recusados/inativos após o prazo definido, preservando contadores agregados para o fluxograma CONSORT do estudo.
* [ ] **Anonimização Irreversível Pós-Guarda (`LGPD-07`):**
  * Backend: endpoint administrativo para desidentificar definitivamente estudos `ARQUIVADO` (congelando idade calculada nas visitas e removendo o vínculo civil/registros órfãos em `Participante`), com registro em `AuditLog`.
  * Frontend: fluxo de confirmação explícita na tela do estudo arquivado e tratamento visual seguro para participações anonimizadas.

---

## 5. Prompt Pronto para Iniciar na Nova Sessão (dentro de `biorehab/`)

> *"Leia `backend-biorehab/INSTRUCOES_ADEQUACOES.md` e `backend-biorehab/adequações.md`. Antes de alterar qualquer código ou `schema.prisma`, faça primeiro o **Passo 1** (auditoria somente leitura em `frontend-biorehab/`) e depois me faça as perguntas do **Passo 0** para fecharmos o plano da Fase 2."*
