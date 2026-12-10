import StudyAuthorization from '../../authorization/StudyAuthorization';
import prisma, { type AppPrismaClientOrTx } from '../../config/prisma';
import { AppError } from '../../errors/app-error';
import { HttpStatus } from '../../utils/http-status';
import {
  type AuditChainVerificationResult,
  computeAuditEntryHash,
  hashAuditIp,
  sanitizeAuditMetadata,
  verifyAuditChain,
} from './AuditHashChain';
import AuditRepository from './AuditRepository';

export type RegistrarAuditInput = {
  estudoId?: number | null | undefined;
  usuarioId?: number | null | undefined;
  usuarioPapel?: string | null | undefined;
  acao: string;
  entidade: string;
  entidadeId?: number | null | undefined;
  metadados?: Record<string, unknown> | null | undefined;
  ip?: string | null | undefined;
  client?: AppPrismaClientOrTx | undefined;
};

const scopeLocks = new Map<string, Promise<void>>();

async function withScopeLock<T>(scopeKey: string, fn: () => Promise<T>): Promise<T> {
  const previous = scopeLocks.get(scopeKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  scopeLocks.set(scopeKey, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (scopeLocks.get(scopeKey) === chained) {
      scopeLocks.delete(scopeKey);
    }
  }
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

class AuditService {
  private auditRepository = new AuditRepository();
  private studyAuthorization = new StudyAuthorization();

  async registrar(input: RegistrarAuditInput) {
    const estudoId = input.estudoId ?? null;
    const usuarioId = input.usuarioId ?? null;
    const entidadeId = input.entidadeId ?? null;
    const scopeKey = estudoId === null ? 'global' : `study:${estudoId}`;
    const client = input.client ?? prisma;

    const metadadosSanitizados = sanitizeAuditMetadata(input.metadados);
    const ipHash = hashAuditIp(input.ip);

    let usuarioPapel = input.usuarioPapel ?? null;
    if (usuarioPapel === null && usuarioId !== null) {
      const usuario = await client.usuario.findUnique({
        where: { id: usuarioId },
        select: { isAdmin: true },
      });
      if (usuario?.isAdmin) {
        usuarioPapel = 'admin';
      } else if (estudoId !== null) {
        const perm = await client.permissaoEstudo.findFirst({
          where: { estudoId, usuarioId, deletedAt: null },
          select: { papel: true },
        });
        usuarioPapel = perm?.papel ?? null;
      }
    }

    return withScopeLock(scopeKey, async () => {
      const createdAt = new Date(Date.now());
      const previousHash = await this.auditRepository.findLastEntryHash(estudoId, client);
      const entryHash = computeAuditEntryHash({
        estudoId,
        usuarioId,
        usuarioPapel,
        acao: input.acao,
        entidade: input.entidade,
        entidadeId,
        metadados: metadadosSanitizados ?? null,
        ipHash,
        previousHash,
        createdAt,
      });

      return this.auditRepository.create(
        {
          estudoId,
          usuarioId,
          usuarioPapel,
          acao: input.acao,
          entidade: input.entidade,
          entidadeId,
          metadados: metadadosSanitizados,
          ipHash,
          previousHash,
          entryHash,
          createdAt,
        },
        client
      );
    });
  }

  async verificarIntegridade(estudoId: number): Promise<AuditChainVerificationResult> {
    const entries = await this.auditRepository.findAllByStudy(estudoId);
    return verifyAuditChain(entries);
  }

  async listarEventos(
    userId: number,
    estudoId: number,
    params: { page?: number | undefined; limit?: number | undefined; acao?: string | undefined }
  ) {
    await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canManageStudy(userId, estudoId);

    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 25));

    return this.auditRepository.findPaginatedByStudy(estudoId, {
      page,
      limit,
      acao: params.acao,
    });
  }

  async gerarRelatorioIntegridade(userId: number, estudoId: number) {
    await this.studyAuthorization.estudoExiste(estudoId);
    await this.studyAuthorization.canManageStudy(userId, estudoId);

    const [allLogs, snapshot] = await Promise.all([
      this.auditRepository.findAllByStudy(estudoId),
      this.auditRepository.getStudyAuditSnapshot(estudoId),
    ]);

    if (!snapshot.estudo) {
      throw new AppError('STUDY_NOT_FOUND', 'Estudo não encontrado.', HttpStatus.NOT_FOUND);
    }

    const integridadeLog = verifyAuditChain(allLogs);

    const ultimaColetaCandidates = [snapshot.ultimaMedicaoEm, snapshot.ultimaVisitaEm].filter(
      (d): d is Date => d instanceof Date
    );
    const ultimaColetaEm =
      ultimaColetaCandidates.length > 0
        ? new Date(Math.max(...ultimaColetaCandidates.map((d) => d.getTime())))
        : null;

    const revelacaoEm = snapshot.estudo.cegamentoQuebradoEm;
    const coletaAnteriorARevelacao =
      !revelacaoEm || !ultimaColetaEm || ultimaColetaEm.getTime() <= revelacaoEm.getTime();

    const historicoPermissoes = allLogs
      .filter(
        (l) =>
          l.acao === 'PERMISSION_GRANTED' ||
          l.acao === 'PERMISSION_UPDATED' ||
          l.acao === 'PERMISSION_REVOKED'
      )
      .map((l) => {
        const meta = asRecord(l.metadados);
        return {
          id: l.id,
          data: l.createdAt,
          acao: l.acao,
          atorId: l.usuarioId,
          atorPapel: l.usuarioPapel,
          usuarioAlvoId: typeof meta.usuarioAlvoId === 'number' ? meta.usuarioAlvoId : null,
          papelAnterior: typeof meta.papelAnterior === 'string' ? meta.papelAnterior : null,
          papelNovo: typeof meta.papelNovo === 'string' ? meta.papelNovo : null,
        };
      });

    const transicoesStatus = allLogs
      .filter((l) => l.acao === 'STUDY_STATUS_CHANGED')
      .map((l) => {
        const meta = asRecord(l.metadados);
        return {
          id: l.id,
          data: l.createdAt,
          usuarioId: l.usuarioId,
          de: typeof meta.de === 'string' ? meta.de : null,
          para: typeof meta.para === 'string' ? meta.para : null,
        };
      });

    // Detecta se algum usuário alternou entre collector e interventionist com estudo cego ativo
    let conflitoPapeisDetectado = false;
    if (snapshot.estudo.estudoCego) {
      const emAndamentoLog = transicoesStatus.find((t) => t.para === 'EM_ANDAMENTO');
      const inicioAtivo = emAndamentoLog?.data ?? null;
      const papeisDuranteAtivo = new Map<number, Set<string>>();

      for (const perm of historicoPermissoes) {
        if (!perm.usuarioAlvoId || !perm.papelNovo) continue;
        const dentroJanelaAtiva =
          inicioAtivo !== null &&
          perm.data >= inicioAtivo &&
          (!revelacaoEm || perm.data <= revelacaoEm);
        if (!dentroJanelaAtiva) continue;

        const set = papeisDuranteAtivo.get(perm.usuarioAlvoId) ?? new Set<string>();
        if (perm.papelAnterior) set.add(perm.papelAnterior);
        set.add(perm.papelNovo);
        papeisDuranteAtivo.set(perm.usuarioAlvoId, set);
      }

      for (const papeis of papeisDuranteAtivo.values()) {
        if (papeis.has('collector') && papeis.has('interventionist')) {
          conflitoPapeisDetectado = true;
          break;
        }
      }
    }

    const exportacoes = allLogs
      .filter((l) => l.acao === 'EXPORT_DATASET')
      .reverse()
      .map((l) => {
        const meta = asRecord(l.metadados);
        return {
          id: l.id,
          data: l.createdAt,
          usuarioId: l.usuarioId,
          usuarioPapel: l.usuarioPapel,
          formato: typeof meta.formato === 'string' ? meta.formato : null,
          layout: typeof meta.layout === 'string' ? meta.layout : null,
          incluirParticipantes: Boolean(meta.incluirParticipantes),
          incluirDataNascimento: Boolean(meta.incluirDataNascimento),
          incluirGrupo: Boolean(meta.incluirGrupo),
          linhas: typeof meta.linhas === 'number' ? meta.linhas : null,
          sha256: typeof meta.sha256 === 'string' ? meta.sha256 : null,
        };
      });

    return {
      geradoEm: new Date().toISOString(),
      versaoRelatorio: '1.0',
      estudo: snapshot.estudo,
      integridadeLog,
      integridadeCegamento: {
        estudoCego: snapshot.estudo.estudoCego,
        revelacaoFinalEm: revelacaoEm,
        ultimaColetaEm,
        coletaAnteriorARevelacao,
        quebrasEmergenciais: {
          total: snapshot.quebrasEmergenciais.length,
          registros: snapshot.quebrasEmergenciais.map((q) => ({
            participacaoCodigo: q.participacaoEstudo.codigo,
            quebradoEm: q.quebradoEm,
            motivoQuebra: q.motivoQuebra,
          })),
        },
        conflitoPapeisDetectado,
        permissoesAtuais: snapshot.permissoesAtuais,
        historicoPermissoes,
        transicoesStatus,
      },
      conformidadeLgpd: {
        criptografiaEmRepouso: {
          ativa: true,
          algoritmo: 'AES-256-GCM',
          versaoChave: (process.env.PII_KEY_VERSION || 'v1').trim() || 'v1',
        },
        totalParticipacoesAtivas: snapshot.totalParticipacoesAtivas,
        exportacoes,
        tcle: {
          totalParticipacoes: snapshot.totalParticipacoesAtivas,
          comAceiteTcle: snapshot.comAceiteTcle,
          pendentesTcle: Math.max(
            0,
            snapshot.totalParticipacoesAtivas - snapshot.comAceiteTcle - snapshot.revogadosTcle
          ),
          revogadosTcle: snapshot.revogadosTcle,
        },
        anonimizacao: {
          anonimizado: Boolean(snapshot.estudo.anonimizadoEm),
          anonimizadoEm: snapshot.estudo.anonimizadoEm,
        },
        consort: {
          inscritos: snapshot.estudo.consortInscritos,
          aprovados: snapshot.estudo.consortAprovados,
          recusados: snapshot.estudo.consortRecusados,
          expurgados: snapshot.estudo.consortExpurgados,
          ultimoExpurgoEm: snapshot.estudo.ultimoExpurgoEm,
        },
      },
    };
  }
}

export default new AuditService();
