import type { Request, RequestHandler } from 'express';
import { AppError } from '../errors/app-error';
import type { UploadedFile } from '../types/express';
import { HttpStatus } from '../utils/http-status';

type FileFilterCallback = (error: Error | null, acceptFile?: boolean) => void;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const multer = require('multer') as {
  (options: {
    storage: unknown;
    limits?: { fileSize?: number; files?: number };
    fileFilter?: (req: Request, file: UploadedFile, cb: FileFilterCallback) => void;
  }): { single(fieldName: string): RequestHandler };
  memoryStorage(): unknown;
};

const EXTENSOES_PERMITIDAS = new Set(['csv', 'xlsx', 'xls']);
const MIMES_PERMITIDOS = new Set([
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = file.originalname.toLowerCase().split('.').pop() ?? '';
    const mime = (file.mimetype ?? '').toLowerCase();

    if (!EXTENSOES_PERMITIDAS.has(ext) || (mime && !MIMES_PERMITIDOS.has(mime))) {
      return cb(
        new AppError(
          'UNSUPPORTED_FILE_TYPE',
          'Formato não suportado. Envie um arquivo .xlsx ou .csv.',
          HttpStatus.BAD_REQUEST
        )
      );
    }

    return cb(null, true);
  },
});

export const uploadPlanilhaMiddleware: RequestHandler = upload.single('arquivo');
