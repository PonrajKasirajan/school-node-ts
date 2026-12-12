import { connect as netConnect, type Socket } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { getSettings } from '../db.ts';
import type {
  Admission,
  EmailMessage,
  EmailMessageStatus,
  EmailProvider,
  SchoolSettings,
  SendEmailInput,
  WhatsAppCategory,
} from '../types.ts';
import { formatSchoolSignature, renderTemplateVariables } from './whatsapp.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(email.trim());
}

export function buildMailtoLink(
  email: string,
  subject: string,
  body: string
): string {
  const clean = email.trim();
  if (!clean) return '';
  return `mailto:${clean}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildBrandedEmailHtml(
  settings: SchoolSettings,
  subject: string,
  bodyText: string
): string {
  const accent = settings.primary_color || '#2563eb';
  const logoHtml = settings.logo_url
    ? `<img src="${escapeHtml(settings.logo_url)}" alt="${escapeHtml(settings.school_name)}" style="width:48px;height:48px;border-radius:10px;object-fit:cover;margin-right:14px;" />`
    : '';
  const bodyHtml = escapeHtml(bodyText).replace(/\r?\n/g, '<br />');
  const addressLine = settings.school_address
    ? `<div>${escapeHtml(settings.school_address)}</div>`
    : '';
  const contactParts = [
    settings.school_phone ? `Tel: ${escapeHtml(settings.school_phone)}` : '',
    settings.school_email ? escapeHtml(settings.school_email) : '',
    settings.school_website ? escapeHtml(settings.school_website) : '',
  ]
    .filter(Boolean)
    .join(' &middot; ');

  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#f4f6fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="padding:18px 22px;background:${escapeHtml(accent)};color:#ffffff;display:flex;align-items:center;">
      ${logoHtml}
      <div>
        <div style="font-size:18px;font-weight:700;">${escapeHtml(settings.school_name)}</div>
        <div style="font-size:12px;opacity:0.9;">Academic Year ${escapeHtml(settings.academic_year)}</div>
      </div>
    </div>
    <div style="padding:22px;font-size:14px;line-height:1.6;">
      <div style="font-weight:600;margin-bottom:12px;color:#334155;">${escapeHtml(subject)}</div>
      <div>${bodyHtml}</div>
    </div>
    <div style="padding:14px 22px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
      <strong>${escapeHtml(settings.school_name)}</strong>
      ${addressLine}
      ${contactParts ? `<div>${contactParts}</div>` : ''}
    </div>
  </div>
</body>
</html>`;
}

