import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { AppError } from '../../../errors/app-error';
import { BaseService } from '../../../services/base.service';
import { HttpStatus } from '../../../utils/http-status';
import UsuarioRepository, { UsuarioPublic } from '../../usuarios/repositories/UsuarioRepository';
import { CadastrarUsuarioInput } from '../schemas/register.schema';
import { LoginInput } from '../schemas/login.schema';

const DUMMY_BCRYPT_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

type LoginResponse = {
  user: {
    id: number;
    nome: string;
    email: string;
    ra: string;
    isAdmin: boolean;
    canCreateStudy: boolean;
  };
  token: string;
};

class AuthService extends BaseService {
  private usuarioRepository = new UsuarioRepository();

  async cadastrar(data: CadastrarUsuarioInput): Promise<UsuarioPublic> {
    const usuarioExistente = await this.usuarioRepository.findByEmailOrRa(data.email, data.ra);

    if (usuarioExistente) {
      throw new AppError('USER_ALREADY_EXISTS', 'Email ou RA já registrados.', HttpStatus.CONFLICT);
    }

    const salt = await bcrypt.genSalt(10);
    const senhaCriptografada = await bcrypt.hash(data.password, salt);

    return this.usuarioRepository.create({
      email: data.email,
      password: senhaCriptografada,
      ra: data.ra,
      nome: data.nome,
    });
  }


  
  async login(data: LoginInput): Promise<LoginResponse> {
    const usuario = await this.usuarioRepository.findByEmail(data.email);
    const hashAlvo = usuario?.password ?? DUMMY_BCRYPT_HASH;
    const senhaValida = await bcrypt.compare(data.password, hashAlvo);

    if (!usuario || usuario.deletedAt !== null || !senhaValida) {
      throw new AppError('INVALID_CREDENTIALS', 'Email ou senha inválidas.', HttpStatus.UNAUTHORIZED);
    }

    const secret = process.env.JWT_SECRET;

    if (!secret) {
      throw new AppError('CONFIG_ERROR', 'JWT secret not configured.', HttpStatus.INTERNAL_SERVER_ERROR);
    }

    if (!usuario.isActive) {
      throw new AppError('USER_INACTIVE', 'Sua conta está inativa. Entre em contato com o administrador.', HttpStatus.FORBIDDEN);
    }

    const token = jwt.sign(
      { id: usuario.id, isAdmin: usuario.isAdmin },
      secret,
      { algorithm: 'HS256', expiresIn: '1d' }
    );

    return {
      user: {
        id: usuario.id,
        nome: usuario.nome,
        email: usuario.email,
        ra: usuario.ra,
        isAdmin: usuario.isAdmin,
        canCreateStudy: usuario.canCreateStudy,
      },
      token,
    };
  }
}

export default AuthService;
