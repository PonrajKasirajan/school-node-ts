import { DatabaseSync } from 'node:sqlite';
import { getSettings, updateSettings } from '../db.ts';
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
import { createInvoice, generateGradeInvoicesForAdmission } from './fees.ts';
import {
  buildAdmissionMessage,
  formatSchoolSignature,
  normalizeWhatsAppPhone,
  sendWhatsAppMessage,
} from './whatsapp.ts';

export function computeNextAcademicYear(year: string): string {
  const m = String(year || '').trim().match(/^(\d{4})\s*-\s*(\d{4})$/);
  if (m) {
    return `${Number(m[1]) + 1}-${Number(m[2]) + 1}`;
  }
  return `${new Date().getFullYear() + 1}-${new Date().getFullYear() + 2}`;
}

export function computePreviousAcademicYear(year: string): string {
  const m = String(year || '').trim().match(/^(\d{4})\s*-\s*(\d{4})$/);
  if (m) {
    return `${Number(m[1]) - 1}-${Number(m[2]) - 1}`;
  }
  return `${new Date().getFullYear() - 1}-${new Date().getFullYear()}`;
}

export function getNextGrade(currentGrade: string): string | null {
  const idx = (SCHOOL_GRADES as readonly string[]).indexOf(currentGrade);
  if (idx === -1 || idx >= SCHOOL_GRADES.length - 1) {
    return null;
  }
  return SCHOOL_GRADES[idx + 1];
}

function resolveBatch(raw: string | undefined, fallback: string): string {
  const val = (raw ?? '').trim() || fallback;
  if (val.length > 32) {
    throw new Error('Academic batch must be 32 characters or less');
  }
  return val;
}

function normalizeGradeValue(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  for (const g of SCHOOL_GRADES) {
    if (g.toLowerCase() === lower) return g;
  }
  if (/^(grade\s*)?([1-9]|1[0-2])$/i.test(cleaned)) {
    const num = cleaned.replace(/^grade\s*/i, '');
    return `Grade ${num}`;
  }
  if (lower === 'lkg' || lower === 'ukg' || lower === 'kindergarten') {
    return 'KG';
  }
  return null;
}

export function listAcademicBatches(db: DatabaseSync, tenantId: number): string[] {
  const settings = getSettings(db, tenantId);
  const rows = db
    .prepare('SELECT DISTINCT academic_batch FROM admissions WHERE tenant_id = ?')
    .all(tenantId) as Array<{ academic_batch: string }>;

  const set = new Set<string>([
    settings.academic_year,
    computePreviousAcademicYear(settings.academic_year),
    computeNextAcademicYear(settings.academic_year),
  ]);
  for (const r of rows) {
    if (r.academic_batch?.trim()) set.add(r.academic_batch.trim());
  }
  return Array.from(set).sort((a, b) => b.localeCompare(a));
}

function nextApplicationNo(db: DatabaseSync, tenantId: number): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare('SELECT COUNT(*) + 1 AS next_id FROM admissions WHERE tenant_id = ?')
    .get(tenantId) as { next_id: number };
  let seq = row.next_id;
  while (true) {
    const candidate = `ADM-${year}-${String(seq).padStart(4, '0')}`;
    const exists = db
      .prepare('SELECT 1 FROM admissions WHERE tenant_id = ? AND application_no = ?')
      .get(tenantId, candidate);
    if (!exists) return candidate;
    seq++;
  }
}

