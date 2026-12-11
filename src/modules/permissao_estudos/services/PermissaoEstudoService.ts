import { CriarPermissaoEstudoInput, AtualizarPermissaoEstudoInput } from './../schemas/permissao_estudo.schema';

import { BaseService } from '../../../services/base.service';
import { AppError } from '../../../errors/app-error';
import { HttpStatus } from '../../../utils/http-status';
import EstudoRepository from '../../estudos/repositories/EstudoRepository';
import PermissaoEstudoRepository from '../repositories/PermissaoEstudoRepository';
import { Papel, Estudo, StatusEstudo } from '@prisma/client';
import StudyAuthorization from '../../../authorization/StudyAuthorization';
import UsuarioRepository from '../../usuarios/repositories/UsuarioRepository';
import auditService from '../../auditoria/AuditService';
import mailService from '../../mail/MailService';


class PermissaoEstudoService extends BaseService {
    private studyAuthorization = new StudyAuthorization();
    private permissaoEstudoRepository = new PermissaoEstudoRepository();
    private estudoRepository = new EstudoRepository();
    private usuarioRepository = new UsuarioRepository();


    async listaTodas(userId: number, estudoId: number) {
        const estudo = await this.estudoRepository.findById(estudoId);
        if (!estudo) {
            throw new AppError('STUDY_NOT_FOUND', 'Estudo não encontrado.', HttpStatus.NOT_FOUND);
        }

        await this.studyAuthorization.canManagePermissions(userId, estudoId);
        return this.permissaoEstudoRepository.findAll(estudoId);
    }

    async create(estudoId: number, data: CriarPermissaoEstudoInput, userId: number) {
        await this.studyAuthorization.canManagePermissions(userId, estudoId);

        const estudo = await this.estudoRepository.findById(estudoId);

        if (!estudo) {
            throw new AppError(
                'STUDY_NOT_FOUND',
                'Estudo não encontrado.',
                HttpStatus.NOT_FOUND
            );
        }

        const usuario = await this.usuarioRepository.findById(data.usuarioId);

        if (!usuario) {
            throw new AppError(
                'USER_NOT_FOUND',
                'Usuário não encontrado.',
                HttpStatus.NOT_FOUND
            );
        }

        if (data.papel === Papel.owner) {
            throw new AppError(
                'INVALID_PERMISSION',
                'Não é permitido criar outro proprietário. Utilize o papel study_admin para co-administradores do projeto.',
                HttpStatus.CONFLICT
            );
        }

        if (
            estudo.estudoCego &&
            estudo.status !== StatusEstudo.PLANEJAMENTO &&
            estudo.cegamentoQuebradoEm === null &&
            data.papel === Papel.interventionist &&
            usuario.id === userId
        ) {
            throw new AppError(
                'BLINDING_CONFLICT_OF_INTEREST',
                'Não é permitido atribuir o papel de intervencionista à própria conta com o estudo cego em andamento.',
                HttpStatus.FORBIDDEN
            );
        }

        const permissao = await this.permissaoEstudoRepository.findByUsuarioAndEstudo(usuario.id, estudoId);

        if (permissao) {
            throw new AppError(
                'PERMISSION_ALREADY_EXISTS',
                'Este usuário já possui acesso ao estudo.',
                HttpStatus.CONFLICT
            );
        }

        const criada = await this.permissaoEstudoRepository.create(estudoId, usuario.id, data.papel);
        await auditService.registrar({
            estudoId,
            usuarioId: userId,
            acao: 'PERMISSION_GRANTED',
            entidade: 'PermissaoEstudo',
            entidadeId: criada.id,
            metadados: { usuarioAlvoId: usuario.id, papelNovo: data.papel },
        });
        await mailService.notifyStudyPermissionGranted({
            to: usuario.email,
            nome: usuario.nome,
            estudoId,
            estudoNome: estudo.nome,
            estudoSigla: estudo.sigla,
            papel: data.papel,
        });
        return criada;
    }

