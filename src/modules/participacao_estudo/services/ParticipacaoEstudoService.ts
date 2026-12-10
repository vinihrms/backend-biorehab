import {
    AceitarTcleInput,
    CriarParticipacaoInput,
    RevogarTcleInput,
} from './../schemas/participacao_estudo.schema';
import { StatusEstudo } from '@prisma/client';
import { AppError } from '../../../errors/app-error';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import ParticipacaoEstudoRepository from '../repositories/ParticipacaoEstudoRepository';
import EstudoRepository from '../../estudos/repositories/EstudoRepository';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import ParticipanteRepository from '../../participantes/repositories/ParticipanteRepository';
import VisitaRepository from '../../visitas/repositories/VisitaRepository';
import StudyStatusValidation from '../../../validation/StudyStatusValidation';
import { sanitizeParticipantByRole } from '../../../utils/participant-privacy';
import auditService from '../../auditoria/AuditService';
class ParticipacaoEstudoService extends BaseService {
    private participacaoEstudoRepository = new ParticipacaoEstudoRepository();
    private estudoRepository = new EstudoRepository();
    private studyAuthorization = new StudyAuthorization();
    private participanteRepository = new ParticipanteRepository();
    private visitaRepository = new VisitaRepository();
    private validacaoStatus = StudyStatusValidation;
    async estudoExiste(estudoId: number) {
        const estudo = await this.estudoRepository.findById(estudoId);
        if (!estudo) {
            throw new AppError('STUDY_NOT_FOUND', 'Estudo não encontrado.', HttpStatus.NOT_FOUND);
        }
        return estudo;
    }

    private async gerarCodigo(estudoId: number, sigla: string): Promise<string> {
        const ultimaParticipacao =
            await this.participacaoEstudoRepository.buscarUltimaParticipacao(estudoId);

        const codigo = ultimaParticipacao?.codigo;

        if (!codigo) {
            return `${sigla}-001`;
        }

        const partes = codigo.split("-");

        if (partes.length !== 2) {
            throw new Error("Código do participante inválido.");
        }

        const numeroAtual = parseInt(partes[1]!, 10);

        const proximoNumero = numeroAtual + 1;

        return `${sigla}-${proximoNumero.toString().padStart(3, "0")}`;
    }

    async listar(usuarioId: number, estudoId: number) {
        await this.estudoExiste(estudoId);
        const access = await this.studyAuthorization.canView(usuarioId, estudoId);

        const participantes = await this.participacaoEstudoRepository.listaPorEstudo(estudoId);

        return participantes.map((p) => ({
            ...p,
            participante: p.participante
                ? sanitizeParticipantByRole(p.participante, access.papel, access.usuario.isAdmin)
                : null,
        }));
    }


    async listarPorEstudoEParticipanteId(usuarioId: number, estudoId: number, participanteId: number) {
        await this.estudoExiste(estudoId);
        const access = await this.studyAuthorization.canView(usuarioId, estudoId);
        const participanteExiste = await this.participanteRepository.existsById(participanteId);

        if (!participanteExiste) {
            throw new AppError(
                'PARTICIPANTE_NOT_FOUND',
                'Participante não existe ou não está vinculado a este estudo.',
                HttpStatus.NOT_FOUND
            );
        }

        const participacao =
            await this.participacaoEstudoRepository.buscaParticipacao(
                estudoId,
                participanteId
            );

        if (!participacao) {
            throw new AppError(
                "PARTICIPACAO_NOT_FOUND",
                "Participante não está vinculado a este estudo.",
                HttpStatus.NOT_FOUND
            );
        }

        return {
            ...participacao,
            participante: participacao.participante
                ? sanitizeParticipantByRole(participacao.participante, access.papel, access.usuario.isAdmin)
                : null,
        };
    }

    async listarPorEstudoEParticipacaoId(usuarioId: number, estudoId: number, participacaoId: number) {
        await this.estudoExiste(estudoId);
        const access = await this.studyAuthorization.canView(usuarioId, estudoId);

        const participacao =
            await this.participacaoEstudoRepository.buscaParticipacaoPorEstudoEId(
                estudoId,
                participacaoId
            );

        if (!participacao) {
            throw new AppError(
                'PARTICIPACAO_NOT_FOUND',
                'Participação não encontrada neste estudo.',
                HttpStatus.NOT_FOUND
            );
        }

        return {
            ...participacao,
            participante: participacao.participante
                ? sanitizeParticipantByRole(participacao.participante, access.papel, access.usuario.isAdmin)
                : null,
        };
    }

    async vincularAoEstudo(usuarioId: number, estudoId: number, dadosValidados: CriarParticipacaoInput) {
        const estudo = await this.estudoExiste(estudoId);
        await this.studyAuthorization.canLinkParticipant(usuarioId, estudoId);

        await this.validacaoStatus.canCollectData(estudo);

        const codigo = await this.gerarCodigo(estudo.id, estudo.sigla);

        const participacao = await this.participacaoEstudoRepository.buscaParticipacao(estudo.id, dadosValidados.participanteId);
        if (participacao) {
            throw new AppError(
                'PARTICIPACAO_ALREADY_EXISTS',
                'Participante já está vinculado a este estudo.',
                HttpStatus.CONFLICT
            );
        }

        const participacaoEstudo = await this.participacaoEstudoRepository.vincularAoEstudo(estudoId, dadosValidados, codigo);

        return participacaoEstudo;
    }

