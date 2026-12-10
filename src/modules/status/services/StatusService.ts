import { StatusEstudo } from '@prisma/client';
import AdminAuthorization from '../../../authorization/AdminAuthorization';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import { AppError } from '../../../errors/app-error';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import EstudoRepository from '../../estudos/repositories/EstudoRepository';
import StatusRepository from '../repositories/StatusRepository';
import { AlterarStatusInput } from '../schemas/status.schema';
import auditService from '../../auditoria/AuditService';


const TRANSICOES_PERMITIDAS: Record<StatusEstudo, StatusEstudo[]> = {
    PLANEJAMENTO: [StatusEstudo.EM_ANDAMENTO, StatusEstudo.ARQUIVADO],
    EM_ANDAMENTO: [StatusEstudo.COLETA_ENCERRADA],
    COLETA_ENCERRADA: [StatusEstudo.ARQUIVADO],
    ARQUIVADO: [],
};

class StatusService extends BaseService {

    private estudoRepository = new EstudoRepository;
    private studyAuthorization = new StudyAuthorization();
    private statusRepository = new StatusRepository()
    private adminAuthorization = new AdminAuthorization();

    async alterarStatus(userId: number, estudoId: number, data: AlterarStatusInput) {
        const estudo = await this.estudoRepository.findById(estudoId);

        if (!estudo) {
            throw new AppError('ESTUDO_NOT_FOUND', 'Estudo não encontrado.', HttpStatus.NOT_FOUND);
        }

        await this.studyAuthorization.canManageStudy(userId, estudoId)

        const novoStatus = data.status as StatusEstudo;
        if (!TRANSICOES_PERMITIDAS[estudo.status].includes(novoStatus)) {
            throw new AppError(
                'INVALID_STATUS_TRANSITION',
                `Transição de status inválida de ${estudo.status} para ${novoStatus}.`,
                HttpStatus.CONFLICT
            );
        }

        const atualizado = await this.statusRepository.alterarStatus(estudoId, novoStatus);
        await auditService.registrar({
            estudoId,
            usuarioId: userId,
            acao: 'STUDY_STATUS_CHANGED',
            entidade: 'Estudo',
            entidadeId: estudoId,
            metadados: { de: estudo.status, para: novoStatus },
        });
        return atualizado;

    }

}

export default StatusService;
