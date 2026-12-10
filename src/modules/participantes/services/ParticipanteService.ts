import { Papel } from '@prisma/client';
import { atualizarParticipanteSchema, CriarParticipanteInput } from './../schemas/participante.schema';
import ParticipanteRepository from '../repositories/ParticipanteRepository';
import { AppError } from '../../../errors/app-error';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import ParticipacaoEstudoRepository from '../../participacao_estudo/repositories/ParticipacaoEstudoRepository';
import PermissaoEstudoRepository from '../../permissao_estudos/repositories/PermissaoEstudoRepository';
import UsuarioRepository from '../../usuarios/repositories/UsuarioRepository';
import auditService from '../../auditoria/AuditService';

const WRITE_PARTICIPANT_ROLES = new Set<Papel>([
  Papel.owner,
  Papel.study_admin,
  Papel.collector,
  Papel.interventionist,
]);

class ParticipanteService extends BaseService {
  private participanteRepository = new ParticipanteRepository();
  private participacaoEstudoRepository = new ParticipacaoEstudoRepository();
  private permissaoEstudoRepository = new PermissaoEstudoRepository();
  private usuarioRepository = new UsuarioRepository();

  private async getUserScope(userId: number) {
    const usuario = await this.usuarioRepository.findById(userId);
    if (!usuario || usuario.deletedAt !== null) {
      throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
    }

    if (usuario.isAdmin) {
      return {
        isAdmin: true,
        canWriteParticipants: true,
        viewableStudyIds: [] as number[],
        writableStudyIds: [] as number[],
      };
    }

    const permissoes = await this.permissaoEstudoRepository.findAllByUsuario(userId);
    const viewableStudyIds = permissoes.map((p) => p.estudoId);
    const writableStudyIds = permissoes
      .filter((p) => WRITE_PARTICIPANT_ROLES.has(p.papel))
      .map((p) => p.estudoId);

    const canWriteParticipants = usuario.canCreateStudy || writableStudyIds.length > 0;

    return {
      isAdmin: false,
      canWriteParticipants,
      viewableStudyIds,
      writableStudyIds,
    };
  }

  private async ensureCanWriteGlobalParticipant(userId: number) {
    const scope = await this.getUserScope(userId);
    if (!scope.canWriteParticipants) {
      throw new AppError(
        'FORBIDDEN',
        'Você não tem permissão para gerenciar participantes.',
        HttpStatus.FORBIDDEN
      );
    }
    return scope;
  }

  async create(data: CriarParticipanteInput, userId: number) {
    await this.ensureCanWriteGlobalParticipant(userId);

    if (data.nascimento > new Date()) {
      throw new AppError(
        'INVALID_BIRTH_DATE',
        'A data de nascimento não pode ser futura.',
        HttpStatus.BAD_REQUEST
      );
    }

    const criado = await this.participanteRepository.create(data);
    await auditService.registrar({
      estudoId: null,
      usuarioId: userId,
      acao: 'PARTICIPANT_CREATED',
      entidade: 'Participante',
      entidadeId: criado.id,
      metadados: { participanteId: criado.id },
    });
    return criado;
  }

  async listar(userId: number) {
    const scope = await this.getUserScope(userId);
    if (scope.isAdmin) {
      return this.participanteRepository.findAll();
    }

    if (!scope.canWriteParticipants) {
      throw new AppError(
        'FORBIDDEN',
        'Você não possui permissão para consultar o cadastro civil de participantes.',
        HttpStatus.FORBIDDEN
      );
    }

    return this.participanteRepository.findAllScoped(
      scope.writableStudyIds,
      scope.canWriteParticipants
    );
  }

  async getById(participanteId: number, userId: number, ip?: string) {
    const scope = await this.getUserScope(userId);

    if (!scope.isAdmin && !scope.canWriteParticipants) {
      throw new AppError(
        'FORBIDDEN',
        'Você não possui permissão para consultar o cadastro civil de participantes.',
        HttpStatus.FORBIDDEN
      );
    }

    const participante = scope.isAdmin
      ? await this.participanteRepository.findById(participanteId)
      : await this.participanteRepository.findByIdScoped(
          participanteId,
          scope.writableStudyIds,
          scope.canWriteParticipants
        );

    if (!participante) {
      throw new AppError('PARTICIPANT_NOT_FOUND', 'Participante não encontrado.', HttpStatus.NOT_FOUND);
    }

    await auditService.registrar({
      estudoId: null,
      usuarioId: userId,
      acao: 'PARTICIPANT_PII_READ',
      entidade: 'Participante',
      entidadeId: participanteId,
      ip: ip ?? null,
      metadados: { participanteId },
    });

    return participante;
  }

