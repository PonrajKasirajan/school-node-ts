import { DatabaseSync } from 'node:sqlite';
import { getSettings } from '../db.ts';
import {
  SCHOOL_GRADES,
  type Admission,
  type EmailMessage,
  type FeeFrequency,
  type FeeInvoice,
  type FeePayment,
  type FeeStructure,
  type InvoiceStatus,
  type PaymentMethod,
  type WhatsAppMessage,
} from '../types.ts';
import { isValidEmail, sendEmailMessage } from './email.ts';
import { formatSchoolSignature, sendWhatsAppMessage } from './whatsapp.ts';

function nextCode(
  db: DatabaseSync,
  tenantId: number,
  table: 'fee_invoices' | 'fee_payments',
  col: 'invoice_no' | 'receipt_no',
  prefix: string
): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare(`SELECT COUNT(*) + 1 AS next_id FROM ${table} WHERE tenant_id = ?`)
    .get(tenantId) as { next_id: number };
  let seq = row.next_id;
  while (true) {
    const candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
    const exists = db
      .prepare(`SELECT 1 FROM ${table} WHERE tenant_id = ? AND ${col} = ?`)
      .get(tenantId, candidate);
    if (!exists) return candidate;
    seq++;
  }
}

export function computeInvoiceStatus(
  totalAmount: number,
  discountAmount: number,
  paidAmount: number,
  dueDate: string
): InvoiceStatus {
  const net = Math.max(0, totalAmount - discountAmount);
  if (paidAmount >= net) return 'paid';
  const today = new Date().toISOString().slice(0, 10);
  if (dueDate && dueDate < today) return 'overdue';
  if (paidAmount > 0) return 'partial';
  return 'unpaid';
}

export function listFeeStructures(
  db: DatabaseSync,
  tenantId: number,
  grade?: string
): FeeStructure[] {
  if (grade) {
    return db
      .prepare('SELECT * FROM fee_structures WHERE tenant_id = ? AND grade = ? ORDER BY id ASC')
      .all(tenantId, grade) as unknown as FeeStructure[];
  }
  return db
    .prepare('SELECT * FROM fee_structures WHERE tenant_id = ? ORDER BY grade ASC, id ASC')
    .all(tenantId) as unknown as FeeStructure[];
}

export function createFeeStructure(
  db: DatabaseSync,
  tenantId: number,
  input: {
    grade: string;
    title: string;
    amount: number;
    frequency?: FeeFrequency;
    is_mandatory?: boolean;
  }
): FeeStructure {
  const grade = input.grade?.trim() ?? '';
  const title = input.title?.trim() ?? '';
  if (!grade || !title) {
    throw new Error('Grade and fee title are required');
  }
  if (!(SCHOOL_GRADES as readonly string[]).includes(grade)) {
    throw new Error(`Invalid class/grade "${grade}". Please select from the dropdown list`);
  }
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Fee amount must be greater than 0');
  }

  const existing = db
    .prepare(
      'SELECT id FROM fee_structures WHERE tenant_id = ? AND lower(trim(grade)) = lower(?) AND lower(trim(title)) = lower(?)'
    )
    .get(tenantId, grade, title) as { id: number } | undefined;
  if (existing) {
    throw new Error(`Fee structure "${title}" already exists for ${grade}`);
  }

  const info = db
    .prepare(
      'INSERT INTO fee_structures (tenant_id, grade, title, amount, frequency, is_mandatory) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(
      tenantId,
      grade,
      title,
      amount,
      input.frequency ?? 'annual',
      input.is_mandatory === false ? 0 : 1
    );

  return db
    .prepare('SELECT * FROM fee_structures WHERE id = ? AND tenant_id = ?')
    .get(Number(info.lastInsertRowid), tenantId) as unknown as FeeStructure;
}

export function deleteFeeStructure(db: DatabaseSync, tenantId: number, id: number): boolean {
  const info = db
    .prepare('DELETE FROM fee_structures WHERE id = ? AND tenant_id = ?')
    .run(id, tenantId);
  return info.changes > 0;
}

