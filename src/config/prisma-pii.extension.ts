import { Prisma } from '@prisma/client';
import { decryptPii, encryptPii } from '../security/piiCrypto';

type PiiModelName = 'Participante' | 'CandidatoEstudo';

const PII_FIELDS: Record<PiiModelName, readonly string[]> = {
  Participante: ['nome', 'telefone'],
  CandidatoEstudo: ['nome', 'telefone', 'email', 'notasContato'],
};

const RELATION_MODEL_MAP: Record<string, PiiModelName> = {
  participante: 'Participante',
  participantes: 'Participante',
  candidato: 'CandidatoEstudo',
  candidatos: 'CandidatoEstudo',
};

const WRITE_OPERATIONS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return false;
  if (value instanceof Date || Buffer.isBuffer(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function encryptFieldValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return encryptPii(value);
  }
  if (isPlainRecord(value) && typeof value.set === 'string') {
    return { ...value, set: encryptPii(value.set) };
  }
  return value;
}

function encryptNestedRelationOp(opValue: unknown, targetModel: PiiModelName): unknown {
  if (!isPlainRecord(opValue)) return opValue;
  const clone: Record<string, unknown> = { ...opValue };

  if (clone.create !== undefined) {
    clone.create = Array.isArray(clone.create)
      ? clone.create.map((item) => encryptModelData(item, targetModel))
      : encryptModelData(clone.create, targetModel);
  }
  if (isPlainRecord(clone.createMany) && clone.createMany.data !== undefined) {
    clone.createMany = {
      ...clone.createMany,
      data: Array.isArray(clone.createMany.data)
        ? clone.createMany.data.map((item) => encryptModelData(item, targetModel))
        : encryptModelData(clone.createMany.data, targetModel),
    };
  }
  if (clone.update !== undefined) {
    if (Array.isArray(clone.update)) {
      clone.update = clone.update.map((item) =>
        isPlainRecord(item) && item.data !== undefined
          ? { ...item, data: encryptModelData(item.data, targetModel) }
          : encryptModelData(item, targetModel)
      );
    } else if (isPlainRecord(clone.update) && clone.update.data !== undefined) {
      clone.update = {
        ...clone.update,
        data: encryptModelData(clone.update.data, targetModel),
      };
    } else {
      clone.update = encryptModelData(clone.update, targetModel);
    }
  }
  if (isPlainRecord(clone.updateMany)) {
    clone.updateMany = {
      ...clone.updateMany,
      data: encryptModelData(clone.updateMany.data, targetModel),
    };
  }
  if (isPlainRecord(clone.upsert)) {
    clone.upsert = {
      ...clone.upsert,
      create: encryptModelData(clone.upsert.create, targetModel),
      update: encryptModelData(clone.upsert.update, targetModel),
    };
  }
  if (isPlainRecord(clone.connectOrCreate)) {
    clone.connectOrCreate = {
      ...clone.connectOrCreate,
      create: encryptModelData(clone.connectOrCreate.create, targetModel),
    };
  }

  return clone;
}

function encryptModelData(data: unknown, currentModel?: string): unknown {
  if (Array.isArray(data)) {
    return data.map((item) => encryptModelData(item, currentModel));
  }
  if (!isPlainRecord(data)) {
    return data;
  }

  const clone: Record<string, unknown> = { ...data };

  if (currentModel === 'Participante' || currentModel === 'CandidatoEstudo') {
    for (const field of PII_FIELDS[currentModel]) {
      if (field in clone) {
        clone[field] = encryptFieldValue(clone[field]);
      }
    }
  }

  for (const [key, val] of Object.entries(clone)) {
    const nestedModel = RELATION_MODEL_MAP[key];
    if (nestedModel) {
      clone[key] = encryptNestedRelationOp(val, nestedModel);
    } else if (isPlainRecord(val) && ('create' in val || 'update' in val || 'upsert' in val || 'createMany' in val)) {
      const deeper = { ...val };
      if (deeper.create !== undefined) deeper.create = encryptModelData(deeper.create);
      if (deeper.update !== undefined) deeper.update = encryptModelData(deeper.update);
      clone[key] = deeper;
    }
  }

  return clone;
}

export function encryptWriteArgs(args: unknown, model: string): unknown {
  if (!isPlainRecord(args)) return args;
  const clone: Record<string, unknown> = { ...args };

  if (clone.data !== undefined) {
    clone.data = encryptModelData(clone.data, model);
  }
  if (clone.create !== undefined) {
    clone.create = encryptModelData(clone.create, model);
  }
  if (clone.update !== undefined) {
    clone.update = encryptModelData(clone.update, model);
  }

  return clone;
}

function decryptRecordFields(record: Record<string, unknown>, model: PiiModelName): void {
  for (const field of PII_FIELDS[model]) {
    if (typeof record[field] === 'string') {
      record[field] = decryptPii(record[field] as string);
    }
  }
}

export function decryptResultRecursive(value: unknown, currentModel?: string): void {
  if (value === null || value === undefined) return;

  if (Array.isArray(value)) {
    for (const item of value) {
      decryptResultRecursive(item, currentModel);
    }
    return;
  }

  if (!isPlainRecord(value)) return;

  if (currentModel === 'Participante' || currentModel === 'CandidatoEstudo') {
    decryptRecordFields(value, currentModel);
  }

  for (const [key, nested] of Object.entries(value)) {
    if (nested === null || nested === undefined || typeof nested !== 'object') {
      continue;
    }
    const targetModel = RELATION_MODEL_MAP[key];
    if (targetModel) {
      decryptResultRecursive(nested, targetModel);
    } else if (Array.isArray(nested) || isPlainRecord(nested)) {
      decryptResultRecursive(nested);
    }
  }
}

export const piiPrismaExtension = Prisma.defineExtension({
  name: 'biorehab-pii-crypto',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const nextArgs =
          WRITE_OPERATIONS.has(operation) && model
            ? encryptWriteArgs(args, model)
            : args;

        const result = await query(nextArgs as typeof args);
        decryptResultRecursive(result, model);
        return result;
      },
    },
  },
});
