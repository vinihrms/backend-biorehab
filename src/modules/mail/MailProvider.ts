import nodemailer from 'nodemailer';

export interface MailMessage {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
}

export interface MailProvider {
  send(message: MailMessage): Promise<void>;
}

export class ConsoleMailProvider implements MailProvider {
  async send(message: MailMessage): Promise<void> {
    if (process.env.VITEST) {
      return;
    }
    const recipients = Array.isArray(message.to) ? message.to.join(', ') : message.to;
    console.info(
      `[mail:console] Para: ${recipients} | Assunto: ${message.subject}\n${message.text}\n---`
    );
  }
}

export class SmtpMailProvider implements MailProvider {
  private getConfig() {
    const host = process.env.SMTP_HOST?.trim();
    const port = Number(process.env.SMTP_PORT || 465);
    const secureRaw = process.env.SMTP_SECURE?.trim().toLowerCase();
    const secure =
      secureRaw !== undefined && secureRaw !== ''
        ? secureRaw === 'true' || secureRaw === '1'
        : port === 465;
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();
    const from =
      process.env.MAIL_FROM?.trim() || (user ? `BioRehab Lab <${user}>` : 'BioRehab Lab <no-reply@biorehab.local>');

    if (!host) {
      throw new Error('SMTP_HOST não configurado.');
    }

    return { host, port, secure, user, pass, from };
  }

  async send(message: MailMessage): Promise<void> {
    const { host, port, secure, user, pass, from } = this.getConfig();
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: user && pass ? { user, pass } : undefined,
      connectionTimeout: 6000,
      greetingTimeout: 6000,
      socketTimeout: 10000,
    });

    try {
      await transporter.sendMail({
        from,
        ...(user ? { replyTo: user } : {}),
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
    } finally {
      transporter.close();
    }
  }
}

export function resolveMailProvider(): MailProvider {
  if (process.env.VITEST) {
    return new ConsoleMailProvider();
  }

  const mode = process.env.MAIL_PROVIDER?.trim().toLowerCase();
  if (mode === 'console') {
    return new ConsoleMailProvider();
  }

  if (mode === 'smtp' || process.env.SMTP_HOST?.trim()) {
    return new SmtpMailProvider();
  }

  if (process.env.NODE_ENV !== 'production') {
    return new ConsoleMailProvider();
  }

  return new SmtpMailProvider();
}
