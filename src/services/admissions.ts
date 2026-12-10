import { DatabaseSync } from 'node:sqlite';
import { getSettings } from '../db.ts';
import {
  SCHOOL_GRADES,
  type Admission,
  type AdmissionStatus,
  type CreateAdmissionInput,
  type EmailMessage,
  type FeeInvoice,
  type UpdateAdmissionInput,
  type WhatsAppMessage,
} from '../types.ts';
import { buildAdmissionEmail, isValidEmail, sendEmailMessage } from './email.ts';
import { generateGradeInvoicesForAdmission } from './fees.ts';
import {
  buildAdmissionMessage,
  normalizeWhatsAppPhone,
  sendWhatsAppMessage,
} from './whatsapp.ts';

function nextApplicationNo(db: DatabaseSync): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM admissions')
    .get() as { next_id: number };
  let seq = row.next_id;
  while (true) {
    const candidate = `ADM-${year}-${String(seq).padStart(4, '0')}`;
    const exists = db
      .prepare('SELECT 1 FROM admissions WHERE application_no = ?')
      .get(candidate);
    if (!exists) return candidate;
    seq++;
  }
}

export function listAdmissions(
  db: DatabaseSync,
  filters: { status?: string; grade?: string; search?: string } = {}
): Admission[] {
  const clauses: string[] = [];
  const params: string[] = [];

  if (filters.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  if (filters.grade) {
    clauses.push('grade = ?');
    params.push(filters.grade);
  }
  if (filters.search) {
    clauses.push(
      '(student_name LIKE ? OR parent_name LIKE ? OR application_no LIKE ? OR parent_phone LIKE ?)'
    );
    const term = `%${filters.search}%`;
    params.push(term, term, term, term);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(`SELECT * FROM admissions ${where} ORDER BY applied_at DESC, id DESC`)
    .all(...params) as unknown as Admission[];
}

export function getAdmissionById(db: DatabaseSync, id: number): Admission | null {
  const row = db.prepare('SELECT * FROM admissions WHERE id = ?').get(id) as
    | Admission
    | undefined;
  return row ?? null;
}

export async function createAdmission(
  db: DatabaseSync,
  input: CreateAdmissionInput
): Promise<{
  admission: Admission;
  generated_invoices: FeeInvoice[];
  whatsapp_message: WhatsAppMessage | null;
  email_message: EmailMessage | null;
}> {
  if (!input.student_name?.trim() || !input.grade?.trim() || !input.parent_name?.trim() || !input.parent_phone?.trim()) {
    throw new Error('Student name, grade, parent name, and parent phone are required');
  }
  const grade = input.grade.trim();
  if (!(SCHOOL_GRADES as readonly string[]).includes(grade)) {
    throw new Error(`Invalid class/grade "${grade}". Please select from the dropdown list`);
  }

  const settings = getSettings(db);
  const now = new Date().toISOString();
  const status: AdmissionStatus = input.status ?? 'applied';
  const enrolledAt = status === 'enrolled' ? now : null;
  const applicationNo = nextApplicationNo(db);
  const rawWa = input.whatsapp_number?.trim() || input.parent_phone.trim();
  const normalizedWa = normalizeWhatsAppPhone(rawWa, settings.whatsapp_default_country_code);

  const info = db
    .prepare(
      `INSERT INTO admissions (
        application_no, student_name, dob, gender, grade, parent_name,
        parent_phone, whatsapp_number, parent_email, address, previous_school,
        status, notes, applied_at, enrolled_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      applicationNo,
      input.student_name.trim(),
      input.dob?.trim() ?? '',
      input.gender?.trim() ?? '',
      input.grade.trim(),
      input.parent_name.trim(),
      input.parent_phone.trim(),
      normalizedWa,
      input.parent_email?.trim() ?? '',
      input.address?.trim() ?? '',
      input.previous_school?.trim() ?? '',
      status,
      input.notes?.trim() ?? '',
      now,
      enrolledAt,
      now
    );

  const admission = getAdmissionById(db, Number(info.lastInsertRowid))!;

  let generatedInvoices: FeeInvoice[] = [];
  if (input.autoGenerateFees && (status === 'approved' || status === 'enrolled')) {
    generatedInvoices = generateGradeInvoicesForAdmission(db, admission.id);
  }

  let whatsappMessage: WhatsAppMessage | null = null;
  if (input.sendWhatsAppWelcome && normalizedWa) {
    whatsappMessage = await sendWhatsAppMessage(db, {
      admission_id: admission.id,
      recipient_name: admission.parent_name,
      recipient_phone: normalizedWa,
      category: 'admission',
      template_name: 'admission_received',
      message_body: buildAdmissionMessage(settings, admission, 'received'),
    });
  }

  let emailMessage: EmailMessage | null = null;
  if (input.sendEmailWelcome && isValidEmail(admission.parent_email)) {
    const emailContent = buildAdmissionEmail(settings, admission, 'received');
    emailMessage = await sendEmailMessage(db, {
      admission_id: admission.id,
      recipient_name: admission.parent_name,
      recipient_email: admission.parent_email,
      category: 'admission',
      subject: emailContent.subject,
      message_body: emailContent.body,
    });
  }

  return {
    admission,
    generated_invoices: generatedInvoices,
    whatsapp_message: whatsappMessage,
    email_message: emailMessage,
  };
}

export async function updateAdmission(
  db: DatabaseSync,
  id: number,
  input: UpdateAdmissionInput
): Promise<{
  admission: Admission;
  generated_invoices: FeeInvoice[];
  whatsapp_message: WhatsAppMessage | null;
  email_message: EmailMessage | null;
}> {
  const existing = getAdmissionById(db, id);
  if (!existing) {
    throw new Error('Admission record not found');
  }

  const settings = getSettings(db);
  const now = new Date().toISOString();
  const nextStatus = input.status ?? existing.status;
  const enrolledAt =
    nextStatus === 'enrolled'
      ? existing.enrolled_at ?? now
      : existing.enrolled_at;

  const rawWa =
    input.whatsapp_number !== undefined
      ? input.whatsapp_number.trim()
      : existing.whatsapp_number;
  const normalizedWa = normalizeWhatsAppPhone(rawWa, settings.whatsapp_default_country_code);

  if (input.grade !== undefined) {
    const nextGrade = input.grade.trim();
    if (!(SCHOOL_GRADES as readonly string[]).includes(nextGrade)) {
      throw new Error(`Invalid class/grade "${nextGrade}". Please select from the dropdown list`);
    }
  }

  db.prepare(
    `UPDATE admissions SET
      student_name = ?, dob = ?, gender = ?, grade = ?, parent_name = ?,
      parent_phone = ?, whatsapp_number = ?, parent_email = ?, address = ?,
      previous_school = ?, status = ?, notes = ?, enrolled_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    input.student_name?.trim() ?? existing.student_name,
    input.dob?.trim() ?? existing.dob,
    input.gender?.trim() ?? existing.gender,
    input.grade?.trim() ?? existing.grade,
    input.parent_name?.trim() ?? existing.parent_name,
    input.parent_phone?.trim() ?? existing.parent_phone,
    normalizedWa || existing.whatsapp_number,
    input.parent_email?.trim() ?? existing.parent_email,
    input.address?.trim() ?? existing.address,
    input.previous_school?.trim() ?? existing.previous_school,
    nextStatus,
    input.notes?.trim() ?? existing.notes,
    enrolledAt,
    now,
    id
  );

  const updated = getAdmissionById(db, id)!;

  let generatedInvoices: FeeInvoice[] = [];
  if (
    input.autoGenerateFees &&
    (updated.status === 'approved' || updated.status === 'enrolled')
  ) {
    generatedInvoices = generateGradeInvoicesForAdmission(db, updated.id);
  }

  let whatsappMessage: WhatsAppMessage | null = null;
  if (input.sendWhatsAppStatusUpdate && updated.whatsapp_number) {
    whatsappMessage = await sendWhatsAppMessage(db, {
      admission_id: updated.id,
      recipient_name: updated.parent_name,
      recipient_phone: updated.whatsapp_number,
      category: 'admission',
      template_name: `admission_${updated.status}`,
      message_body: buildAdmissionMessage(settings, updated, 'status_update'),
    });
  }

  let emailMessage: EmailMessage | null = null;
  if (input.sendEmailStatusUpdate && isValidEmail(updated.parent_email)) {
    const emailContent = buildAdmissionEmail(settings, updated, 'status_update');
    emailMessage = await sendEmailMessage(db, {
      admission_id: updated.id,
      recipient_name: updated.parent_name,
      recipient_email: updated.parent_email,
      category: 'admission',
      subject: emailContent.subject,
      message_body: emailContent.body,
    });
  }

  return {
    admission: updated,
    generated_invoices: generatedInvoices,
    whatsapp_message: whatsappMessage,
    email_message: emailMessage,
  };
}

export function deleteAdmission(db: DatabaseSync, id: number): boolean {
  const info = db.prepare('DELETE FROM admissions WHERE id = ?').run(id);
  return info.changes > 0;
}
