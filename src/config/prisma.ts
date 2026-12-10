import { PrismaClient } from '@prisma/client';
import { piiPrismaExtension } from './prisma-pii.extension';

const basePrisma = new PrismaClient();
const prisma = basePrisma.$extends(piiPrismaExtension);

export type AppPrismaClient = typeof prisma;
export type AppTransactionClient = Parameters<Parameters<AppPrismaClient['$transaction']>[0]>[0];
export type AppPrismaClientOrTx = AppPrismaClient | AppTransactionClient;

export default prisma;