  async atualizar(participanteId: number, data: atualizarParticipanteSchema, userId: number) {
    const scope = await this.ensureCanWriteGlobalParticipant(userId);

    const participante = await this.participanteRepository.findById(participanteId);
    if (!participante) {
      throw new AppError('PARTICIPANT_NOT_FOUND', 'Participante não encontrado.', HttpStatus.NOT_FOUND);
    }

    if (!scope.isAdmin) {
      const studyIds = await this.participanteRepository.getActiveStudyIds(participanteId);
      if (
        studyIds.length > 0 &&
        !studyIds.some((id) => scope.writableStudyIds.includes(id))
      ) {
        throw new AppError(
          'FORBIDDEN',
          'Você não tem permissão para editar dados de participante vinculado apenas a outros estudos.',
          HttpStatus.FORBIDDEN
        );
      }
    }

    if (data.nascimento && data.nascimento > new Date()) {
      throw new AppError(
        'INVALID_BIRTH_DATE',
        'A data de nascimento não pode ser futura.',
        HttpStatus.BAD_REQUEST
      );
    }

    const atualizado = await this.participanteRepository.update(participanteId, data);
    await auditService.registrar({
      estudoId: null,
      usuarioId: userId,
      acao: 'PARTICIPANT_UPDATED',
      entidade: 'Participante',
      entidadeId: participanteId,
      metadados: { participanteId, camposAlterados: Object.keys(data) },
    });
    return atualizado;
  }

  async deletar(participanteId: number, userId: number) {
    const scope = await this.ensureCanWriteGlobalParticipant(userId);

    const participante = await this.participanteRepository.findById(participanteId);
    if (!participante) {
      throw new AppError('PARTICIPANT_NOT_FOUND', 'Participante não encontrado.', HttpStatus.NOT_FOUND);
    }

    const possuiParticipacoes = await this.participacaoEstudoRepository.existePorParticipante(participanteId);

    if (possuiParticipacoes) {
      throw new AppError(
        'PARTICIPANTE_HAS_STUDIES',
        'Não é possível excluir um participante vinculado a estudos.',
        HttpStatus.CONFLICT
      );
    }

    if (!scope.isAdmin) {
      const hasOutside = await this.participanteRepository.hasParticipationsOutsideStudies(
        participanteId,
        scope.writableStudyIds
      );
      if (hasOutside) {
        throw new AppError(
          'FORBIDDEN',
          'Você não tem permissão para excluir um participante com histórico em outros estudos.',
          HttpStatus.FORBIDDEN
        );
      }
    }

    const deletado = await this.participanteRepository.softDelete(participanteId);
    await auditService.registrar({
      estudoId: null,
      usuarioId: userId,
      acao: 'PARTICIPANT_DELETED',
      entidade: 'Participante',
      entidadeId: participanteId,
      metadados: { participanteId },
    });
    return deletado;
  }

  async buscarExcluidos(userId: number) {
    const scope = await this.ensureCanWriteGlobalParticipant(userId);
    if (scope.isAdmin) {
      return this.participanteRepository.findAllExcluidos();
    }

    return this.participanteRepository.findAllExcluidosScoped(scope.writableStudyIds);
  }

  async restaurar(participanteId: number, userId: number) {
    const scope = await this.ensureCanWriteGlobalParticipant(userId);

    const participante = await this.participanteRepository.findByIdIncludingDeleted(participanteId);
    if (!participante) {
      throw new AppError('PARTICIPANT_NOT_FOUND', 'Participante não encontrado.', HttpStatus.NOT_FOUND);
    }

    if (!scope.isAdmin) {
      const hasOutside = await this.participanteRepository.hasParticipationsOutsideStudies(
        participanteId,
        scope.writableStudyIds
      );
      if (hasOutside) {
        throw new AppError(
          'FORBIDDEN',
          'Você não tem permissão para restaurar participante com histórico em outros estudos.',
          HttpStatus.FORBIDDEN
        );
      }
    }

    if (participante.deletedAt === null) {
      throw new AppError(
        'PARTICIPANT_ALREADY_ACTIVE',
        'Este participante já está ativo.',
        HttpStatus.CONFLICT
      );
    }

    const restaurado = await this.participanteRepository.restaura(participanteId);
    await auditService.registrar({
      estudoId: null,
      usuarioId: userId,
      acao: 'PARTICIPANT_RESTORED',
      entidade: 'Participante',
      entidadeId: participanteId,
      metadados: { participanteId },
    });
    return restaurado;
  }
}

export default ParticipanteService;
