import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import AdminAuthorization from '../../../authorization/AdminAuthorization';
import { AppError } from '../../../errors/app-error';
import { loginThrottle } from '../../../security/loginThrottle';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import auditService from '../../auditoria/AuditService';
import UsuarioRepository from '../repositories/UsuarioRepository';
import { AtualizarUsuarioInput } from '../schemas/usuario.schema';

class UsuarioService extends BaseService {
	private usuarioRepository = new UsuarioRepository();
	private adminAuthorization = new AdminAuthorization();

	private async recordAdminAudit(params: {
		usuarioLogadoId: number;
		acao: string;
		usuarioAlvoId: number;
		metadados?: Record<string, unknown>;
		ip?: string | undefined;
	}): Promise<void> {
		try {
			await auditService.registrar({
				estudoId: null,
				usuarioId: params.usuarioLogadoId,
				usuarioPapel: 'admin',
				acao: params.acao,
				entidade: 'Usuario',
				entidadeId: params.usuarioAlvoId,
				metadados: params.metadados,
				ip: params.ip,
			});
		} catch (err) {
			if (!process.env.VITEST) {
				console.warn('[usuario-audit] Falha ao registrar evento de auditoria administrativa:', err);
			}
		}
	}

	async listar(usuarioLogadoId: number) {
		await this.adminAuthorization.isAdmin(usuarioLogadoId);
		return this.usuarioRepository.findAll();
	}

	async buscarPorId(usuarioLogadoId: number, usuarioId: number) {
		await this.adminAuthorization.isAdmin(usuarioLogadoId);
		const usuario = await this.usuarioRepository.findById(usuarioId);
		if (!usuario) {
			throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
		}
		return this.usuarioRepository.findPublicById(usuarioId);
	}

	async atualizar(
		usuarioLogadoId: number,
		usuarioId: number,
		data: AtualizarUsuarioInput,
		context?: { ip?: string | undefined }
	) {
		await this.adminAuthorization.isAdmin(usuarioLogadoId);
		const usuario = await this.usuarioRepository.findById(usuarioId);
		if (!usuario) {
			throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
		}

		if (data.email || data.ra) {
			const conflito = await this.usuarioRepository.findByEmailOrRaExceptId(
				data.email ?? usuario.email,
				data.ra ?? usuario.ra,
				usuarioId,
			);
			if (conflito) {
				throw new AppError('USER_ALREADY_EXISTS', 'Email ou RA já registrados.', HttpStatus.CONFLICT);
			}
		}

		const updateData: Prisma.UsuarioUpdateInput = {};
		if (data.email !== undefined) updateData.email = data.email.trim().toLowerCase();
		if (data.ra !== undefined) updateData.ra = data.ra.trim();
		if (data.nome !== undefined) updateData.nome = data.nome.trim();
		if (data.isActive !== undefined) updateData.isActive = data.isActive;
		if (data.isAdmin !== undefined) updateData.isAdmin = data.isAdmin;
		if (data.canCreateStudy !== undefined) updateData.canCreateStudy = data.canCreateStudy;
		if (data.password) {
			updateData.password = await bcrypt.hash(data.password, 10);
			updateData.passwordChangedAt = new Date();
		}

		const atualizado = await this.usuarioRepository.update(usuarioId, updateData);

		if (data.password || data.isActive === true) {
			loginThrottle.clear(usuario.email);
			if (data.email) {
				loginThrottle.clear(data.email);
			}
		}

		if (data.password) {
			await this.recordAdminAudit({
				usuarioLogadoId,
				acao: 'USER_PASSWORD_CHANGED_BY_ADMIN',
				usuarioAlvoId: usuarioId,
				metadados: { usuarioAlvoId: usuarioId, tokensRevogados: true },
				ip: context?.ip,
			});
		}

		if (
			data.isActive !== undefined ||
			data.isAdmin !== undefined ||
			data.canCreateStudy !== undefined
		) {
			await this.recordAdminAudit({
				usuarioLogadoId,
				acao: 'USER_UPDATED_BY_ADMIN',
				usuarioAlvoId: usuarioId,
				metadados: {
					usuarioAlvoId: usuarioId,
					...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
					...(data.isAdmin !== undefined ? { isAdmin: data.isAdmin } : {}),
					...(data.canCreateStudy !== undefined ? { canCreateStudy: data.canCreateStudy } : {}),
				},
				ip: context?.ip,
			});
		}

		return atualizado;
	}

	async excluir(
		usuarioLogadoId: number,
		usuarioId: number,
		context?: { ip?: string | undefined }
	) {
		await this.adminAuthorization.isAdmin(usuarioLogadoId);
		if (usuarioLogadoId === usuarioId) {
			throw new AppError('CANNOT_DELETE_CURRENT_USER', 'Não é possível excluir o próprio usuário.', HttpStatus.BAD_REQUEST);
		}
		const usuario = await this.usuarioRepository.findById(usuarioId);
		if (!usuario) {
			throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
		}
		await this.usuarioRepository.delete(usuarioId);
		loginThrottle.clear(usuario.email);
		await this.recordAdminAudit({
			usuarioLogadoId,
			acao: 'USER_DELETED_BY_ADMIN',
			usuarioAlvoId: usuarioId,
			metadados: { usuarioAlvoId: usuarioId },
			ip: context?.ip,
		});
	}

	async buscarAtivos(usuarioLogadoId: number, termo?: string) {
		const usuario = await this.usuarioRepository.findById(usuarioLogadoId);
		if (!usuario) {
			throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', HttpStatus.NOT_FOUND);
		}

		if (!usuario.isAdmin && !usuario.canCreateStudy) {
			const gerenciaAlgum = await this.usuarioRepository.podeGerenciarAlgumEstudo(usuarioLogadoId);
			if (!gerenciaAlgum) {
				throw new AppError(
					'FORBIDDEN',
					'Apenas administradores ou responsáveis por estudos podem buscar usuários.',
					HttpStatus.FORBIDDEN,
				);
			}
		}

		return this.usuarioRepository.buscarAtivos(termo);
	}
}

export default UsuarioService;
