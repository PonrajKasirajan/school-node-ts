import { DatabaseSync } from 'node:sqlite';
import { getSettings } from '../db.ts';
import type {
  Admission,
  SchoolSettings,
  SendWhatsAppInput,
  WhatsAppCategory,
  WhatsAppMessage,
  WhatsAppMessageStatus,
  WhatsAppProvider,
} from '../types.ts';

export function normalizeWhatsAppPhone(
  rawPhone: string,
  defaultCountryCode: string
): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10 && defaultCountryCode) {
    return `${defaultCountryCode}${digits}`;
  }
  return digits;
}

export function buildWaMeLink(phoneDigits: string, message: string): string {
  const encoded = encodeURIComponent(message);
  return phoneDigits ? `https://wa.me/${phoneDigits}?text=${encoded}` : '';
}

export async function sendWhatsAppMessage(
  db: DatabaseSync,
  input: SendWhatsAppInput
): Promise<WhatsAppMessage> {
  const settings = getSettings(db);
  const normalizedPhone = normalizeWhatsAppPhone(
    input.recipient_phone,
    settings.whatsapp_default_country_code
  );
  if (!normalizedPhone) {
    throw new Error('Valid WhatsApp phone number is required');
  }
  if (!input.message_body || !input.message_body.trim()) {
    throw new Error('Message body cannot be empty');
  }

  const bodyText = input.message_body.trim();
  const waMeLink = buildWaMeLink(normalizedPhone, bodyText);
  const category: WhatsAppCategory = input.category ?? 'custom';
  const templateName = input.template_name ?? '';
  const now = new Date().toISOString();

  let provider: WhatsAppProvider = settings.whatsapp_mode;
  let status: WhatsAppMessageStatus = 'delivered';
  let externalId = '';
  let errorMessage = '';

  if (settings.whatsapp_mode === 'cloud_api') {
    const result = await sendViaMetaCloudApi(settings, normalizedPhone, bodyText);
    status = result.status;
    externalId = result.externalId;
    errorMessage = result.errorMessage;
  } else {
    provider = 'mock';
    status = 'delivered';
    externalId = `wamid.mock.${Date.now()}.${Math.floor(Math.random() * 1000)}`;
  }

  const stmt = db.prepare(`
    INSERT INTO whatsapp_messages (
      admission_id, recipient_name, recipient_phone, category, template_name,
      message_body, provider, status, external_message_id, error_message, wa_me_link, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const info = stmt.run(
    input.admission_id ?? null,
    input.recipient_name,
    normalizedPhone,
    category,
    templateName,
    bodyText,
    provider,
    status,
    externalId,
    errorMessage,
    waMeLink,
    now
  );

  return getWhatsAppMessageById(db, Number(info.lastInsertRowid))!;
}

async function sendViaMetaCloudApi(
  settings: SchoolSettings,
  toPhone: string,
  text: string
): Promise<{
  status: WhatsAppMessageStatus;
  externalId: string;
  errorMessage: string;
}> {
  if (!settings.whatsapp_phone_number_id || !settings.whatsapp_access_token) {
    return {
      status: 'failed',
      externalId: '',
      errorMessage:
        'WhatsApp Cloud API credentials are missing. Configure Phone Number ID and Access Token in Settings.',
    };
  }

  const version = settings.whatsapp_api_version || 'v21.0';
  const url = `https://graph.facebook.com/${version}/${settings.whatsapp_phone_number_id}/messages`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.whatsapp_access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toPhone,
        type: 'text',
        text: {
          preview_url: false,
          body: text,
        },
      }),
    });

    const data = (await res.json()) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        status: 'failed',
        externalId: '',
        errorMessage: data.error?.message ?? `HTTP ${res.status}`,
      };
    }

    return {
      status: 'sent',
      externalId: data.messages?.[0]?.id ?? '',
      errorMessage: '',
    };
  } catch (err) {
    return {
      status: 'failed',
      externalId: '',
      errorMessage: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function getWhatsAppMessageById(
  db: DatabaseSync,
  id: number
): WhatsAppMessage | null {
  const row = db
    .prepare(
      `SELECT w.*, a.student_name, a.grade
       FROM whatsapp_messages w
       LEFT JOIN admissions a ON a.id = w.admission_id
       WHERE w.id = ?`
    )
    .get(id) as WhatsAppMessage | undefined;
  return row ?? null;
}

export function listWhatsAppMessages(
  db: DatabaseSync,
  filters: { category?: string; status?: string; admission_id?: number; search?: string } = {}
): WhatsAppMessage[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.category) {
    clauses.push('w.category = ?');
    params.push(filters.category);
  }
  if (filters.status) {
    clauses.push('w.status = ?');
    params.push(filters.status);
  }
  if (filters.admission_id) {
    clauses.push('w.admission_id = ?');
    params.push(filters.admission_id);
  }
  if (filters.search) {
    clauses.push(
      '(w.recipient_name LIKE ? OR w.recipient_phone LIKE ? OR w.message_body LIKE ? OR a.student_name LIKE ?)'
    );
    const term = `%${filters.search}%`;
    params.push(term, term, term, term);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT w.*, a.student_name, a.grade
       FROM whatsapp_messages w
       LEFT JOIN admissions a ON a.id = w.admission_id
       ${where}
       ORDER BY w.sent_at DESC, w.id DESC`
    )
    .all(...params) as unknown as WhatsAppMessage[];
}

export interface BulkBroadcastInput {
  target: 'all_enrolled' | 'all_admissions' | 'grade' | 'fee_defaulters';
  grade?: string;
  category?: WhatsAppCategory;
  template_name?: string;
  message_body: string;
}

export async function sendBulkWhatsApp(
  db: DatabaseSync,
  input: BulkBroadcastInput
): Promise<{
  total: number;
  sent: number;
  failed: number;
  messages: WhatsAppMessage[];
}> {
  if (!input.message_body?.trim()) {
    throw new Error('Broadcast message body is required');
  }

  let recipients: Admission[] = [];
  if (input.target === 'all_enrolled') {
    recipients = db
      .prepare(`SELECT * FROM admissions WHERE status = 'enrolled' ORDER BY grade, student_name`)
      .all() as unknown as Admission[];
  } else if (input.target === 'all_admissions') {
    recipients = db
      .prepare(`SELECT * FROM admissions WHERE status != 'rejected' ORDER BY grade, student_name`)
      .all() as unknown as Admission[];
  } else if (input.target === 'grade') {
    if (!input.grade) throw new Error('Grade is required for grade broadcast');
    recipients = db
      .prepare(
        `SELECT * FROM admissions WHERE grade = ? AND status != 'rejected' ORDER BY student_name`
      )
      .all(input.grade) as unknown as Admission[];
  } else if (input.target === 'fee_defaulters') {
    recipients = db
      .prepare(
        `SELECT DISTINCT a.*
         FROM admissions a
         JOIN fee_invoices i ON i.admission_id = a.id
         WHERE (i.total_amount - i.discount_amount - i.paid_amount) > 0
         ORDER BY a.grade, a.student_name`
      )
      .all() as unknown as Admission[];
  }

  const settings = getSettings(db);
  const messages: WhatsAppMessage[] = [];
  let sent = 0;
  let failed = 0;

  for (const adm of recipients) {
    const personalized = renderTemplateVariables(input.message_body, {
      parent_name: adm.parent_name,
      student_name: adm.student_name,
      grade: adm.grade,
      application_no: adm.application_no,
      school_name: settings.school_name,
    });
    const msg = await sendWhatsAppMessage(db, {
      admission_id: adm.id,
      recipient_name: adm.parent_name,
      recipient_phone: adm.whatsapp_number || adm.parent_phone,
      category: input.category ?? 'announcement',
      template_name: input.template_name ?? 'bulk_broadcast',
      message_body: personalized,
    });
    messages.push(msg);
    if (msg.status === 'failed') failed++;
    else sent++;
  }

  return {
    total: recipients.length,
    sent,
    failed,
    messages,
  };
}

export function renderTemplateVariables(
  template: string,
  vars: Record<string, string>
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => vars[key] ?? '');
}

export function buildAdmissionMessage(
  settings: SchoolSettings,
  adm: Admission,
  kind: 'received' | 'status_update'
): string {
  if (kind === 'received') {
    return `Dear ${adm.parent_name}, we have received the admission application (${adm.application_no}) for ${adm.student_name} (${adm.grade}) at ${settings.school_name}. Current status: ${adm.status.replace('_', ' ').toUpperCase()}.`;
  }
  if (adm.status === 'enrolled') {
    return `Dear ${adm.parent_name}, welcome to ${settings.school_name}! ${adm.student_name} (${adm.application_no}) is now officially ENROLLED in ${adm.grade}.`;
  }
  if (adm.status === 'approved') {
    return `Congratulations ${adm.parent_name}! Admission application ${adm.application_no} for ${adm.student_name} (${adm.grade}) at ${settings.school_name} has been APPROVED. Please complete the admission fee to confirm enrollment.`;
  }
  return `Dear ${adm.parent_name}, the admission status for ${adm.student_name} (${adm.application_no}) at ${settings.school_name} is now: ${adm.status.replace('_', ' ').toUpperCase()}.`;
}