export function listInvoices(
  db: DatabaseSync,
  tenantId: number,
  filters: { admission_id?: number; status?: string; grade?: string; search?: string } = {}
): FeeInvoice[] {
  const clauses: string[] = ['i.tenant_id = ?'];
  const params: Array<string | number> = [tenantId];

  if (filters.admission_id) {
    clauses.push('i.admission_id = ?');
    params.push(filters.admission_id);
  }
  if (filters.status) {
    clauses.push('i.status = ?');
    params.push(filters.status);
  }
  if (filters.grade) {
    clauses.push('a.grade = ?');
    params.push(filters.grade);
  }
  if (filters.search) {
    clauses.push(
      '(i.invoice_no LIKE ? OR i.title LIKE ? OR a.student_name LIKE ? OR a.application_no LIKE ?)'
    );
    const term = `%${filters.search}%`;
    params.push(term, term, term, term);
  }

  const where = `WHERE ${clauses.join(' AND ')}`;
  return db
    .prepare(
      `SELECT i.*,
              a.student_name, a.application_no, a.grade, a.parent_name, a.whatsapp_number, a.parent_email,
              MAX(0, i.total_amount - i.discount_amount - i.paid_amount) AS balance_amount
       FROM fee_invoices i
       JOIN admissions a ON a.id = i.admission_id AND a.tenant_id = i.tenant_id
       ${where}
       ORDER BY i.created_at DESC, i.id DESC`
    )
    .all(...params) as unknown as FeeInvoice[];
}

export function getInvoiceById(
  db: DatabaseSync,
  tenantId: number,
  id: number
): FeeInvoice | null {
  const row = db
    .prepare(
      `SELECT i.*,
              a.student_name, a.application_no, a.grade, a.parent_name, a.whatsapp_number, a.parent_email,
              MAX(0, i.total_amount - i.discount_amount - i.paid_amount) AS balance_amount
       FROM fee_invoices i
       JOIN admissions a ON a.id = i.admission_id AND a.tenant_id = i.tenant_id
       WHERE i.id = ? AND i.tenant_id = ?`
    )
    .get(id, tenantId) as FeeInvoice | undefined;
  return row ?? null;
}