    async atualizar(usuarioLogadoId: number, data: AtualizarPermissaoEstudoInput, estudoId: number, usuarioId: number) {
        await this.studyAuthorization.canManagePermissions(usuarioLogadoId, estudoId);
        const estudo = await this.estudoRepository.findById(estudoId);
        if (!estudo) {
            throw new AppError('STUDY_NOT_FOUND', 'Estudo não encontrado.', HttpStatus.NOT_FOUND);
        }
        const usuario = await this.usuarioRepository.findById(usuarioId);
        if (!usuario) {
            throw new AppError(
                'USER_NOT_FOUND',
                'Usuário não encontrado.',
                HttpStatus.NOT_FOUND
            );
        }
        
        if (data.papel === Papel.owner) {
            throw new AppError(
                'INVALID_PERMISSION',
                'Não é permitido criar outro proprietário. Utilize o papel study_admin para co-administradores do projeto.',
                HttpStatus.CONFLICT
            );
        }

        const permissao = await this.permissaoEstudoRepository.findByUsuarioAndEstudo(usuario.id, estudoId);
        if (!permissao) {
            throw new AppError(
                'PERMISSION_NOT_FOUND',
                'Permissão não encontrada.',
                HttpStatus.NOT_FOUND
            );
        }

        if (permissao.papel === Papel.owner) {
            throw new AppError(
                'OWNER_PERMISSION_IMMUTABLE',
                'O papel do proprietário do estudo não pode ser alterado.',
                HttpStatus.CONFLICT
            );
        }

        if (
            estudo.estudoCego &&
            estudo.status !== StatusEstudo.PLANEJAMENTO &&
            estudo.cegamentoQuebradoEm === null &&
            (data.papel === Papel.interventionist || permissao.papel === Papel.interventionist) &&
            usuarioLogadoId === usuarioId
        ) {
            throw new AppError(
                'BLINDING_CONFLICT_OF_INTEREST',
                'Não é permitido assumir ou deixar o papel de intervencionista na própria conta com o estudo cego em andamento.',
                HttpStatus.FORBIDDEN
            );
        }

        const atualizada = await this.permissaoEstudoRepository.atualizar(estudoId, usuarioId, data);
        await auditService.registrar({
            estudoId,
            usuarioId: usuarioLogadoId,
            acao: 'PERMISSION_UPDATED',
            entidade: 'PermissaoEstudo',
            entidadeId: permissao.id,
            metadados: {
                usuarioAlvoId: usuarioId,
                papelAnterior: permissao.papel,
                papelNovo: data.papel,
            },
        });
        await mailService.notifyStudyPermissionUpdated({
            to: usuario.email,
            nome: usuario.nome,
            estudoId,
            estudoNome: estudo.nome,
            estudoSigla: estudo.sigla,
            papel: data.papel,
        });
        return atualizada;
    }

    async deletar(usuarioLogadoId: number, estudoId: number, usuarioId: number) {
        await this.studyAuthorization.canManagePermissions(usuarioLogadoId, estudoId);
        const estudo = await this.estudoRepository.findById(estudoId);
        if (!estudo) {
            throw new AppError('STUDY_NOT_FOUND', 'Estudo não encontrado.', HttpStatus.NOT_FOUND);
        }

        const usuario = await this.usuarioRepository.findById(usuarioId);
        if (!usuario) {
            throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
        }

        const permissao =
            await this.permissaoEstudoRepository.findByUsuarioAndEstudo(
                usuarioId,
                estudoId
            );

        if (!permissao) {
            throw new AppError(
                'PERMISSION_NOT_FOUND',
                'Permissão não encontrada.',
                HttpStatus.NOT_FOUND
            );
        }

        if (permissao.papel === Papel.owner) {
            throw new AppError(
                'OWNER_PERMISSION',
                'O proprietário do estudo não pode ser removido.',
                HttpStatus.CONFLICT
            );
        }

        const removida = await this.permissaoEstudoRepository.hardDelete(estudoId, usuarioId);
        await auditService.registrar({
            estudoId,
            usuarioId: usuarioLogadoId,
            acao: 'PERMISSION_REVOKED',
            entidade: 'PermissaoEstudo',
            entidadeId: permissao.id,
            metadados: {
                usuarioAlvoId: usuarioId,
                papelAnterior: permissao.papel,
            },
        });
        await mailService.notifyStudyPermissionRemoved({
            to: usuario.email,
            nome: usuario.nome,
            estudoNome: estudo.nome,
            estudoSigla: estudo.sigla,
        });
        return removida;
    }

}

export default PermissaoEstudoService;
