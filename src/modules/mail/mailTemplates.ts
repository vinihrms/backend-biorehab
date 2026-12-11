export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapLayout(params: {
  title: string;
  preheader?: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
}): string {
  const ctaBlock =
    params.ctaLabel && params.ctaUrl
      ? `<p style="margin: 26px 0 18px;">
          <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;background:#122B78;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 22px;border-radius:8px;">
            ${escapeHtml(params.ctaLabel)}
          </a>
        </p>
        <p style="margin:0 0 12px;font-size:12px;color:#5d6c80;word-break:break-all;">
          Se o botão não abrir, copie e cole este link no navegador:<br />
          <a href="${escapeHtml(params.ctaUrl)}" style="color:#122B78;">${escapeHtml(params.ctaUrl)}</a>
        </p>`
      : '';

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeHtml(params.title)}</title>
  </head>
  <body style="margin:0;padding:24px 12px;background:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1f2d42;">
    ${params.preheader ? `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(params.preheader)}</div>` : ''}
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
      <tr>
        <td style="height:5px;background:linear-gradient(90deg,#1E6028 0%,#122B78 60%,#51436C 100%);"></td>
      </tr>
      <tr>
        <td style="padding:26px 30px 14px;border-bottom:1px solid #edf2f7;">
          <div style="font-size:20px;line-height:1.2;">
            <span style="font-family:Georgia,'Times New Roman',serif;font-weight:700;color:#16441D;">BioRehab</span>
            <span style="font-weight:800;color:#0D2268;letter-spacing:-0.02em;"> LAB</span>
          </div>
          <div style="font-size:11px;color:#5d6c80;margin-top:4px;">
            Laboratório de Reabilitação Física, Desempenho e Biodinâmica Integrativa · Unioeste
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 30px 26px;font-size:14px;line-height:1.65;color:#1f2d42;">
          <h1 style="margin:0 0 14px;font-size:19px;line-height:1.3;color:#0D2268;">${escapeHtml(params.title)}</h1>
          ${params.bodyHtml}
          ${ctaBlock}
        </td>
      </tr>
      <tr>
        <td style="padding:16px 30px;background:#f8fafd;border-top:1px solid #edf2f7;font-size:11px;color:#7c8b9c;line-height:1.5;">
          Mensagem automática da plataforma BioRehab Lab · Universidade Estadual do Oeste do Paraná (Unioeste).<br />
          Por conformidade com a LGPD, este e-mail não contém dados clínicos ou identificadores de participantes.
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function passwordResetTemplate(params: {
  nome: string;
  resetUrl: string;
  expiresMinutes: number;
}): RenderedMail {
  const nome = params.nome || 'pesquisador(a)';
  const subject = 'Redefinição de senha — BioRehab Lab';
  const html = wrapLayout({
    title: 'Redefinição de senha',
    preheader: `Use o link para criar uma nova senha (válido por ${params.expiresMinutes} minutos).`,
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 12px;">Recebemos uma solicitação para redefinir a senha da sua conta na plataforma <strong>BioRehab Lab</strong>.</p>
      <p style="margin:0 0 12px;">O link abaixo é de uso único e expira em <strong>${params.expiresMinutes} minutos</strong>. Se você não solicitou esta alteração, pode ignorar este e-mail com segurança.</p>`,
    ctaLabel: 'Redefinir minha senha',
    ctaUrl: params.resetUrl,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    'Recebemos uma solicitação para redefinir a senha da sua conta no BioRehab Lab.',
    `Acesse o link abaixo em até ${params.expiresMinutes} minutos (uso único):`,
    params.resetUrl,
    '',
    'Se você não solicitou esta alteração, ignore este e-mail.',
  ].join('\n');

  return { subject, html, text };
}

export function passwordChangedTemplate(params: {
  nome: string;
  changedAt: string;
  loginUrl: string;
}): RenderedMail {
  const nome = params.nome || 'pesquisador(a)';
  const subject = 'Sua senha foi alterada — BioRehab Lab';
  const html = wrapLayout({
    title: 'Senha alterada com sucesso',
    preheader: 'Confirmação de alteração de senha na sua conta BioRehab Lab.',
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 12px;">Confirmamos que a senha da sua conta no <strong>BioRehab Lab</strong> foi redefinida em <strong>${escapeHtml(params.changedAt)}</strong>.</p>
      <p style="margin:0 0 12px;">Todas as sessões anteriores foram encerradas automaticamente. Caso você não reconheça esta ação, entre em contato imediatamente com a administração do laboratório.</p>`,
    ctaLabel: 'Acessar plataforma',
    ctaUrl: params.loginUrl,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    `Confirmamos que a senha da sua conta no BioRehab Lab foi alterada em ${params.changedAt}.`,
    'Todas as sessões anteriores foram encerradas automaticamente.',
    'Caso não reconheça esta alteração, contate imediatamente o administrador.',
    '',
    `Acesso: ${params.loginUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function emailVerificationCodeTemplate(params: {
  nome: string;
  code: string;
  expiresMinutes: number;
  verifyUrl: string;
}): RenderedMail {
  const nome = params.nome || 'pesquisador(a)';
  const subject = `Código de verificação: ${params.code} — BioRehab Lab`;
  const html = wrapLayout({
    title: 'Confirme seu e-mail para concluir o cadastro',
    preheader: `Seu código de verificação de 6 dígitos é ${params.code}.`,
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 14px;">Para encaminhar sua solicitação de cadastro para aprovação de um administrador, informe o código de 6 dígitos abaixo na plataforma:</p>
      <div style="margin:18px 0;padding:18px;background:#ecf1fb;border:1px dashed #122B78;border-radius:10px;text-align:center;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#0D2268;">
        ${escapeHtml(params.code)}
      </div>
      <p style="margin:0 0 12px;">Este código expira em <strong>${params.expiresMinutes} minutos</strong> e permite no máximo 5 tentativas.</p>`,
    ctaLabel: 'Abrir tela de verificação',
    ctaUrl: params.verifyUrl,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    `Seu código de verificação de 6 dígitos no BioRehab Lab é: ${params.code}`,
    `Ele expira em ${params.expiresMinutes} minutos.`,
    '',
    `Tela de verificação: ${params.verifyUrl}`,
    '',
    'Após confirmar o código, sua conta seguirá para aprovação de um administrador.',
  ].join('\n');

  return { subject, html, text };
}

export function adminPendingUserTemplate(params: {
  usuarioNome: string;
  usuarioEmail: string;
  usuarioRa: string;
  pendingUrl: string;
}): RenderedMail {
  const subject = `Novo cadastro pendente de aprovação: ${params.usuarioNome} — BioRehab Lab`;
  const html = wrapLayout({
    title: 'Novo usuário aguardando aprovação',
    preheader: `${params.usuarioNome} confirmou o e-mail e aguarda aprovação.`,
    bodyHtml: `<p style="margin:0 0 12px;">Um novo usuário confirmou o endereço de e-mail e entrou na fila de aprovação da plataforma:</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="6" style="background:#f8fafd;border:1px solid #e2e8f0;border-radius:8px;margin:14px 0;font-size:13px;">
        <tr><td style="color:#5d6c80;width:90px;">Nome:</td><td><strong>${escapeHtml(params.usuarioNome)}</strong></td></tr>
        <tr><td style="color:#5d6c80;">E-mail:</td><td>${escapeHtml(params.usuarioEmail)}</td></tr>
        <tr><td style="color:#5d6c80;">RA:</td><td>${escapeHtml(params.usuarioRa)}</td></tr>
      </table>`,
    ctaLabel: 'Revisar usuários pendentes',
    ctaUrl: params.pendingUrl,
  });
  const text = [
    'Novo usuário aguardando aprovação no BioRehab Lab:',
    `Nome: ${params.usuarioNome}`,
    `E-mail: ${params.usuarioEmail}`,
    `RA: ${params.usuarioRa}`,
    '',
    `Revisar pendências: ${params.pendingUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function userApprovedTemplate(params: {
  nome: string;
  canCreateStudy: boolean;
  loginUrl: string;
}): RenderedMail {
  const nome = params.nome || 'pesquisador(a)';
  const subject = 'Seu acesso foi aprovado — BioRehab Lab';
  const extraPermission = params.canCreateStudy
    ? '<p style="margin:0 0 12px;">Sua conta também foi habilitada com permissão para <strong>criar e gerenciar novos estudos</strong>.</p>'
    : '';
  const html = wrapLayout({
    title: 'Bem-vindo(a) ao BioRehab Lab!',
    preheader: 'Sua conta foi aprovada pela administração e já está ativa.',
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 12px;">Sua solicitação de cadastro foi <strong>aprovada</strong> por um administrador. Você já pode acessar a plataforma com seu e-mail e senha cadastrados.</p>
      ${extraPermission}`,
    ctaLabel: 'Fazer login',
    ctaUrl: params.loginUrl,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    'Sua conta no BioRehab Lab foi aprovada por um administrador e já está ativa.',
    ...(params.canCreateStudy
      ? ['Sua conta também recebeu permissão para criar novos estudos.']
      : []),
    '',
    `Acesse em: ${params.loginUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function userRejectedTemplate(params: { nome: string }): RenderedMail {
  const nome = params.nome || 'solicitante';
  const subject = 'Atualização sobre sua solicitação de acesso — BioRehab Lab';
  const html = wrapLayout({
    title: 'Solicitação de cadastro não aprovada',
    preheader: 'Sua solicitação de acesso ao BioRehab Lab não foi aprovada.',
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 12px;">Informamos que sua solicitação de cadastro na plataforma <strong>BioRehab Lab</strong> não foi aprovada pela administração neste momento.</p>
      <p style="margin:0;">Caso acredite que houve algum engano ou deseje regularizar seu vínculo com o laboratório, procure o pesquisador responsável pelo seu projeto.</p>`,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    'Informamos que sua solicitação de cadastro na plataforma BioRehab Lab não foi aprovada pela administração neste momento.',
    'Caso acredite que houve algum engano, procure o pesquisador responsável pelo seu projeto.',
  ].join('\n');

  return { subject, html, text };
}

export function studyMemberAddedTemplate(params: {
  nome: string;
  estudoNome: string;
  estudoSigla: string;
  papelLabel: string;
  studyUrl: string;
}): RenderedMail {
  const nome = params.nome || 'pesquisador(a)';
  const subject = `Você foi incluído(a) no estudo ${params.estudoSigla} — BioRehab Lab`;
  const html = wrapLayout({
    title: 'Novo acesso a estudo',
    preheader: `Você recebeu o papel de ${params.papelLabel} no estudo ${params.estudoNome}.`,
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 12px;">Você foi incluído(a) na equipe do estudo <strong>${escapeHtml(params.estudoNome)} (${escapeHtml(params.estudoSigla)})</strong> com o papel de <strong>${escapeHtml(params.papelLabel)}</strong>.</p>
      <p style="margin:0 0 12px;">Ao clicar no botão abaixo, caso não esteja autenticado(a), basta fazer login para ser direcionado(a) diretamente ao estudo.</p>`,
    ctaLabel: 'Abrir estudo',
    ctaUrl: params.studyUrl,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    `Você foi incluído(a) no estudo "${params.estudoNome}" (${params.estudoSigla}) com o papel de ${params.papelLabel}.`,
    `Acesse diretamente em: ${params.studyUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function studyMemberUpdatedTemplate(params: {
  nome: string;
  estudoNome: string;
  estudoSigla: string;
  papelLabel: string;
  studyUrl: string;
}): RenderedMail {
  const nome = params.nome || 'pesquisador(a)';
  const subject = `Seu papel no estudo ${params.estudoSigla} foi atualizado — BioRehab Lab`;
  const html = wrapLayout({
    title: 'Permissão em estudo atualizada',
    preheader: `Seu novo papel no estudo ${params.estudoSigla} é ${params.papelLabel}.`,
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 12px;">Sua permissão no estudo <strong>${escapeHtml(params.estudoNome)} (${escapeHtml(params.estudoSigla)})</strong> foi atualizada para o papel de <strong>${escapeHtml(params.papelLabel)}</strong>.</p>`,
    ctaLabel: 'Abrir estudo',
    ctaUrl: params.studyUrl,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    `Sua permissão no estudo "${params.estudoNome}" (${params.estudoSigla}) foi atualizada para: ${params.papelLabel}.`,
    `Acesse em: ${params.studyUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function studyMemberRemovedTemplate(params: {
  nome: string;
  estudoNome: string;
  estudoSigla: string;
}): RenderedMail {
  const nome = params.nome || 'pesquisador(a)';
  const subject = `Acesso removido do estudo ${params.estudoSigla} — BioRehab Lab`;
  const html = wrapLayout({
    title: 'Permissão em estudo revogada',
    preheader: `Seu acesso ao estudo ${params.estudoSigla} foi revogado.`,
    bodyHtml: `<p style="margin:0 0 12px;">Olá, <strong>${escapeHtml(nome)}</strong>.</p>
      <p style="margin:0 0 12px;">Informamos que seu acesso ao estudo <strong>${escapeHtml(params.estudoNome)} (${escapeHtml(params.estudoSigla)})</strong> foi revogado por um administrador do projeto.</p>`,
  });
  const text = [
    `Olá, ${nome}.`,
    '',
    `Informamos que seu acesso ao estudo "${params.estudoNome}" (${params.estudoSigla}) foi revogado.`,
  ].join('\n');

  return { subject, html, text };
}

export function studyGovernanceAlertTemplate(params: {
  estudoNome: string;
  estudoSigla: string;
  eventoTitulo: string;
  detalhes: string;
  auditUrl: string;
}): RenderedMail {
  const subject = `[Auditoria ${params.estudoSigla}] ${params.eventoTitulo} — BioRehab Lab`;
  const html = wrapLayout({
    title: params.eventoTitulo,
    preheader: `Evento crítico registrado na auditoria do estudo ${params.estudoSigla}.`,
    bodyHtml: `<p style="margin:0 0 12px;">Um evento crítico de governança científica / LGPD foi registrado na trilha de auditoria do estudo <strong>${escapeHtml(params.estudoNome)} (${escapeHtml(params.estudoSigla)})</strong>:</p>
      <div style="margin:14px 0;padding:14px 16px;background:#fff6f5;border:1px solid #f3d7d3;border-radius:8px;color:#7a2722;font-size:13px;">
        ${escapeHtml(params.detalhes)}
      </div>
      <p style="margin:0 0 12px;">Consulte o Dossiê de Auditoria e Integridade para verificar o registro completo e o encadeamento SHA-256.</p>`,
    ctaLabel: 'Abrir auditoria do estudo',
    ctaUrl: params.auditUrl,
  });
  const text = [
    `[${params.estudoSigla}] ${params.eventoTitulo}`,
    '',
    `Estudo: ${params.estudoNome} (${params.estudoSigla})`,
    `Detalhes: ${params.detalhes}`,
    '',
    `Auditoria: ${params.auditUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function candidateReceiptTemplate(params: {
  estudoNome: string;
  estudoSigla: string;
  tcleVersao: string;
  tcleTexto?: string | null;
  tcleUrl?: string | null;
}): RenderedMail {
  const subject = `Confirmação de inscrição e TCLE (${params.estudoSigla}) — BioRehab Lab`;
  const tcleLinkBlock = params.tcleUrl
    ? `<p style="margin:10px 0;"><strong>Documento do TCLE:</strong> <a href="${escapeHtml(params.tcleUrl)}" style="color:#122B78;">${escapeHtml(params.tcleUrl)}</a></p>`
    : '';
  const tcleResumoBlock = params.tcleTexto
    ? `<div style="margin:14px 0;padding:14px;background:#f8fafd;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;white-space:pre-wrap;color:#334155;">${escapeHtml(params.tcleTexto)}</div>`
    : '';
  const html = wrapLayout({
    title: 'Inscrição recebida com sucesso',
    preheader: `Comprovante de inscrição e registro de TCLE (${params.tcleVersao}) em ${params.estudoNome}.`,
    bodyHtml: `<p style="margin:0 0 12px;">Obrigado pelo interesse em participar da pesquisa <strong>${escapeHtml(params.estudoNome)} (${escapeHtml(params.estudoSigla)})</strong>.</p>
      <p style="margin:0 0 12px;">Sua inscrição foi registrada junto com o aceite do Termo de Consentimento Livre e Esclarecido (<strong>TCLE versão ${escapeHtml(params.tcleVersao)}</strong>). Nossa equipe fará a análise de triagem e poderá entrar em contato.</p>
      ${tcleLinkBlock}
      ${tcleResumoBlock}
      <p style="margin:12px 0 0;font-size:12px;color:#5d6c80;">Você pode solicitar esclarecimentos ou a revogação do seu consentimento a qualquer momento diretamente à equipe responsável pela pesquisa.</p>`,
  });
  const text = [
    `Obrigado pelo interesse em participar de "${params.estudoNome}" (${params.estudoSigla}).`,
    `Sua inscrição foi registrada com o aceite do TCLE versão ${params.tcleVersao}.`,
    ...(params.tcleUrl ? [`Link do TCLE: ${params.tcleUrl}`] : []),
    ...(params.tcleTexto ? ['', 'Termo registrado:', params.tcleTexto] : []),
    '',
    'Nossa equipe analisará seus dados de triagem e poderá entrar em contato.',
  ].join('\n');

  return { subject, html, text };
}

export function newCandidateAlertTemplate(params: {
  estudoNome: string;
  estudoSigla: string;
  recruitmentUrl: string;
}): RenderedMail {
  const subject = `Novo candidato na triagem (${params.estudoSigla}) — BioRehab Lab`;
  const html = wrapLayout({
    title: 'Nova inscrição de triagem recebida',
    preheader: `Um novo voluntário se inscreveu no estudo ${params.estudoSigla}.`,
    bodyHtml: `<p style="margin:0 0 12px;">Uma nova inscrição pública foi registrada na fila de triagem do estudo <strong>${escapeHtml(params.estudoNome)} (${escapeHtml(params.estudoSigla)})</strong>.</p>
      <p style="margin:0 0 12px;">Por proteção à privacidade (LGPD), os dados do candidato estão disponíveis exclusivamente na plataforma autenticada para visualização e contato pela equipe autorizada.</p>`,
    ctaLabel: 'Abrir fila de recrutamento',
    ctaUrl: params.recruitmentUrl,
  });
  const text = [
    `Nova inscrição pública recebida no estudo "${params.estudoNome}" (${params.estudoSigla}).`,
    'Por proteção à privacidade (LGPD), acesse a plataforma para visualizar os dados e realizar o contato:',
    params.recruitmentUrl,
  ].join('\n');

  return { subject, html, text };
}