export function createInvoice(
  db: DatabaseSync,
  tenantId: number,
  input: {
    admission_id: number;
    title: string;
    total_amount: number;
    discount_amount?: number;
    due_date?: string;
  }
): FeeInvoice {
  const admission = db
    .prepare('SELECT id FROM admissions WHERE id = ? AND tenant_id = ?')
    .get(input.admission_id, tenantId) as { id: number } | undefined;
  if (!admission) {
    throw new Error('Student admission record not found');
  }

  const totalAmount = Number(input.total_amount);
  const discountAmount = Math.max(0, Number(input.discount_amount ?? 0));
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    throw new Error('Total amount must be greater than 0');
  }
  if (discountAmount > totalAmount) {
    throw new Error('Discount amount cannot exceed total amount');
  }
  if (!input.title?.trim()) {
    throw new Error('Invoice title is required');
  }

  const defaultDue = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10);
  const dueDate = input.due_date || defaultDue;
  const status = computeInvoiceStatus(totalAmount, discountAmount, 0, dueDate);
  const invoiceNo = nextCode(db, tenantId, 'fee_invoices', 'invoice_no', 'INV');
  const now = new Date().toISOString();

  const info = db
    .prepare(
      `INSERT INTO fee_invoices (
        tenant_id, invoice_no, admission_id, title, total_amount, discount_amount,
        paid_amount, due_date, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    )
    .run(
      tenantId,
      invoiceNo,
      input.admission_id,
      input.title.trim(),
      totalAmount,
      discountAmount,
      dueDate,
      status,
      now
    );

  return getInvoiceById(db, tenantId, Number(info.lastInsertRowid))!;
}

export function updateInvoice(
  db: DatabaseSync,
  tenantId: number,
  id: number,
  input: {
    title?: string;
    total_amount?: number;
    discount_amount?: number;
    due_date?: string;
  }
): FeeInvoice {
  const existing = getInvoiceById(db, tenantId, id);
  if (!existing) {
    throw new Error('Fee invoice not found');
  }

  const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
  const nextTotal =
    input.total_amount !== undefined ? Number(input.total_amount) : existing.total_amount;
  const nextDiscount =
    input.discount_amount !== undefined
      ? Math.max(0, Number(input.discount_amount))
      : existing.discount_amount;
  const nextDue = input.due_date !== undefined ? input.due_date : existing.due_date;

  if (!nextTitle) {
    throw new Error('Invoice title is required');
  }
  if (!Number.isFinite(nextTotal) || nextTotal <= 0) {
    throw new Error('Total amount must be greater than 0');
  }
  if (nextDiscount > nextTotal) {
    throw new Error('Discount amount cannot exceed total amount');
  }
  if (nextTotal - nextDiscount < existing.paid_amount) {
    throw new Error(
      `Net fee (${nextTotal - nextDiscount}) cannot be less than already paid amount (${existing.paid_amount})`
    );
  }

  const nextStatus = computeInvoiceStatus(
    nextTotal,
    nextDiscount,
    existing.paid_amount,
    nextDue
  );

  db.prepare(
    `UPDATE fee_invoices
     SET title = ?, total_amount = ?, discount_amount = ?, due_date = ?, status = ?
     WHERE id = ? AND tenant_id = ?`
  ).run(nextTitle, nextTotal, nextDiscount, nextDue, nextStatus, id, tenantId);

  return getInvoiceById(db, tenantId, id)!;
}

export function deleteInvoice(db: DatabaseSync, tenantId: number, id: number): boolean {
  const existing = getInvoiceById(db, tenantId, id);
  if (!existing) {
    return false;
  }
  if (existing.paid_amount > 0) {
    throw new Error('Cannot delete invoice with recorded payments');
  }
  const info = db
    .prepare('DELETE FROM fee_invoices WHERE id = ? AND tenant_id = ?')
    .run(id, tenantId);
  return info.changes > 0;
}

export async function sendInvoiceNoticeWhatsApp(
  db: DatabaseSync,
  tenantId: number,
  invoiceId: number
): Promise<WhatsAppMessage> {
  const invoice = getInvoiceById(db, tenantId, invoiceId);
  if (!invoice) {
    throw new Error('Invoice not found');
  }
  const settings = getSettings(db, tenantId);
  const net = Math.max(0, invoice.total_amount - invoice.discount_amount);
  const sig = formatSchoolSignature(settings);
  const text = `Dear ${invoice.parent_name ?? 'Parent'}, a fee item "${invoice.title}" (${invoice.invoice_no}) of ${settings.currency_symbol}${net.toLocaleString('en-IN')} has been added for ${invoice.student_name} (${invoice.grade}), due ${invoice.due_date}.\n\n${sig}`;

  return sendWhatsAppMessage(db, tenantId, {
    admission_id: invoice.admission_id,
    recipient_name: invoice.parent_name ?? 'Parent',
    recipient_phone: invoice.whatsapp_number ?? '',
    category: 'fee_reminder',
    template_name: 'special_fee_notice',
    message_body: text,
  });
}

export function generateGradeInvoicesForAdmission(
  db: DatabaseSync,
  tenantId: number,
  admissionId: number,
  dueDate?: string,
  options: { skipOneTime?: boolean; batchSuffix?: string } = {}
): FeeInvoice[] {
  const adm = db
    .prepare('SELECT * FROM admissions WHERE id = ? AND tenant_id = ?')
    .get(admissionId, tenantId) as Admission | undefined;
  if (!adm) throw new Error('Admission not found');

  const structures = db
    .prepare('SELECT * FROM fee_structures WHERE tenant_id = ? AND grade = ? AND is_mandatory = 1')
    .all(tenantId, adm.grade) as unknown as FeeStructure[];

  const existingTitles = new Set(
    (
      db
        .prepare('SELECT title FROM fee_invoices WHERE tenant_id = ? AND admission_id = ?')
        .all(tenantId, admissionId) as Array<{ title: string }>
    ).map((r) => r.title)
  );

  const created: FeeInvoice[] = [];
  for (const s of structures) {
    if (options.skipOneTime && s.frequency === 'one_time') continue;
    const invoiceTitle = options.batchSuffix ? `${s.title} (${options.batchSuffix})` : s.title;
    if (existingTitles.has(invoiceTitle)) continue;
    existingTitles.add(invoiceTitle);
    created.push(
      createInvoice(db, tenantId, {
        admission_id: admissionId,
        title: invoiceTitle,
        total_amount: s.amount,
        discount_amount: 0,
        due_date: dueDate,
      })
    );
  }
  return created;
}

export async function recordPayment(
  db: DatabaseSync,
  tenantId: number,
  input: {
    invoice_id: number;
    amount: number;
    payment_method?: PaymentMethod;
    reference_no?: string;
    notes?: string;
    sendWhatsAppReceipt?: boolean;
    sendEmailReceipt?: boolean;
  }
): Promise<{
  payment: FeePayment;
  invoice: FeeInvoice;
  whatsapp_message: WhatsAppMessage | null;
  email_message: EmailMessage | null;
}> {
  const invoice = getInvoiceById(db, tenantId, input.invoice_id);
  if (!invoice) {
    throw new Error('Fee invoice not found');
  }

  const amount = Number(input.amount);
  const balance = Math.max(
    0,
    invoice.total_amount - invoice.discount_amount - invoice.paid_amount
  );
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Payment amount must be greater than 0');
  }
  if (amount > balance + 0.001) {
    throw new Error(`Payment amount (${amount}) exceeds remaining balance (${balance})`);
  }

  const receiptNo = nextCode(db, tenantId, 'fee_payments', 'receipt_no', 'RCPT');
  const now = new Date().toISOString();
  const newPaid = Number((invoice.paid_amount + amount).toFixed(2));
  const newStatus = computeInvoiceStatus(
    invoice.total_amount,
    invoice.discount_amount,
    newPaid,
    invoice.due_date
  );

  const insertInfo = db
    .prepare(
      `INSERT INTO fee_payments (
        tenant_id, receipt_no, invoice_id, admission_id, amount, payment_method, reference_no, notes, paid_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      tenantId,
      receiptNo,
      invoice.id,
      invoice.admission_id,
      amount,
      input.payment_method ?? 'cash',
      input.reference_no?.trim() ?? '',
      input.notes?.trim() ?? '',
      now
    );

  db.prepare('UPDATE fee_invoices SET paid_amount = ?, status = ? WHERE id = ? AND tenant_id = ?').run(
    newPaid,
    newStatus,
    invoice.id,
    tenantId
  );

  const payment = db
    .prepare(
      `SELECT p.*, a.student_name, a.application_no, a.grade, i.invoice_no, i.title AS invoice_title
       FROM fee_payments p
       JOIN admissions a ON a.id = p.admission_id AND a.tenant_id = p.tenant_id
       JOIN fee_invoices i ON i.id = p.invoice_id AND i.tenant_id = p.tenant_id
       WHERE p.id = ? AND p.tenant_id = ?`
    )
    .get(Number(insertInfo.lastInsertRowid), tenantId) as unknown as FeePayment;

  const updatedInvoice = getInvoiceById(db, tenantId, invoice.id)!;
  const settings = getSettings(db, tenantId);
  const sig = formatSchoolSignature(settings);

  let whatsappMessage: WhatsAppMessage | null = null;
  if (input.sendWhatsAppReceipt && updatedInvoice.whatsapp_number) {
    const remaining = updatedInvoice.balance_amount ?? 0;
    const text = `Thank you ${updatedInvoice.parent_name ?? 'Parent'}! Received ${settings.currency_symbol}${amount.toLocaleString('en-IN')} for ${updatedInvoice.student_name} (Receipt ${receiptNo}, Invoice ${updatedInvoice.invoice_no}). Remaining balance: ${settings.currency_symbol}${remaining.toLocaleString('en-IN')}.\n\n${sig}`;

    whatsappMessage = await sendWhatsAppMessage(db, tenantId, {
      admission_id: updatedInvoice.admission_id,
      recipient_name: updatedInvoice.parent_name ?? 'Parent',
      recipient_phone: updatedInvoice.whatsapp_number,
      category: 'fee_receipt',
      template_name: 'payment_receipt',
      message_body: text,
    });
  }

  let emailMessage: EmailMessage | null = null;
  if (input.sendEmailReceipt && isValidEmail(updatedInvoice.parent_email ?? '')) {
    const remaining = updatedInvoice.balance_amount ?? 0;
    const subject = `Fee Payment Receipt ${receiptNo} — ${updatedInvoice.student_name}`;
    const body = `Dear ${updatedInvoice.parent_name ?? 'Parent'},\n\nThank you for your payment of ${settings.currency_symbol}${amount.toLocaleString('en-IN')} for ${updatedInvoice.student_name} (${updatedInvoice.grade}).\n\nReceipt No: ${receiptNo}\nInvoice: ${updatedInvoice.invoice_no} (${updatedInvoice.title})\nRemaining Balance: ${settings.currency_symbol}${remaining.toLocaleString('en-IN')}\n\n${sig}`;

    emailMessage = await sendEmailMessage(db, tenantId, {
      admission_id: updatedInvoice.admission_id,
      recipient_name: updatedInvoice.parent_name ?? 'Parent',
      recipient_email: updatedInvoice.parent_email!,
      category: 'fee_receipt',
      subject,
      message_body: body,
    });
  }

  return {
    payment,
    invoice: updatedInvoice,
    whatsapp_message: whatsappMessage,
    email_message: emailMessage,
  };
}