    async desvincularAoEstudo(usuarioId: number, estudoId: number, participanteId: number) {
        const estudo = await this.estudoExiste(estudoId);
        await this.studyAuthorization.canLinkParticipant(usuarioId, estudoId);
       
        await this.validacaoStatus.canCollectData(estudo);

        const participacao = await this.participacaoEstudoRepository.buscarPorIdCom(
            estudoId,
            participanteId
        );

        if (!participacao) {
            throw new AppError(
                'PARTICIPACAO_NOT_FOUND',
                'Participante não está vinculado a este estudo.',
                HttpStatus.NOT_FOUND
            );
        }

        if (participacao.deletedAt !== null) {
            throw new AppError(
                'PARTICIPACAO_ALREADY_DELETED',
                'Esta participação já foi removida.',
                HttpStatus.CONFLICT
            );
        }

        // não remove partipante do estudo que já tem visita

        const possuiVisitas = await this.visitaRepository.existePorParticipacao(participacao.id);

        if (possuiVisitas) {
            throw new AppError(
                'PARTICIPACAO_HAS_VISITS',
                'Não é possível remover a participação, pois existem visitas cadastradas.',
                HttpStatus.CONFLICT
            );
        }

        return this.participacaoEstudoRepository.apagar(participacao.id);
    }


    async listarExcluidos(usuarioId: number, estudoId: number) {
        await this.estudoExiste(estudoId);
        const access = await this.studyAuthorization.canView(usuarioId, estudoId);

        const participantes = await this.participacaoEstudoRepository.listarExcluidos(estudoId);

        return participantes.map((p) => ({
            ...p,
            participante: p.participante
                ? sanitizeParticipantByRole(p.participante, access.papel, access.usuario.isAdmin)
                : null,
        }));
    }

    async restaurar(userId: number, estudoId: number, participanteId: number) {
        const estudo = await this.studyAuthorization.estudoExiste(estudoId);
        await this.studyAuthorization.canLinkParticipant(userId, estudoId);
        await this.validacaoStatus.canCollectData(estudo);
        const participacao = await this.participacaoEstudoRepository.buscarPorIdCom(estudoId, participanteId);

        if (!participacao) {
            throw new AppError(
                "PARTICIPACAO_NOT_FOUND",
                "Participação não encontrada.",
                HttpStatus.NOT_FOUND
            );
        }

        if (participacao.deletedAt === null) {
            throw new AppError(
                'PARTICIPACAO_ALREADY_ACTIVE',
                'Este participação já está ativa.',
                HttpStatus.CONFLICT
            );
        }

        return this.participacaoEstudoRepository.restaura(participacao.id);

    }

    async aceitarTcle(
        usuarioId: number,
        estudoId: number,
        participanteId: number,
        data: AceitarTcleInput
    ) {
        const estudo = await this.estudoExiste(estudoId);
        const access = await this.studyAuthorization.canLinkParticipant(usuarioId, estudoId);
        await this.validacaoStatus.canCollectData(estudo);

        const participacao = await this.participacaoEstudoRepository.buscaParticipacao(
            estudoId,
            participanteId
        );
        if (!participacao) {
            throw new AppError(
                'PARTICIPACAO_NOT_FOUND',
                'Participante não está vinculado a este estudo.',
                HttpStatus.NOT_FOUND
            );
        }

        if (participacao.tcleRevogadoEm !== null) {
            throw new AppError(
                'CONSENT_REVOKED',
                'O TCLE deste participante foi revogado; não é possível registrar novo aceite.',
                HttpStatus.CONFLICT
            );
        }

        const atualizada = await this.participacaoEstudoRepository.registrarAceiteTcle(
            participacao.id,
            data.tcleVersao,
            data.tcleAceitoEm ?? new Date()
        );

        await auditService.registrar({
            estudoId,
            usuarioId,
            acao: 'TCLE_ACCEPTED',
            entidade: 'ParticipacaoEstudo',
            entidadeId: participacao.id,
            metadados: {
                participacaoCodigo: participacao.codigo,
                tcleVersao: data.tcleVersao,
            },
        });

        return {
            ...atualizada,
            participante: atualizada.participante
                ? sanitizeParticipantByRole(atualizada.participante, access.papel, access.usuario.isAdmin)
                : null,
        };
    }

    async revogarTcle(
        usuarioId: number,
        estudoId: number,
        participanteId: number,
        data: RevogarTcleInput
    ) {
        const estudo = await this.estudoExiste(estudoId);
        const access = await this.studyAuthorization.canLinkParticipant(usuarioId, estudoId);

        if (estudo.status === StatusEstudo.ARQUIVADO) {
            throw new AppError(
                'STUDY_ARCHIVED',
                'Não é possível registrar revogação de TCLE em estudo arquivado.',
                HttpStatus.CONFLICT
            );
        }

        const participacao = await this.participacaoEstudoRepository.buscaParticipacao(
            estudoId,
            participanteId
        );
        if (!participacao) {
            throw new AppError(
                'PARTICIPACAO_NOT_FOUND',
                'Participante não está vinculado a este estudo.',
                HttpStatus.NOT_FOUND
            );
        }

        if (participacao.tcleRevogadoEm !== null) {
            throw new AppError(
                'CONSENT_ALREADY_REVOKED',
                'O consentimento (TCLE) deste participante já foi revogado.',
                HttpStatus.CONFLICT
            );
        }

        const atualizada = await this.participacaoEstudoRepository.revogarTcle(
            participacao.id,
            usuarioId,
            data.motivo
        );

        await auditService.registrar({
            estudoId,
            usuarioId,
            acao: 'TCLE_REVOKED',
            entidade: 'ParticipacaoEstudo',
            entidadeId: participacao.id,
            metadados: {
                participacaoCodigo: participacao.codigo,
                motivo: data.motivo,
            },
        });

        return {
            ...atualizada,
            participante: atualizada.participante
                ? sanitizeParticipantByRole(atualizada.participante, access.papel, access.usuario.isAdmin)
                : null,
        };
    }

}

export default ParticipacaoEstudoService;
