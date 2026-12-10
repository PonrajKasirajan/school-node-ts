import { DatabaseSync } from 'node:sqlite';
import { getSettings, maskSettings, updateSettings } from '../db.ts';
import { Router, sendCsv, sendJson } from '../http.ts';
import {
  createAdmission,
  deleteAdmission,
  getAdmissionById,
  listAdmissions,
  updateAdmission,
} from '../services/admissions.ts';
import {
  listEmailMessages,
  sendBulkEmail,
  sendEmailMessage,
} from '../services/email.ts';
import {
  createFeeStructure,
  createInvoice,
  deleteFeeStructure,
  deleteInvoice,
  generateGradeInvoicesForAdmission,
  getStudentFeesByApplicationNo,
  listFeeStructures,
  listInvoices,
  listPayments,
  recordPayment,
  sendAllDueRemindersEmail,
  sendAllDueRemindersWhatsApp,
  sendFeeReminderEmail,
  sendFeeReminderWhatsApp,
  sendInvoiceNoticeEmail,
  sendInvoiceNoticeWhatsApp,
  updateInvoice,
} from '../services/fees.ts';
import {
  exportReportCsv,
  getAdmissionsReport,
  getDefaultersReport,
  getEmailReport,
  getExecutiveSummary,
  getFeesReport,
  getWhatsAppReport,
} from '../services/reports.ts';
import {
  listWhatsAppMessages,
  sendBulkWhatsApp,
  sendWhatsAppMessage,
} from '../services/whatsapp.ts';
import type {
  CreateAdmissionInput,
  FeeFrequency,
  PaymentMethod,
  ReportFilter,
  SchoolSettings,
  UpdateAdmissionInput,
  WhatsAppCategory,
} from '../types.ts';

function parseId(raw: string): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error('Invalid numeric ID');
  }
  return num;
}

function parseReportFilter(url: URL): ReportFilter {
  return {
    from: url.searchParams.get('from') || undefined,
    to: url.searchParams.get('to') || undefined,
    grade: url.searchParams.get('grade') || undefined,
    status: url.searchParams.get('status') || undefined,
  };
}