export async function sendEmailMessage(
  db: DatabaseSync,
  tenantId: number,
  input: SendEmailInput
): Promise<EmailMessage> {
  const settings = getSettings(db, tenantId);
  const recipientEmail = (input.recipient_email ?? '').trim();
  if (!isValidEmail(recipientEmail)) {
    throw new Error('Valid recipient email address is required');
  }
  const subject = (input.subject ?? '').trim();
  if (!subject) {
    throw new Error('Email subject cannot be empty');
  }
  const bodyText = (input.message_body ?? '').trim();
  if (!bodyText) {
    throw new Error('Email message body cannot be empty');
  }

  const mailtoLink = buildMailtoLink(recipientEmail, subject, bodyText);
  const category: WhatsAppCategory = input.category ?? 'custom';
  const now = new Date().toISOString();

  let provider: EmailProvider = settings.email_mode;
  let status: EmailMessageStatus = 'delivered';
  let externalId = '';
  let errorMessage = '';

  if (settings.email_mode === 'smtp') {
    const htmlBody = buildBrandedEmailHtml(settings, subject, bodyText);
    const result = await sendViaSmtp(settings, recipientEmail, subject, bodyText, htmlBody);
    status = result.status;
    externalId = result.externalId;
    errorMessage = result.errorMessage;
  } else {
    provider = 'mock';
    status = 'delivered';
    externalId = `msg.mock.${Date.now()}.${Math.floor(Math.random() * 1000)}@schooldesk.local`;
  }

  const info = db
    .prepare(
      `INSERT INTO email_messages (
        tenant_id, admission_id, recipient_name, recipient_email, category, subject,
        message_body, provider, status, external_message_id, error_message, mailto_link, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      tenantId,
      input.admission_id ?? null,
      input.recipient_name.trim() || 'Parent',
      recipientEmail,
      category,
      subject,
      bodyText,
      provider,
      status,
      externalId,
      errorMessage,
      mailtoLink,
      now
    );

  return getEmailMessageById(db, tenantId, Number(info.lastInsertRowid))!;
}

async function sendViaSmtp(
  settings: SchoolSettings,
  toEmail: string,
  subject: string,
  bodyText: string,
  htmlBody: string
): Promise<{
  status: EmailMessageStatus;
  externalId: string;
  errorMessage: string;
}> {
  if (!settings.smtp_host || !settings.smtp_from) {
    return {
      status: 'failed',
      externalId: '',
      errorMessage:
        'SMTP host and From address are required. Configure them in Settings.',
    };
  }

  const host = settings.smtp_host.trim();
  const port = Number(settings.smtp_port || 587);
  const secure = settings.smtp_secure === 'true';
  const fromEmail = settings.smtp_from.trim();
  const messageId = `<${Date.now()}.${Math.floor(Math.random() * 100000)}@schooldesk>`;

  try {
    await runSmtpTransaction({
      host,
      port,
      secure,
      user: settings.smtp_user.trim(),
      pass: settings.smtp_pass,
      from: fromEmail,
      fromName: settings.school_name,
      to: toEmail,
      subject,
      body: bodyText,
      htmlBody,
      messageId,
    });
    return {
      status: 'sent',
      externalId: messageId,
      errorMessage: '',
    };
  } catch (err) {
    return {
      status: 'failed',
      externalId: '',
      errorMessage: err instanceof Error ? err.message : 'SMTP delivery failed',
    };
  }
}

function runSmtpTransaction(opts: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  body: string;
  htmlBody: string;
  messageId: string;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    let socket: Socket | TLSSocket;
    let settled = false;
    let buffer = '';
    let lineResolver: ((resp: { code: number; lines: string[] }) => void) | null = null;
    let lineRejecter: ((err: Error) => void) | null = null;
    let collectedLines: string[] = [];

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      if (lineRejecter) {
        const rej = lineRejecter;
        lineResolver = null;
        lineRejecter = null;
        rej(err);
      }
      try {
        socket?.destroy();
      } catch {
        // ignore
      }
      reject(err);
    };

    const attachDataHandlers = (sock: Socket | TLSSocket) => {
      sock.setTimeout(15000);
      sock.on('timeout', () => fail(new Error('SMTP connection timed out')));
      sock.on('error', (err) => fail(err));
      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx: number;
        while ((idx = buffer.indexOf('\r\n')) !== -1) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          collectedLines.push(line);
          if (/^\d{3} /.test(line)) {
            const code = Number(line.slice(0, 3));
            const lines = collectedLines;
            collectedLines = [];
            if (lineResolver) {
              const res = lineResolver;
              lineResolver = null;
              lineRejecter = null;
              res({ code, lines });
            }
          }
        }
      });
    };

    const readResponse = (): Promise<{ code: number; lines: string[] }> =>
      new Promise((res, rej) => {
        lineResolver = res;
        lineRejecter = rej;
      });

    const sendCommand = async (cmd: string, expectedCodes: number[]) => {
      socket.write(`${cmd}\r\n`);
      const resp = await readResponse();
      if (!expectedCodes.includes(resp.code)) {
        throw new Error(`SMTP error on "${cmd.split(' ')[0]}": ${resp.lines.join(' ')}`);
      }
      return resp;
    };

    const execute = async () => {
      const greeting = await readResponse();
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting: ${greeting.lines.join(' ')}`);
      }

      let ehlo = await sendCommand('EHLO schooldesk.local', [250]);

      if (!opts.secure && ehlo.lines.some((l) => l.toUpperCase().includes('STARTTLS'))) {
        await sendCommand('STARTTLS', [220]);
        socket.removeAllListeners('data');
        socket.removeAllListeners('error');
        socket.removeAllListeners('timeout');
        socket = await new Promise<TLSSocket>((res, rej) => {
          const tlsSock = tlsConnect(
            { socket, servername: opts.host },
            () => res(tlsSock)
          );
          tlsSock.once('error', rej);
        });
        attachDataHandlers(socket);
        ehlo = await sendCommand('EHLO schooldesk.local', [250]);
      }

      if (opts.user && opts.pass) {
        await sendCommand('AUTH LOGIN', [334]);
        await sendCommand(Buffer.from(opts.user).toString('base64'), [334]);
        await sendCommand(Buffer.from(opts.pass).toString('base64'), [235]);
      }

      await sendCommand(`MAIL FROM:<${opts.from}>`, [250]);
      await sendCommand(`RCPT TO:<${opts.to}>`, [250, 251]);
      await sendCommand('DATA', [354]);

      const boundary = `sd_alt_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
      const safeText = opts.body.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
      const safeHtml = opts.htmlBody.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
      const payload = [
        `From: "${opts.fromName.replace(/"/g, '')}" <${opts.from}>`,
        `To: <${opts.to}>`,
        `Subject: ${opts.subject.replace(/[\r\n]/g, ' ')}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: ${opts.messageId}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=UTF-8',
        '',
        safeText,
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset=UTF-8',
        '',
        safeHtml,
        '',
        `--${boundary}--`,
      ].join('\r\n');

      socket.write(`${payload}\r\n.\r\n`);
      const dataResp = await readResponse();
      if (dataResp.code !== 250) {
        throw new Error(`SMTP DATA rejected: ${dataResp.lines.join(' ')}`);
      }

      try {
        await sendCommand('QUIT', [221]);
      } catch {
        // ignore QUIT errors after 250 OK
      }

      if (!settled) {
        settled = true;
        socket.end();
        resolve();
      }
    };

    if (opts.secure) {
      socket = tlsConnect({ host: opts.host, port: opts.port, servername: opts.host }, () => {
        void execute().catch(fail);
      });
    } else {
      socket = netConnect({ host: opts.host, port: opts.port }, () => {
        void execute().catch(fail);
      });
    }
    attachDataHandlers(socket);
  });
}

export function getEmailMessageById(
  db: DatabaseSync,
  tenantId: number,
  id: number
): EmailMessage | null {
  const row = db
    .prepare(
      `SELECT e.*, a.student_name, a.grade
       FROM email_messages e
       LEFT JOIN admissions a ON a.id = e.admission_id AND a.tenant_id = e.tenant_id
       WHERE e.id = ? AND e.tenant_id = ?`
    )
    .get(id, tenantId) as EmailMessage | undefined;
  return row ?? null;
}

export function listEmailMessages(
  db: DatabaseSync,
  tenantId: number,
  filters: { category?: string; status?: string; admission_id?: number; search?: string } = {}
): EmailMessage[] {
  const clauses: string[] = ['e.tenant_id = ?'];
  const params: Array<string | number> = [tenantId];

  if (filters.category) {
    clauses.push('e.category = ?');
    params.push(filters.category);
  }
  if (filters.status) {
    clauses.push('e.status = ?');
    params.push(filters.status);
  }
  if (filters.admission_id) {
    clauses.push('e.admission_id = ?');
    params.push(filters.admission_id);
  }
  if (filters.search) {
    clauses.push(
      '(e.recipient_name LIKE ? OR e.recipient_email LIKE ? OR e.subject LIKE ? OR e.message_body LIKE ? OR a.student_name LIKE ?)'
    );
    const term = `%${filters.search}%`;
    params.push(term, term, term, term, term);
  }

  const where = `WHERE ${clauses.join(' AND ')}`;
  return db
    .prepare(
      `SELECT e.*, a.student_name, a.grade
       FROM email_messages e
       LEFT JOIN admissions a ON a.id = e.admission_id AND a.tenant_id = e.tenant_id
       ${where}
       ORDER BY e.sent_at DESC, e.id DESC`
    )
    .all(...params) as unknown as EmailMessage[];
}

export async function sendBulkEmail(
  db: DatabaseSync,
  tenantId: number,
  input: {
    target: 'all_enrolled' | 'all_admissions' | 'grade' | 'fee_defaulters';
    grade?: string;
    category?: WhatsAppCategory;
    subject: string;
    message_body: string;
  }
): Promise<{
  total: number;
  sent: number;
  failed: number;
  skipped_no_email: number;
  messages: EmailMessage[];
}> {
  if (!input.subject?.trim() || !input.message_body?.trim()) {
    throw new Error('Broadcast subject and message body are required');
  }

  let recipients: Admission[] = [];
  if (input.target === 'all_enrolled') {
    recipients = db
      .prepare(
        `SELECT * FROM admissions WHERE tenant_id = ? AND status = 'enrolled' ORDER BY grade, student_name`
      )
      .all(tenantId) as unknown as Admission[];
  } else if (input.target === 'all_admissions') {
    recipients = db
      .prepare(
        `SELECT * FROM admissions WHERE tenant_id = ? AND status != 'rejected' ORDER BY grade, student_name`
      )
      .all(tenantId) as unknown as Admission[];
  } else if (input.target === 'grade') {
    if (!input.grade) throw new Error('Grade is required for grade broadcast');
    recipients = db
      .prepare(
        `SELECT * FROM admissions WHERE tenant_id = ? AND grade = ? AND status != 'rejected' ORDER BY student_name`
      )
      .all(tenantId, input.grade) as unknown as Admission[];
  } else if (input.target === 'fee_defaulters') {
    recipients = db
      .prepare(
        `SELECT DISTINCT a.*
         FROM admissions a
         JOIN fee_invoices i ON i.admission_id = a.id AND i.tenant_id = a.tenant_id
         WHERE a.tenant_id = ? AND (i.total_amount - i.discount_amount - i.paid_amount) > 0
         ORDER BY a.grade, a.student_name`
      )
      .all(tenantId) as unknown as Admission[];
  }

  const settings = getSettings(db, tenantId);
  const messages: EmailMessage[] = [];
  let sent = 0;
  let failed = 0;
  let skippedNoEmail = 0;

  for (const adm of recipients) {
    if (!isValidEmail(adm.parent_email || '')) {
      skippedNoEmail++;
      continue;
    }
    const vars = {
      parent_name: adm.parent_name,
      student_name: adm.student_name,
      grade: adm.grade,
      application_no: adm.application_no,
      school_name: settings.school_name,
      school_address: settings.school_address,
      school_phone: settings.school_phone,
      school_email: settings.school_email,
      school_website: settings.school_website,
    };
    const msg = await sendEmailMessage(db, tenantId, {
      admission_id: adm.id,
      recipient_name: adm.parent_name,
      recipient_email: adm.parent_email,
      category: input.category ?? 'announcement',
      subject: renderTemplateVariables(input.subject, vars),
      message_body: renderTemplateVariables(input.message_body, vars),
    });
    messages.push(msg);
    if (msg.status === 'failed') failed++;
    else sent++;
  }

  return {
    total: recipients.length,
    sent,
    failed,
    skipped_no_email: skippedNoEmail,
    messages,
  };
}

export function buildAdmissionEmail(
  settings: SchoolSettings,
  adm: Admission,
  kind: 'received' | 'status_update'
): { subject: string; body: string } {
  const sig = formatSchoolSignature(settings);
  if (kind === 'received') {
    return {
      subject: `Admission Application Received: ${adm.student_name} (${adm.application_no})`,
      body: `Dear ${adm.parent_name},\n\nWe have received the admission application (${adm.application_no}) for ${adm.student_name} (${adm.grade}) at ${settings.school_name}.\nCurrent status: ${adm.status.replace('_', ' ').toUpperCase()}.\n\n${sig}`,
    };
  }
  if (adm.status === 'enrolled') {
    return {
      subject: `Enrollment Confirmed: ${adm.student_name} (${adm.application_no})`,
      body: `Dear ${adm.parent_name},\n\nWelcome to ${settings.school_name}! ${adm.student_name} (${adm.application_no}) is now officially ENROLLED in ${adm.grade}.\n\n${sig}`,
    };
  }
  if (adm.status === 'approved') {
    return {
      subject: `Admission Approved: ${adm.student_name} (${adm.application_no})`,
      body: `Congratulations ${adm.parent_name}!\n\nAdmission application ${adm.application_no} for ${adm.student_name} (${adm.grade}) at ${settings.school_name} has been APPROVED. Please complete the admission fee to confirm enrollment.\n\n${sig}`,
    };
  }
  return {
    subject: `Admission Status Update: ${adm.student_name} (${adm.application_no})`,
    body: `Dear ${adm.parent_name},\n\nThe admission status for ${adm.student_name} (${adm.application_no}) at ${settings.school_name} is now: ${adm.status.replace('_', ' ').toUpperCase()}.\n\n${sig}`,
  };
}
