import { Papel } from '@prisma/client';
import { AppError } from '../../errors/app-error';
import { HttpStatus } from '../../utils/http-status';
import { MailMessage, MailProvider, resolveMailProvider } from './MailProvider';
import {
  adminPendingUserTemplate,
  candidateReceiptTemplate,
  emailVerificationCodeTemplate,
  newCandidateAlertTemplate,
  passwordChangedTemplate,
  passwordResetTemplate,
  studyGovernanceAlertTemplate,
  studyMemberAddedTemplate,
  studyMemberRemovedTemplate,
  studyMemberUpdatedTemplate,
  userApprovedTemplate,
  userRejectedTemplate,
} from './mailTemplates';

const ROLE_LABELS: Record<Papel, string> = {
  owner: 'Responsável',
  study_admin: 'Administrador do projeto',
  collector: 'Coletor (avaliador)',
  interventionist: 'Intervencionista',
  viewer: 'Visualizador',
};

const NOTIFICATION_TIMEOUT_MS = 8000;

function formatPtBrDateTime(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  }).format(date);
}

export class MailService {
  private customProvider: MailProvider | null = null;

  setProviderForTests(provider: MailProvider | null) {
    this.customProvider = provider;
  }

  private getProvider(): MailProvider {
    return this.customProvider ?? resolveMailProvider();
  }

  getFrontendBaseUrl(): string {
    const explicit = process.env.FRONTEND_URL?.trim();
    if (explicit) {
      return explicit.replace(/\/$/, '');
    }
    const corsFirst = process.env.CORS_ORIGINS?.split(',')
      .map((s) => s.trim())
      .find(Boolean);
    if (corsFirst) {
      return corsFirst.replace(/\/$/, '');
    }
    return 'http://localhost:5173';
  }

