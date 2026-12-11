import crypto from 'node:crypto';
import { AuthTokenType } from '@prisma/client';
import { BaseRepository } from '../../../repositories/base.repository';

export function hashAuthToken(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function safeEqualHash(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

class AuthTokenRepository extends BaseRepository {
  async invalidateActive(usuarioId: number, tipo: AuthTokenType): Promise<void> {
    await this.prisma.authToken.updateMany({
      where: {
        usuarioId,
        tipo,
        usedAt: null,
      },
      data: {
        usedAt: new Date(),
      },
    });
  }

  async create(data: {
    usuarioId: number;
    tipo: AuthTokenType;
    tokenHash: string;
    expiresAt: Date;
  }) {
    return this.prisma.authToken.create({ data });
  }

  async findLatestActive(usuarioId: number, tipo: AuthTokenType) {
    return this.prisma.authToken.findFirst({
      where: {
        usuarioId,
        tipo,
        usedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findLatestAny(usuarioId: number, tipo: AuthTokenType) {
    return this.prisma.authToken.findFirst({
      where: {
        usuarioId,
        tipo,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findValidByHash(tokenHash: string, tipo: AuthTokenType) {
    return this.prisma.authToken.findFirst({
      where: {
        tokenHash,
        tipo,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: {
        usuario: true,
      },
    });
  }

  async incrementAttempts(id: number, markUsed = false) {
    return this.prisma.authToken.update({
      where: { id },
      data: {
        tentativas: { increment: 1 },
        ...(markUsed ? { usedAt: new Date() } : {}),
      },
    });
  }
}

export default AuthTokenRepository;
