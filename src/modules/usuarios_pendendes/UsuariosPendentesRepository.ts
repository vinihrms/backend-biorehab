import { time } from "node:console";
import { BaseRepository } from "../../repositories/base.repository";
class UsuariosPendentesRepository extends BaseRepository {

    async findById(userId: number){
        return await this.prisma.usuario.findFirst({
            where: {
                id: userId,
                isActive: false,
                deletedAt: null,
                emailVerifiedAt: { not: null },
            }
        })
    }

    async findAll(){
        return await this.prisma.usuario.findMany({
            where: {
                isActive: false,
                deletedAt: null,
                emailVerifiedAt: { not: null },
            }, select: {
                id: true,
                nome: true,
                email: true,
                ra: true,
                isActive: true,
                createdAt: true,

            }
        });
    };

    async ativar(userId: number, canCreateStudy?: boolean){
        return await this.prisma.usuario.update({
            where: {
                id: userId
            },
            data: {
                isActive: true,
                ...(canCreateStudy !== undefined ? { canCreateStudy } : {}),
            },
            select: {
                id: true,
                nome: true,
                email: true,
                ra: true,
                isActive: true,
                isAdmin: true,
                canCreateStudy: true,
            }
        })
    }

    async hardDelete(userId: number){
        return await this.prisma.usuario.delete({
            where: {
                id: userId
            }
        })
    }
    

};

export default UsuariosPendentesRepository;