export function registerApiRoutes(router: Router, db: DatabaseSync): void {
  router.add('GET', '/api/health', ({ res }) => {
    sendJson(res, 200, { ok: true, timestamp: new Date().toISOString() });
  });

  // Settings
  router.add('GET', '/api/settings', ({ res }) => {
    sendJson(res, 200, { settings: maskSettings(getSettings(db)) });
  });

  router.add('PUT', '/api/settings', ({ res, body }) => {
    const updated = updateSettings(db, body as Partial<SchoolSettings>);
    sendJson(res, 200, { settings: maskSettings(updated) });
  });

  // Admissions
  router.add('GET', '/api/admissions', ({ res, url }) => {
    const items = listAdmissions(db, {
      status: url.searchParams.get('status') || undefined,
      grade: url.searchParams.get('grade') || undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { admissions: items });
  });

  router.add('GET', '/api/admissions/:id', ({ res, params }) => {
    const id = parseId(params.id);
    const admission = getAdmissionById(db, id);
    if (!admission) {
      sendJson(res, 404, { error: 'Admission not found' });
      return;
    }
    const invoices = listInvoices(db, { admission_id: id });
    const payments = listPayments(db, { admission_id: id });
    const messages = listWhatsAppMessages(db, { admission_id: id });
    const emails = listEmailMessages(db, { admission_id: id });
    sendJson(res, 200, { admission, invoices, payments, messages, emails });
  });

  router.add('POST', '/api/admissions', async ({ res, body }) => {
    const result = await createAdmission(db, body as unknown as CreateAdmissionInput);
    sendJson(res, 201, result);
  });

  router.add('PATCH', '/api/admissions/:id', async ({ res, params, body }) => {
    const id = parseId(params.id);
    const result = await updateAdmission(db, id, body as unknown as UpdateAdmissionInput);
    sendJson(res, 200, result);
  });

  router.add('DELETE', '/api/admissions/:id', ({ res, params }) => {
    const id = parseId(params.id);
    const deleted = deleteAdmission(db, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Admission not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  // Fee Structures
  router.add('GET', '/api/fees/structures', ({ res, url }) => {
    const grade = url.searchParams.get('grade') || undefined;
    sendJson(res, 200, { structures: listFeeStructures(db, grade) });
  });

  router.add('POST', '/api/fees/structures', ({ res, body }) => {
    const structure = createFeeStructure(db, {
      grade: String(body.grade ?? ''),
      title: String(body.title ?? ''),
      amount: Number(body.amount),
      frequency: (body.frequency as FeeFrequency) || 'annual',
      is_mandatory: body.is_mandatory !== false,
    });
    sendJson(res, 201, { structure });
  });

  router.add('DELETE', '/api/fees/structures/:id', ({ res, params }) => {
    const id = parseId(params.id);
    const deleted = deleteFeeStructure(db, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Fee structure not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  // Fee Invoices & Payments
  router.add('GET', '/api/fees/invoices', ({ res, url }) => {
    const admParam = url.searchParams.get('admission_id');
    const invoices = listInvoices(db, {
      admission_id: admParam ? parseId(admParam) : undefined,
      status: url.searchParams.get('status') || undefined,
      grade: url.searchParams.get('grade') || undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { invoices });
  });

  router.add('POST', '/api/fees/invoices', async ({ res, body }) => {
    const invoice = createInvoice(db, {
      admission_id: Number(body.admission_id),
      title: String(body.title ?? ''),
      total_amount: Number(body.total_amount),
      discount_amount: body.discount_amount ? Number(body.discount_amount) : 0,
      due_date: body.due_date ? String(body.due_date) : undefined,
    });
    let whatsappMessage = null;
    if (body.sendWhatsAppNotice && invoice.whatsapp_number) {
      whatsappMessage = await sendInvoiceNoticeWhatsApp(db, invoice.id);
    }
    let emailMessage = null;
    if (body.sendEmailNotice && invoice.parent_email) {
      emailMessage = await sendInvoiceNoticeEmail(db, invoice.id);
    }
    sendJson(res, 201, {
      invoice,
      whatsapp_message: whatsappMessage,
      email_message: emailMessage,
    });
  });

  router.add('PATCH', '/api/fees/invoices/:id', ({ res, params, body }) => {
    const id = parseId(params.id);
    const invoice = updateInvoice(db, id, {
      title: body.title !== undefined ? String(body.title) : undefined,
      total_amount: body.total_amount !== undefined ? Number(body.total_amount) : undefined,
      discount_amount:
        body.discount_amount !== undefined ? Number(body.discount_amount) : undefined,
      due_date: body.due_date !== undefined ? String(body.due_date) : undefined,
    });
    sendJson(res, 200, { invoice });
  });

  router.add('DELETE', '/api/fees/invoices/:id', ({ res, params }) => {
    const id = parseId(params.id);
    const deleted = deleteInvoice(db, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Fee invoice not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  router.add('POST', '/api/fees/invoices/generate/:admissionId', ({ res, params, body }) => {
    const admissionId = parseId(params.admissionId);
    const dueDate = body.due_date ? String(body.due_date) : undefined;
    const invoices = generateGradeInvoicesForAdmission(db, admissionId, dueDate);
    sendJson(res, 201, { invoices, count: invoices.length });
  });

  router.add('GET', '/api/fees/by-admission/:applicationNo', ({ res, params }) => {
    const result = getStudentFeesByApplicationNo(db, params.applicationNo);
    sendJson(res, 200, result);
  });

  router.add('GET', '/api/fees/payments', ({ res, url }) => {
    const admParam = url.searchParams.get('admission_id');
    const payments = listPayments(db, {
      admission_id: admParam ? parseId(admParam) : undefined,
      payment_method: url.searchParams.get('payment_method') || undefined,
      search: url.searchParams.get('search') || undefined,
      from: url.searchParams.get('from') || undefined,
      to: url.searchParams.get('to') || undefined,
    });
    sendJson(res, 200, { payments });
  });

  router.add('POST', '/api/fees/payments', async ({ res, body }) => {
    const result = await recordPayment(db, {
      invoice_id: Number(body.invoice_id),
      amount: Number(body.amount),
      payment_method: (body.payment_method as PaymentMethod) || 'cash',
      reference_no: body.reference_no ? String(body.reference_no) : '',
      notes: body.notes ? String(body.notes) : '',
      sendWhatsAppReceipt: Boolean(body.sendWhatsAppReceipt),
      sendEmailReceipt: Boolean(body.sendEmailReceipt),
    });
    sendJson(res, 201, result);
  });

  router.add('POST', '/api/fees/invoices/:id/remind', async ({ res, params }) => {
    const id = parseId(params.id);
    const message = await sendFeeReminderWhatsApp(db, id);
    sendJson(res, 201, { whatsapp_message: message });
  });

  router.add('POST', '/api/fees/remind-all', async ({ res }) => {
    const result = await sendAllDueRemindersWhatsApp(db);
    sendJson(res, 200, result);
  });

  router.add('POST', '/api/fees/invoices/:id/remind-email', async ({ res, params }) => {
    const id = parseId(params.id);
    const message = await sendFeeReminderEmail(db, id);
    sendJson(res, 201, { email_message: message });
  });

  router.add('POST', '/api/fees/remind-all-email', async ({ res }) => {
    const result = await sendAllDueRemindersEmail(db);
    sendJson(res, 200, result);
  });

  // WhatsApp Communication
  router.add('GET', '/api/whatsapp/messages', ({ res, url }) => {
    const admParam = url.searchParams.get('admission_id');
    const messages = listWhatsAppMessages(db, {
      category: url.searchParams.get('category') || undefined,
      status: url.searchParams.get('status') || undefined,
      admission_id: admParam ? parseId(admParam) : undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { messages });
  });

  router.add('POST', '/api/whatsapp/send', async ({ res, body }) => {
    const msg = await sendWhatsAppMessage(db, {
      admission_id: body.admission_id ? Number(body.admission_id) : null,
      recipient_name: String(body.recipient_name ?? 'Parent'),
      recipient_phone: String(body.recipient_phone ?? ''),
      category: (body.category as WhatsAppCategory) || 'custom',
      template_name: body.template_name ? String(body.template_name) : '',
      message_body: String(body.message_body ?? ''),
    });
    sendJson(res, 201, { message: msg });
  });

  router.add('POST', '/api/whatsapp/broadcast', async ({ res, body }) => {
    const result = await sendBulkWhatsApp(db, {
      target: (body.target as 'all_enrolled' | 'all_admissions' | 'grade' | 'fee_defaulters') || 'all_enrolled',
      grade: body.grade ? String(body.grade) : undefined,
      category: (body.category as WhatsAppCategory) || 'announcement',
      template_name: body.template_name ? String(body.template_name) : 'bulk_broadcast',
      message_body: String(body.message_body ?? ''),
    });
    sendJson(res, 200, result);
  });

  // Email Communication
  router.add('GET', '/api/email/messages', ({ res, url }) => {
    const admParam = url.searchParams.get('admission_id');
    const messages = listEmailMessages(db, {
      category: url.searchParams.get('category') || undefined,
      status: url.searchParams.get('status') || undefined,
      admission_id: admParam ? parseId(admParam) : undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { messages });
  });

  router.add('POST', '/api/email/send', async ({ res, body }) => {
    const msg = await sendEmailMessage(db, {
      admission_id: body.admission_id ? Number(body.admission_id) : null,
      recipient_name: String(body.recipient_name ?? 'Parent'),
      recipient_email: String(body.recipient_email ?? ''),
      category: (body.category as WhatsAppCategory) || 'custom',
      subject: String(body.subject ?? ''),
      message_body: String(body.message_body ?? ''),
    });
    sendJson(res, 201, { message: msg });
  });

  router.add('POST', '/api/email/broadcast', async ({ res, body }) => {
    const result = await sendBulkEmail(db, {
      target:
        (body.target as 'all_enrolled' | 'all_admissions' | 'grade' | 'fee_defaulters') ||
        'all_enrolled',
      grade: body.grade ? String(body.grade) : undefined,
      category: (body.category as WhatsAppCategory) || 'announcement',
      subject: String(body.subject ?? ''),
      message_body: String(body.message_body ?? ''),
    });
    sendJson(res, 200, result);
  });

  // Reports
  router.add('GET', '/api/reports/summary', ({ res, url }) => {
    sendJson(res, 200, getExecutiveSummary(db, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/admissions', ({ res, url }) => {
    sendJson(res, 200, getAdmissionsReport(db, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/fees', ({ res, url }) => {
    sendJson(res, 200, getFeesReport(db, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/defaulters', ({ res, url }) => {
    sendJson(res, 200, getDefaultersReport(db, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/whatsapp', ({ res, url }) => {
    sendJson(res, 200, getWhatsAppReport(db, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/email', ({ res, url }) => {
    sendJson(res, 200, getEmailReport(db, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/export/:type', ({ res, params, url }) => {
    const { filename, csv } = exportReportCsv(db, params.type, parseReportFilter(url));
    sendCsv(res, filename, csv);
  });
}
