import prisma, { type AppPrismaClient } from '../config/prisma';

export abstract class BaseRepository {
  protected readonly prisma: AppPrismaClient;

  public constructor() {
    this.prisma = prisma;
  }
}