export function listAdmissions(
  db: DatabaseSync,
  tenantId: number,
  filters: { status?: string; grade?: string; academic_batch?: string; search?: string } = {}
): Admission[] {
  const clauses: string[] = ['tenant_id = ?'];
  const params: Array<string | number> = [tenantId];

  if (filters.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  if (filters.grade) {
    clauses.push('grade = ?');
    params.push(filters.grade);
  }
  if (filters.academic_batch) {
    clauses.push('academic_batch = ?');
    params.push(filters.academic_batch);
  }
  if (filters.search) {
    clauses.push(
      '(student_name LIKE ? OR parent_name LIKE ? OR application_no LIKE ? OR parent_phone LIKE ? OR academic_batch LIKE ?)'
    );
    const term = `%${filters.search}%`;
    params.push(term, term, term, term, term);
  }

  const where = `WHERE ${clauses.join(' AND ')}`;
  return db
    .prepare(`SELECT * FROM admissions ${where} ORDER BY applied_at DESC, id DESC`)
    .all(...params) as unknown as Admission[];
}

export function getAdmissionById(
  db: DatabaseSync,
  tenantId: number,
  id: number
): Admission | null {
  const row = db
    .prepare('SELECT * FROM admissions WHERE id = ? AND tenant_id = ?')
    .get(id, tenantId) as Admission | undefined;
  return row ?? null;
}

export async function createAdmission(
  db: DatabaseSync,
  tenantId: number,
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

  const settings = getSettings(db, tenantId);
  const now = new Date().toISOString();
  const status: AdmissionStatus = input.status ?? 'applied';
  const enrolledAt = status === 'enrolled' ? now : null;
  const academicBatch = resolveBatch(input.academic_batch, settings.academic_year);
  const customAppNo = input.application_no?.trim().toUpperCase();
  if (customAppNo) {
    const dupApp = db
      .prepare('SELECT 1 FROM admissions WHERE tenant_id = ? AND lower(application_no) = lower(?)')
      .get(tenantId, customAppNo);
    if (dupApp) {
      throw new Error(`Admission number "${customAppNo}" already exists`);
    }
  }
  const applicationNo = customAppNo || nextApplicationNo(db, tenantId);
  const rawWa = input.whatsapp_number?.trim() || input.parent_phone.trim();
  const normalizedWa = normalizeWhatsAppPhone(rawWa, settings.whatsapp_default_country_code);

  const info = db
    .prepare(
      `INSERT INTO admissions (
        tenant_id, application_no, student_name, dob, gender, grade, academic_batch, parent_name,
        parent_phone, whatsapp_number, parent_email, address, previous_school,
        status, notes, applied_at, enrolled_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      tenantId,
      applicationNo,
      input.student_name.trim(),
      input.dob?.trim() ?? '',
      input.gender?.trim() ?? '',
      grade,
      academicBatch,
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

  const admission = getAdmissionById(db, tenantId, Number(info.lastInsertRowid))!;

  let generatedInvoices: FeeInvoice[] = [];
  if (input.autoGenerateFees && (status === 'approved' || status === 'enrolled')) {
    generatedInvoices = generateGradeInvoicesForAdmission(db, tenantId, admission.id);
  }

  let whatsappMessage: WhatsAppMessage | null = null;
  if (input.sendWhatsAppWelcome && normalizedWa) {
    whatsappMessage = await sendWhatsAppMessage(db, tenantId, {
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
    emailMessage = await sendEmailMessage(db, tenantId, {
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
  tenantId: number,
  id: number,
  input: UpdateAdmissionInput
): Promise<{
  admission: Admission;
  generated_invoices: FeeInvoice[];
  whatsapp_message: WhatsAppMessage | null;
  email_message: EmailMessage | null;
}> {
  const existing = getAdmissionById(db, tenantId, id);
  if (!existing) {
    throw new Error('Admission record not found');
  }

  const settings = getSettings(db, tenantId);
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

  const nextBatch =
    input.academic_batch !== undefined
      ? resolveBatch(input.academic_batch, existing.academic_batch)
      : existing.academic_batch;

  db.prepare(
    `UPDATE admissions SET
      student_name = ?, dob = ?, gender = ?, grade = ?, academic_batch = ?, parent_name = ?,
      parent_phone = ?, whatsapp_number = ?, parent_email = ?, address = ?,
      previous_school = ?, status = ?, notes = ?, enrolled_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  ).run(
    input.student_name?.trim() ?? existing.student_name,
    input.dob?.trim() ?? existing.dob,
    input.gender?.trim() ?? existing.gender,
    input.grade?.trim() ?? existing.grade,
    nextBatch,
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
    id,
    tenantId
  );

  const updated = getAdmissionById(db, tenantId, id)!;

  let generatedInvoices: FeeInvoice[] = [];
  if (
    input.autoGenerateFees &&
    (updated.status === 'approved' || updated.status === 'enrolled')
  ) {
    generatedInvoices = generateGradeInvoicesForAdmission(db, tenantId, updated.id);
  }

  let whatsappMessage: WhatsAppMessage | null = null;
  if (input.sendWhatsAppStatusUpdate && updated.whatsapp_number) {
    whatsappMessage = await sendWhatsAppMessage(db, tenantId, {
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
    emailMessage = await sendEmailMessage(db, tenantId, {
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

export function deleteAdmission(db: DatabaseSync, tenantId: number, id: number): boolean {
  const info = db
    .prepare('DELETE FROM admissions WHERE id = ? AND tenant_id = ?')
    .run(id, tenantId);
  return info.changes > 0;
}

export async function promoteStudentsBatch(
  db: DatabaseSync,
  tenantId: number,
  input: {
    from_batch?: string;
    from_grade?: string;
    to_batch: string;
    admission_ids?: number[];
    autoGenerateFees?: boolean;
    includeOneTimeFees?: boolean;
    feeDueDate?: string;
    updateSchoolAcademicYear?: boolean;
    sendNotifications?: boolean;
  }
) {
  const settings = getSettings(db, tenantId);
  const toBatch = resolveBatch(input.to_batch, computeNextAcademicYear(settings.academic_year));
  if (!toBatch) {
    throw new Error('Target academic batch is required');
  }
  if (input.from_batch && input.from_batch.trim() === toBatch) {
    throw new Error('Target batch must be different from source batch');
  }

  let candidates: Admission[] = [];
  if (Array.isArray(input.admission_ids) && input.admission_ids.length > 0) {
    const cleanIds = input.admission_ids
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (cleanIds.length === 0) {
      throw new Error('No valid student IDs selected for promotion');
    }
    const placeholders = cleanIds.map(() => '?').join(',');
    candidates = db
      .prepare(
        `SELECT * FROM admissions
         WHERE tenant_id = ? AND id IN (${placeholders}) AND status = 'enrolled'
         ORDER BY id ASC`
      )
      .all(tenantId, ...cleanIds) as unknown as Admission[];
  } else {
    const clauses: string[] = ['tenant_id = ?', "status = 'enrolled'"];
    const params: Array<string | number> = [tenantId];
    if (input.from_batch?.trim()) {
      clauses.push('academic_batch = ?');
      params.push(input.from_batch.trim());
    }
    if (input.from_grade?.trim()) {
      clauses.push('grade = ?');
      params.push(input.from_grade.trim());
    }
    candidates = db
      .prepare(`SELECT * FROM admissions WHERE ${clauses.join(' AND ')} ORDER BY grade ASC, id ASC`)
      .all(...params) as unknown as Admission[];
  }

  if (candidates.length === 0) {
    throw new Error('No enrolled students found matching the selected batch/grade');
  }

  const now = new Date().toISOString();
  const promoted: Array<{ id: number; application_no: string; student_name: string; from_grade: string; to_grade: string }> = [];
  const graduated: Array<{ id: number; application_no: string; student_name: string; from_grade: string }> = [];
  const skipped: Array<{ id: number; application_no: string; student_name: string; reason: string }> = [];

  const updateStmt = db.prepare(
    `UPDATE admissions
     SET grade = ?, academic_batch = ?, status = ?, notes = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  );

  db.exec('BEGIN;');
  try {
    for (const adm of candidates) {
      if (adm.academic_batch === toBatch) {
        skipped.push({
          id: adm.id,
          application_no: adm.application_no,
          student_name: adm.student_name,
          reason: `Already in batch ${toBatch}`,
        });
        continue;
      }

      const nextGrade = getNextGrade(adm.grade);
      if (nextGrade === null) {
        const tag = `[Graduated from ${adm.grade} -> ${toBatch}]`;
        const nextNotes = adm.notes ? `${adm.notes}\n${tag}` : tag;
        updateStmt.run(adm.grade, toBatch, 'graduated', nextNotes, now, adm.id, tenantId);
        graduated.push({
          id: adm.id,
          application_no: adm.application_no,
          student_name: adm.student_name,
          from_grade: adm.grade,
        });
      } else {
        const tag = `[Promoted ${adm.grade} -> ${nextGrade} (${toBatch})]`;
        const nextNotes = adm.notes ? `${adm.notes}\n${tag}` : tag;
        updateStmt.run(nextGrade, toBatch, 'enrolled', nextNotes, now, adm.id, tenantId);
        promoted.push({
          id: adm.id,
          application_no: adm.application_no,
          student_name: adm.student_name,
          from_grade: adm.grade,
          to_grade: nextGrade,
        });
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  let generatedInvoicesCount = 0;
  if (input.autoGenerateFees !== false) {
    for (const item of promoted) {
      const createdInvs = generateGradeInvoicesForAdmission(
        db,
        tenantId,
        item.id,
        input.feeDueDate,
        {
          skipOneTime: !input.includeOneTimeFees,
          batchSuffix: toBatch,
        }
      );
      generatedInvoicesCount += createdInvs.length;
    }
  }

  if (input.updateSchoolAcademicYear) {
    updateSettings(db, tenantId, { academic_year: toBatch });
  }

  let notifiedCount = 0;
  if (input.sendNotifications) {
    const activeSettings = getSettings(db, tenantId);
    const sig = formatSchoolSignature(activeSettings);
    for (const item of promoted) {
      const adm = getAdmissionById(db, tenantId, item.id);
      if (!adm) continue;
      const bodyText = `Dear ${adm.parent_name}, congratulations! ${adm.student_name} (${adm.application_no}) has been promoted from ${item.from_grade} to ${item.to_grade} for Academic Batch ${toBatch}.\n\n${sig}`;
      if (adm.whatsapp_number) {
        await sendWhatsAppMessage(db, tenantId, {
          admission_id: adm.id,
          recipient_name: adm.parent_name,
          recipient_phone: adm.whatsapp_number,
          category: 'announcement',
          template_name: 'batch_promotion',
          message_body: bodyText,
        });
        notifiedCount++;
      }
      if (isValidEmail(adm.parent_email)) {
        await sendEmailMessage(db, tenantId, {
          admission_id: adm.id,
          recipient_name: adm.parent_name,
          recipient_email: adm.parent_email,
          category: 'announcement',
          subject: `Promotion Notice (${toBatch}): ${adm.student_name} — ${activeSettings.school_name}`,
          message_body: bodyText,
        });
      }
    }
    for (const item of graduated) {
      const adm = getAdmissionById(db, tenantId, item.id);
      if (!adm) continue;
      const bodyText = `Dear ${adm.parent_name}, congratulations! ${adm.student_name} (${adm.application_no}) has successfully completed ${item.from_grade} and graduated in ${toBatch}.\n\n${sig}`;
      if (adm.whatsapp_number) {
        await sendWhatsAppMessage(db, tenantId, {
          admission_id: adm.id,
          recipient_name: adm.parent_name,
          recipient_phone: adm.whatsapp_number,
          category: 'announcement',
          template_name: 'graduation_notice',
          message_body: bodyText,
        });
        notifiedCount++;
      }
    }
  }

  return {
    to_batch: toBatch,
    promoted_count: promoted.length,
    graduated_count: graduated.length,
    skipped_count: skipped.length,
    generated_invoices_count: generatedInvoicesCount,
    notified_count: notifiedCount,
    promoted_students: promoted,
    graduated_students: graduated,
    skipped_students: skipped,
  };
}

function parseCsvRows(csvText: string): string[][] {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"' && cleaned[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleaned[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) {
    rows.push(row);
  }
  return rows;
}

const HEADER_ALIASES: Record<string, string> = {
  applicationno: 'application_no',
  admissionno: 'application_no',
  admno: 'application_no',
  studentname: 'student_name',
  student: 'student_name',
  name: 'student_name',
  dob: 'dob',
  dateofbirth: 'dob',
  gender: 'gender',
  grade: 'grade',
  class: 'grade',
  academicbatch: 'academic_batch',
  academicyear: 'academic_batch',
  batch: 'academic_batch',
  year: 'academic_batch',
  parentname: 'parent_name',
  parent: 'parent_name',
  guardian: 'parent_name',
  guardianname: 'parent_name',
  parentphone: 'parent_phone',
  phone: 'parent_phone',
  mobile: 'parent_phone',
  whatsappnumber: 'whatsapp_number',
  whatsapp: 'whatsapp_number',
  parentemail: 'parent_email',
  email: 'parent_email',
  address: 'address',
  previousschool: 'previous_school',
  status: 'status',
  notes: 'notes',
  openingdue: 'opening_due',
  previousbalance: 'opening_due',
  dueamount: 'opening_due',
};

export interface ImportStudentRowInput {
  application_no?: string;
  student_name?: string;
  dob?: string;
  gender?: string;
  grade?: string;
  academic_batch?: string;
  parent_name?: string;
  parent_phone?: string;
  whatsapp_number?: string;
  parent_email?: string;
  address?: string;
  previous_school?: string;
  status?: string;
  notes?: string;
  opening_due?: number | string;
}

export function importPreviousStudents(
  db: DatabaseSync,
  tenantId: number,
  input: {
    csv_text?: string;
    students?: ImportStudentRowInput[];
    default_batch?: string;
    default_status?: AdmissionStatus;
    skip_duplicates?: boolean;
    autoGenerateFees?: boolean;
  }
) {
  const settings = getSettings(db, tenantId);
  const defaultBatch = resolveBatch(
    input.default_batch,
    computePreviousAcademicYear(settings.academic_year)
  );
  const defaultStatus: AdmissionStatus = input.default_status ?? 'enrolled';
  const skipDuplicates = input.skip_duplicates !== false;

  let rowsToImport: Array<{ rowNum: number; data: ImportStudentRowInput }> = [];

  if (Array.isArray(input.students) && input.students.length > 0) {
    rowsToImport = input.students.map((data, idx) => ({ rowNum: idx + 1, data }));
  } else if (typeof input.csv_text === 'string' && input.csv_text.trim()) {
    const parsed = parseCsvRows(input.csv_text);
    if (parsed.length < 2) {
      throw new Error('CSV must include a header row and at least one student row');
    }
    const headers = parsed[0].map((h) => {
      const key = h.toLowerCase().replace(/[^a-z0-9]/g, '');
      return HEADER_ALIASES[key] || key;
    });
    for (let i = 1; i < parsed.length; i++) {
      const rawRow = parsed[i];
      const obj: Record<string, string> = {};
      headers.forEach((col, colIdx) => {
        if (col && rawRow[colIdx] !== undefined) {
          obj[col] = rawRow[colIdx];
        }
      });
      rowsToImport.push({ rowNum: i + 1, data: obj as ImportStudentRowInput });
    }
  } else {
    throw new Error('Provide CSV data or student rows to import');
  }

  const validStatuses = new Set<string>([
    'applied',
    'under_review',
    'approved',
    'enrolled',
    'graduated',
    'left',
    'rejected',
  ]);
  const now = new Date().toISOString();

  const imported: Admission[] = [];
  const skipped: Array<{ row: number; reason: string; student_name: string }> = [];
  const errors: Array<{ row: number; error: string }> = [];

  const findDupByApp = db.prepare(
    'SELECT id FROM admissions WHERE tenant_id = ? AND lower(application_no) = lower(?)'
  );
  const findDupByNamePhone = db.prepare(
    'SELECT id FROM admissions WHERE tenant_id = ? AND lower(student_name) = lower(?) AND parent_phone = ? AND academic_batch = ?'
  );

  for (const item of rowsToImport) {
    const r = item.data;
    const studentName = String(r.student_name ?? '').trim();
    const parentName = String(r.parent_name ?? '').trim();
    const parentPhone = String(r.parent_phone ?? '').trim();
    const normalizedGrade = normalizeGradeValue(String(r.grade ?? ''));
    const batch = resolveBatch(r.academic_batch ? String(r.academic_batch) : undefined, defaultBatch);
    const rawStatus = String(r.status ?? defaultStatus).trim().toLowerCase();
    const status = (validStatuses.has(rawStatus) ? rawStatus : defaultStatus) as AdmissionStatus;
    const customAppNo = String(r.application_no ?? '').trim().toUpperCase();

    if (!studentName || !parentName || !parentPhone || !normalizedGrade) {
      errors.push({
        row: item.rowNum,
        error: `Missing or invalid required fields (student_name, valid grade, parent_name, parent_phone)`,
      });
      continue;
    }

    if (customAppNo && findDupByApp.get(tenantId, customAppNo)) {
      if (skipDuplicates) {
        skipped.push({
          row: item.rowNum,
          student_name: studentName,
          reason: `Admission No "${customAppNo}" already exists`,
        });
        continue;
      }
      errors.push({ row: item.rowNum, error: `Duplicate Admission No "${customAppNo}"` });
      continue;
    }

    if (findDupByNamePhone.get(tenantId, studentName, parentPhone, batch)) {
      if (skipDuplicates) {
        skipped.push({
          row: item.rowNum,
          student_name: studentName,
          reason: `Student "${studentName}" (${parentPhone}) already exists in batch ${batch}`,
        });
        continue;
      }
    }

    const appNo = customAppNo || nextApplicationNo(db, tenantId);
    const rawWa = String(r.whatsapp_number ?? '').trim() || parentPhone;
    const normalizedWa = normalizeWhatsAppPhone(rawWa, settings.whatsapp_default_country_code);
    const enrolledAt = status === 'enrolled' || status === 'graduated' ? now : null;
    const importNotes = String(r.notes ?? '').trim();

    const info = db
      .prepare(
        `INSERT INTO admissions (
          tenant_id, application_no, student_name, dob, gender, grade, academic_batch, parent_name,
          parent_phone, whatsapp_number, parent_email, address, previous_school,
          status, notes, applied_at, enrolled_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tenantId,
        appNo,
        studentName,
        String(r.dob ?? '').trim(),
        String(r.gender ?? '').trim(),
        normalizedGrade,
        batch,
        parentName,
        parentPhone,
        normalizedWa,
        String(r.parent_email ?? '').trim(),
        String(r.address ?? '').trim(),
        String(r.previous_school ?? '').trim(),
        status,
        importNotes ? `${importNotes} [Imported]` : '[Imported previous student]',
        now,
        enrolledAt,
        now
      );

    const createdAdm = getAdmissionById(db, tenantId, Number(info.lastInsertRowid))!;
    imported.push(createdAdm);

    const openingDue = Number(r.opening_due ?? 0);
    if (Number.isFinite(openingDue) && openingDue > 0) {
      createInvoice(db, tenantId, {
        admission_id: createdAdm.id,
        title: `Previous Balance Carry-Forward (${batch})`,
        total_amount: openingDue,
        discount_amount: 0,
      });
    }

    if (input.autoGenerateFees && (status === 'enrolled' || status === 'approved')) {
      generateGradeInvoicesForAdmission(db, tenantId, createdAdm.id, undefined, {
        batchSuffix: batch,
      });
    }
  }

  return {
    default_batch: defaultBatch,
    imported_count: imported.length,
    skipped_count: skipped.length,
    failed_count: errors.length,
    imported,
    skipped,
    errors,
  };
}

function nextTcNumber(db: DatabaseSync, tenantId: number): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare("SELECT COUNT(*) + 1 AS next_id FROM admissions WHERE tenant_id = ? AND tc_number != ''")
    .get(tenantId) as { next_id: number };
  let seq = row.next_id;
  while (true) {
    const candidate = `TC-${year}-${String(seq).padStart(4, '0')}`;
    const exists = db
      .prepare('SELECT 1 FROM admissions WHERE tenant_id = ? AND tc_number = ?')
      .get(tenantId, candidate);
    if (!exists) return candidate;
    seq++;
  }
}

export async function markStudentLeft(
  db: DatabaseSync,
  tenantId: number,
  admissionId: number,
  input: {
    left_date?: string;
    leaving_reason: string;
    conduct_remark?: string;
    tc_number?: string;
    force_with_dues?: boolean;
    sendNotification?: boolean;
  }
) {
  const existing = getAdmissionById(db, tenantId, admissionId);
  if (!existing) throw new Error('Admission record not found');

  const reason = (input.leaving_reason ?? '').trim();
  if (!reason) {
    throw new Error('Leaving / Transfer reason is required');
  }

  const pendingRow = db
    .prepare(
      `SELECT COALESCE(SUM(MAX(0, total_amount - discount_amount - paid_amount)), 0) AS due
       FROM fee_invoices
       WHERE tenant_id = ? AND admission_id = ?`
    )
    .get(tenantId, admissionId) as { due: number };
  const pendingDue = Number(pendingRow.due || 0);

  if (pendingDue > 0 && !input.force_with_dues) {
    throw new Error(
      `Cannot issue TC: student has pending fee dues of ${pendingDue}. Clear dues or check override option.`
    );
  }

  const leftDate = (input.left_date ?? '').trim() || new Date().toISOString().slice(0, 10);
  const conductRemark = (input.conduct_remark ?? '').trim() || 'Good';
  const tcNumber =
    input.tc_number?.trim().toUpperCase() || existing.tc_number || nextTcNumber(db, tenantId);
  const now = new Date().toISOString();
  const tag = `[Left ${leftDate} | ${tcNumber} | Reason: ${reason}]`;
  const nextNotes = existing.notes ? `${existing.notes}\n${tag}` : tag;

  db.prepare(
    `UPDATE admissions
     SET status = 'left', tc_number = ?, left_date = ?, leaving_reason = ?, conduct_remark = ?,
         notes = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  ).run(tcNumber, leftDate, reason, conductRemark, nextNotes, now, admissionId, tenantId);

  const updated = getAdmissionById(db, tenantId, admissionId)!;
  const settings = getSettings(db, tenantId);

  if (input.sendNotification && updated.whatsapp_number) {
    const sig = formatSchoolSignature(settings);
    await sendWhatsAppMessage(db, tenantId, {
      admission_id: updated.id,
      recipient_name: updated.parent_name,
      recipient_phone: updated.whatsapp_number,
      category: 'admission',
      template_name: 'tc_issued',
      message_body: `Dear ${updated.parent_name}, Transfer Certificate (${tcNumber}) has been issued for ${updated.student_name} (${updated.application_no}, ${updated.grade}) effective ${leftDate}.\n\n${sig}`,
    });
  }

  return {
    admission: updated,
    tc_number: tcNumber,
    pending_due: pendingDue,
  };
}

export function rejoinLeftStudent(
  db: DatabaseSync,
  tenantId: number,
  admissionId: number,
  targetGrade?: string
): Admission {
  const existing = getAdmissionById(db, tenantId, admissionId);
  if (!existing) throw new Error('Admission record not found');

  const nextGrade = targetGrade?.trim() || existing.grade;
  if (!(SCHOOL_GRADES as readonly string[]).includes(nextGrade)) {
    throw new Error(`Invalid class/grade "${nextGrade}"`);
  }
  const today = new Date().toISOString().slice(0, 10);
  const nextNotes = existing.notes
    ? `${existing.notes}\n[Rejoined / Restored to Enrolled on ${today}]`
    : `[Rejoined / Restored to Enrolled on ${today}]`;

  db.prepare(
    `UPDATE admissions
     SET status = 'enrolled', grade = ?, left_date = '', notes = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  ).run(nextGrade, nextNotes, new Date().toISOString(), admissionId, tenantId);

  return getAdmissionById(db, tenantId, admissionId)!;
}