export function listPayments(
  db: DatabaseSync,
  tenantId: number,
  filters: {
    admission_id?: number;
    payment_method?: string;
    search?: string;
    from?: string;
    to?: string;
  } = {}
): FeePayment[] {
  const clauses: string[] = ['p.tenant_id = ?'];
  const params: Array<string | number> = [tenantId];

  if (filters.admission_id) {
    clauses.push('p.admission_id = ?');
    params.push(filters.admission_id);
  }
  if (filters.payment_method) {
    clauses.push('p.payment_method = ?');
    params.push(filters.payment_method);
  }
  if (filters.search) {
    clauses.push(
      '(a.application_no LIKE ? OR a.student_name LIKE ? OR p.receipt_no LIKE ? OR i.invoice_no LIKE ?)'
    );
    const term = `%${filters.search}%`;
    params.push(term, term, term, term);
  }
  if (filters.from) {
    clauses.push('substr(p.paid_at, 1, 10) >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push('substr(p.paid_at, 1, 10) <= ?');
    params.push(filters.to);
  }

  const where = `WHERE ${clauses.join(' AND ')}`;
  return db
    .prepare(
      `SELECT p.*, a.student_name, a.application_no, a.grade, i.invoice_no, i.title AS invoice_title
       FROM fee_payments p
       JOIN admissions a ON a.id = p.admission_id AND a.tenant_id = p.tenant_id
       JOIN fee_invoices i ON i.id = p.invoice_id AND i.tenant_id = p.tenant_id
       ${where}
       ORDER BY p.paid_at DESC, p.id DESC`
    )
    .all(...params) as unknown as FeePayment[];
}

export function getStudentFeesByApplicationNo(
  db: DatabaseSync,
  tenantId: number,
  rawApplicationNo: string
): {
  admission: Admission;
  grade_structures: FeeStructure[];
  invoices: FeeInvoice[];
  payments: FeePayment[];
  totals: {
    total_billed: number;
    total_discount: number;
    net_billed: number;
    total_paid: number;
    total_balance: number;
  };
} {
  const query = rawApplicationNo.trim();
  if (!query) {
    throw new Error('Admission number is required');
  }

  let admission = db
    .prepare('SELECT * FROM admissions WHERE tenant_id = ? AND lower(application_no) = lower(?)')
    .get(tenantId, query) as Admission | undefined;

  if (!admission) {
    const suffixMatches = db
      .prepare('SELECT * FROM admissions WHERE tenant_id = ? AND lower(application_no) LIKE lower(?)')
      .all(tenantId, `%-${query}`) as unknown as Admission[];
    if (suffixMatches.length === 1) {
      admission = suffixMatches[0];
    }
  }

  if (!admission) {
    throw new Error(`Admission number "${query}" not found`);
  }

  const invoices = listInvoices(db, tenantId, { admission_id: admission.id });
  const payments = listPayments(db, tenantId, { admission_id: admission.id });
  const gradeStructures = listFeeStructures(db, tenantId, admission.grade);

  const totals = invoices.reduce(
    (acc, inv) => {
      acc.total_billed += inv.total_amount;
      acc.total_discount += inv.discount_amount;
      acc.net_billed += inv.total_amount - inv.discount_amount;
      acc.total_paid += inv.paid_amount;
      acc.total_balance += inv.balance_amount ?? 0;
      return acc;
    },
    {
      total_billed: 0,
      total_discount: 0,
      net_billed: 0,
      total_paid: 0,
      total_balance: 0,
    }
  );

  return {
    admission,
    grade_structures: gradeStructures,
    invoices,
    payments,
    totals,
  };
}

export async function sendFeeReminderWhatsApp(
  db: DatabaseSync,
  tenantId: number,
  invoiceId: number
): Promise<WhatsAppMessage> {
  const invoice = getInvoiceById(db, tenantId, invoiceId);
  if (!invoice) {
    throw new Error('Invoice not found');
  }
  const balance = invoice.balance_amount ?? 0;
  if (balance <= 0) {
    throw new Error('This invoice is already fully paid');
  }
  const settings = getSettings(db, tenantId);
  const sig = formatSchoolSignature(settings);
  const text = `Dear ${invoice.parent_name ?? 'Parent'}, a fee balance of ${settings.currency_symbol}${balance.toLocaleString('en-IN')} is pending for ${invoice.student_name} (${invoice.grade}) on ${invoice.invoice_no} (${invoice.title}), due ${invoice.due_date}. Please complete payment at your earliest convenience.\n\n${sig}`;

  return sendWhatsAppMessage(db, tenantId, {
    admission_id: invoice.admission_id,
    recipient_name: invoice.parent_name ?? 'Parent',
    recipient_phone: invoice.whatsapp_number ?? '',
    category: 'fee_reminder',
    template_name: 'fee_due_reminder',
    message_body: text,
  });
}

export async function sendAllDueRemindersWhatsApp(
  db: DatabaseSync,
  tenantId: number
): Promise<{ total: number; sent: number; failed: number; messages: WhatsAppMessage[] }> {
  const pendingInvoices = db
    .prepare(
      `SELECT i.id
       FROM fee_invoices i
       WHERE i.tenant_id = ? AND (i.total_amount - i.discount_amount - i.paid_amount) > 0
       ORDER BY i.due_date ASC`
    )
    .all(tenantId) as Array<{ id: number }>;

  const messages: WhatsAppMessage[] = [];
  let sent = 0;
  let failed = 0;
  for (const row of pendingInvoices) {
    const msg = await sendFeeReminderWhatsApp(db, tenantId, row.id);
    messages.push(msg);
    if (msg.status === 'failed') failed++;
    else sent++;
  }

  return {
    total: pendingInvoices.length,
    sent,
    failed,
    messages,
  };
}

export async function sendInvoiceNoticeEmail(
  db: DatabaseSync,
  tenantId: number,
  invoiceId: number
): Promise<EmailMessage> {
  const invoice = getInvoiceById(db, tenantId, invoiceId);
  if (!invoice) {
    throw new Error('Invoice not found');
  }
  if (!isValidEmail(invoice.parent_email ?? '')) {
    throw new Error(`No valid parent email on file for ${invoice.student_name}`);
  }
  const settings = getSettings(db, tenantId);
  const sig = formatSchoolSignature(settings);
  const net = Math.max(0, invoice.total_amount - invoice.discount_amount);
  const subject = `New Fee Invoice ${invoice.invoice_no} — ${invoice.student_name}`;
  const body = `Dear ${invoice.parent_name ?? 'Parent'},\n\nA fee item "${invoice.title}" (${invoice.invoice_no}) of ${settings.currency_symbol}${net.toLocaleString('en-IN')} has been added for ${invoice.student_name} (${invoice.grade}), due ${invoice.due_date}.\n\n${sig}`;

  return sendEmailMessage(db, tenantId, {
    admission_id: invoice.admission_id,
    recipient_name: invoice.parent_name ?? 'Parent',
    recipient_email: invoice.parent_email!,
    category: 'fee_reminder',
    subject,
    message_body: body,
  });
}

export async function sendFeeReminderEmail(
  db: DatabaseSync,
  tenantId: number,
  invoiceId: number
): Promise<EmailMessage> {
  const invoice = getInvoiceById(db, tenantId, invoiceId);
  if (!invoice) {
    throw new Error('Invoice not found');
  }
  const balance = invoice.balance_amount ?? 0;
  if (balance <= 0) {
    throw new Error('This invoice is already fully paid');
  }
  if (!isValidEmail(invoice.parent_email ?? '')) {
    throw new Error(`No valid parent email on file for ${invoice.student_name}`);
  }
  const settings = getSettings(db, tenantId);
  const sig = formatSchoolSignature(settings);
  const subject = `Fee Payment Reminder (${invoice.invoice_no}) — ${invoice.student_name}`;
  const body = `Dear ${invoice.parent_name ?? 'Parent'},\n\nA fee balance of ${settings.currency_symbol}${balance.toLocaleString('en-IN')} is pending for ${invoice.student_name} (${invoice.grade}) on ${invoice.invoice_no} (${invoice.title}), due ${invoice.due_date}.\n\nPlease complete payment at your earliest convenience.\n\n${sig}`;

  return sendEmailMessage(db, tenantId, {
    admission_id: invoice.admission_id,
    recipient_name: invoice.parent_name ?? 'Parent',
    recipient_email: invoice.parent_email!,
    category: 'fee_reminder',
    subject,
    message_body: body,
  });
}

export async function sendAllDueRemindersEmail(
  db: DatabaseSync,
  tenantId: number
): Promise<{
  total: number;
  sent: number;
  failed: number;
  skipped_no_email: number;
  messages: EmailMessage[];
}> {
  const pendingInvoices = db
    .prepare(
      `SELECT i.id, a.parent_email
       FROM fee_invoices i
       JOIN admissions a ON a.id = i.admission_id AND a.tenant_id = i.tenant_id
       WHERE i.tenant_id = ? AND (i.total_amount - i.discount_amount - i.paid_amount) > 0
       ORDER BY i.due_date ASC`
    )
    .all(tenantId) as Array<{ id: number; parent_email: string }>;

  const messages: EmailMessage[] = [];
  let sent = 0;
  let failed = 0;
  let skippedNoEmail = 0;
  for (const row of pendingInvoices) {
    if (!isValidEmail(row.parent_email ?? '')) {
      skippedNoEmail++;
      continue;
    }
    const msg = await sendFeeReminderEmail(db, tenantId, row.id);
    messages.push(msg);
    if (msg.status === 'failed') failed++;
    else sent++;
  }

  return {
    total: pendingInvoices.length,
    sent,
    failed,
    skipped_no_email: skippedNoEmail,
    messages,
  };
}