  private dedupeEmails(emails: Array<string | null | undefined>): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of emails) {
      const normalized = raw?.trim().toLowerCase();
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        result.push(normalized);
      }
    }
    return result;
  }

  getAdminFallbackEmails(): string[] {
    const raw = process.env.ADMIN_NOTIFICATION_EMAILS ?? '';
    return this.dedupeEmails(raw.split(','));
  }

  async sendCritical(message: MailMessage): Promise<void> {
    try {
      await this.getProvider().send(message);
    } catch (error) {
      console.error('[mail] Falha no envio crítico de e-mail:', error);
      throw new AppError(
        'MAIL_DELIVERY_FAILED',
        'Não foi possível enviar o e-mail no momento. Tente novamente em instantes.',
        HttpStatus.SERVICE_UNAVAILABLE
      );
    }
  }

  /**
   * Em ambientes serverless (Vercel), aguardamos o envio dentro de um timeout curto
   * para evitar que a função encerre antes da entrega SMTP, sem nunca quebrar a requisição.
   */
  async sendNotificationSafe(message: MailMessage): Promise<void> {
    const recipients = Array.isArray(message.to) ? this.dedupeEmails(message.to) : this.dedupeEmails([message.to]);
    if (recipients.length === 0) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.getProvider().send({ ...message, to: recipients }),
        new Promise<void>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Mail notification timeout')), NOTIFICATION_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      console.error('[mail] Falha ao enviar notificação por e-mail:', error);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async sendPasswordReset(params: {
    to: string;
    nome: string;
    rawToken: string;
    expiresMinutes: number;
  }): Promise<void> {
    const resetUrl = `${this.getFrontendBaseUrl()}/redefinir-senha?token=${encodeURIComponent(params.rawToken)}`;
    const rendered = passwordResetTemplate({
      nome: params.nome,
      resetUrl,
      expiresMinutes: params.expiresMinutes,
    });
    await this.sendCritical({ to: params.to, ...rendered });
  }

  async sendPasswordChanged(params: { to: string; nome: string; changedAt: Date }): Promise<void> {
    const loginUrl = `${this.getFrontendBaseUrl()}/login`;
    const rendered = passwordChangedTemplate({
      nome: params.nome,
      changedAt: formatPtBrDateTime(params.changedAt),
      loginUrl,
    });
    await this.sendNotificationSafe({ to: params.to, ...rendered });
  }

  async sendEmailVerificationCode(params: {
    to: string;
    nome: string;
    code: string;
    expiresMinutes: number;
  }): Promise<void> {
    const verifyUrl = `${this.getFrontendBaseUrl()}/verificar-email?email=${encodeURIComponent(params.to)}`;
    const rendered = emailVerificationCodeTemplate({
      nome: params.nome,
      code: params.code,
      expiresMinutes: params.expiresMinutes,
      verifyUrl,
    });
    await this.sendCritical({ to: params.to, ...rendered });
  }

  async notifyAdminsPendingUser(params: {
    adminEmails: string[];
    usuarioNome: string;
    usuarioEmail: string;
    usuarioRa: string;
  }): Promise<void> {
    const recipients = this.dedupeEmails([
      ...params.adminEmails,
      ...this.getAdminFallbackEmails(),
    ]);
    const pendingUrl = `${this.getFrontendBaseUrl()}/usuarios/pendentes`;
    const rendered = adminPendingUserTemplate({
      usuarioNome: params.usuarioNome,
      usuarioEmail: params.usuarioEmail,
      usuarioRa: params.usuarioRa,
      pendingUrl,
    });
    await this.sendNotificationSafe({ to: recipients, ...rendered });
  }

  async notifyUserApproved(params: {
    to: string;
    nome: string;
    canCreateStudy: boolean;
  }): Promise<void> {
    const loginUrl = `${this.getFrontendBaseUrl()}/login`;
    const rendered = userApprovedTemplate({
      nome: params.nome,
      canCreateStudy: params.canCreateStudy,
      loginUrl,
    });
    await this.sendNotificationSafe({ to: params.to, ...rendered });
  }

  async notifyUserRejected(params: { to: string; nome: string }): Promise<void> {
    const rendered = userRejectedTemplate({ nome: params.nome });
    await this.sendNotificationSafe({ to: params.to, ...rendered });
  }

  async notifyStudyPermissionGranted(params: {
    to: string;
    nome: string;
    estudoId: number;
    estudoNome: string;
    estudoSigla: string;
    papel: Papel;
  }): Promise<void> {
    const studyUrl = `${this.getFrontendBaseUrl()}/estudos/${params.estudoId}`;
    const rendered = studyMemberAddedTemplate({
      nome: params.nome,
      estudoNome: params.estudoNome,
      estudoSigla: params.estudoSigla,
      papelLabel: ROLE_LABELS[params.papel] ?? params.papel,
      studyUrl,
    });
    await this.sendNotificationSafe({ to: params.to, ...rendered });
  }

  async notifyStudyPermissionUpdated(params: {
    to: string;
    nome: string;
    estudoId: number;
    estudoNome: string;
    estudoSigla: string;
    papel: Papel;
  }): Promise<void> {
    const studyUrl = `${this.getFrontendBaseUrl()}/estudos/${params.estudoId}`;
    const rendered = studyMemberUpdatedTemplate({
      nome: params.nome,
      estudoNome: params.estudoNome,
      estudoSigla: params.estudoSigla,
      papelLabel: ROLE_LABELS[params.papel] ?? params.papel,
      studyUrl,
    });
    await this.sendNotificationSafe({ to: params.to, ...rendered });
  }

  async notifyStudyPermissionRemoved(params: {
    to: string;
    nome: string;
    estudoNome: string;
    estudoSigla: string;
  }): Promise<void> {
    const rendered = studyMemberRemovedTemplate({
      nome: params.nome,
      estudoNome: params.estudoNome,
      estudoSigla: params.estudoSigla,
    });
    await this.sendNotificationSafe({ to: params.to, ...rendered });
  }

  async notifyStudyGovernanceEvent(params: {
    recipients: string[];
    estudoId: number;
    estudoNome: string;
    estudoSigla: string;
    eventoTitulo: string;
    detalhes: string;
  }): Promise<void> {
    if (params.recipients.length === 0) {
      return;
    }
    const auditUrl = `${this.getFrontendBaseUrl()}/estudos/${params.estudoId}/auditoria`;
    const rendered = studyGovernanceAlertTemplate({
      estudoNome: params.estudoNome,
      estudoSigla: params.estudoSigla,
      eventoTitulo: params.eventoTitulo,
      detalhes: params.detalhes,
      auditUrl,
    });
    await this.sendNotificationSafe({ to: params.recipients, ...rendered });
  }

  async sendCandidateReceipt(params: {
    to: string;
    estudoNome: string;
    estudoSigla: string;
    tcleVersao: string;
    tcleTexto?: string | null;
    tcleUrl?: string | null;
  }): Promise<void> {
    const rendered = candidateReceiptTemplate({
      estudoNome: params.estudoNome,
      estudoSigla: params.estudoSigla,
      tcleVersao: params.tcleVersao,
      tcleTexto: params.tcleTexto ?? null,
      tcleUrl: params.tcleUrl ?? null,
    });
    await this.sendNotificationSafe({ to: params.to, ...rendered });
  }

  async notifyStudyTeamNewCandidate(params: {
    recipients: string[];
    estudoId: number;
    estudoNome: string;
    estudoSigla: string;
  }): Promise<void> {
    if (params.recipients.length === 0) {
      return;
    }
    const recruitmentUrl = `${this.getFrontendBaseUrl()}/estudos/${params.estudoId}/recrutamento`;
    const rendered = newCandidateAlertTemplate({
      estudoNome: params.estudoNome,
      estudoSigla: params.estudoSigla,
      recruitmentUrl,
    });
    await this.sendNotificationSafe({ to: params.recipients, ...rendered });
  }
}

export default new MailService();
