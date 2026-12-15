import { StatusVisita } from '@prisma/client';
import { BaseRepository } from '../../../repositories/base.repository';
import { AtualizarVisitaInput, CriarVisitaInput } from '../schemas/visita.schema';

class VisitaRepository extends BaseRepository {

    async listaPorParticipacao(participacaoId: number) {
        return this.prisma.visita.findMany({
            where: {
                participacaoEstudoId: participacaoId,
                deletedAt: null
            },
            include: {
                tipoVisita: true,
                medicoes: {
                    where: { deletedAt: null }
                },
                participacaoEstudo: {
                    select: {
                        id: true,
                        codigo: true,
                        estudoId: true
                    }
                }
            },
            orderBy: {
                data: "asc"
            }
        });
    }

    async buscaVisitaPorId(visitaId: number){
        return this.prisma.visita.findFirst({
            where: {
                id: visitaId,
            },
            include: {
                participacaoEstudo: {
                    select: {
                        id: true,
                        codigo: true,
                        estudoId: true,
                        deletedAt: true,
                        tcleRevogadoEm: true,
                        estudo: true
                    }
                }
            },
        });
    }

    async listarExcluidas(participacaoId: number) {
        return this.prisma.visita.findMany({
            where: {
                participacaoEstudoId: participacaoId,
                deletedAt: { not: null }
            },
            include: {
                tipoVisita: true
            },
            orderBy: {
                data: "asc"
            }
        });
    }

    async buscaPorId(participacaoId: number, visitaId: number) {
        return this.prisma.visita.findFirst({
            where: {
                participacaoEstudoId: participacaoId,
                id: visitaId,
                deletedAt: null
            },
            include: {
                tipoVisita: true
            }
        });
    }

    async buscaPorIdComDeletado(participacaoId: number, visitaId: number) {
        return this.prisma.visita.findFirst({
            where: {
                participacaoEstudoId: participacaoId,
                id: visitaId
            },
            include: {
                tipoVisita: true
            }
        });
    }

    async criar(participacaoId: number, usuarioId: number, data: CriarVisitaInput) {
        const usuario = await this.prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } });
        return this.prisma.visita.create({
            data: {
                participacaoEstudoId: participacaoId,
                tipoVisitaId: data.tipoVisitaId,
                data: data.data,
                notes: data.notes ?? null,
                status: data.status ?? StatusVisita.RASCUNHO,
                createdBy: usuario.nome,
                createdById: usuarioId,
            }
        });
    }
    async atualizar(
        visitaId: number,
        data: AtualizarVisitaInput & {
            verificadaPorId?: number | null;
            verificadaEm?: Date | null;
        }
    ) {
        const updateData: Record<string, unknown> = {};

        if (data.data !== undefined) {
            updateData.data = data.data;
        }

        if (data.notes !== undefined) {
            updateData.notes = data.notes;
        }

        if (data.status !== undefined) {
            updateData.status = data.status;
        }

        if (data.verificadaPorId !== undefined) {
            updateData.verificadaPorId = data.verificadaPorId;
        }

        if (data.verificadaEm !== undefined) {
            updateData.verificadaEm = data.verificadaEm;
        }

        return this.prisma.visita.update({
            where: {
                id: visitaId
            },
            data: updateData,
            include: {
                tipoVisita: true,
            }
        });
    }

    async apagar(visitaId: number) {
        return this.prisma.visita.update({
            where: {
                id: visitaId
            },
            data: {
                deletedAt: new Date()
            }
        });
    }

    async restaurar(visitaId: number) {
        return this.prisma.visita.update({
            where: {
                id: visitaId
            },
            data: {
                deletedAt: null
            }
        });
    }

    async existeMesmoTipo(participacaoId: number, tipoVisitaId: number) {
        return this.prisma.visita.findFirst({
            where: {
                participacaoEstudoId: participacaoId,
                tipoVisitaId,
                deletedAt: null
            }
        });
    }

    async existeMesmoTipoIncluindoExcluidas(participacaoId: number, tipoVisitaId: number) {
        return this.prisma.visita.findFirst({
            where: {
                participacaoEstudoId: participacaoId,
                tipoVisitaId,
            }
        });
    }

    async existePorParticipacao(participacaoId: number) {
    return this.prisma.visita.findFirst({
        where: {
            participacaoEstudoId: participacaoId,
            deletedAt: null
        },
        select: {
            id: true
        }
    });
}
}
export default VisitaRepository;
