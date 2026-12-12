import { DatabaseSync } from 'node:sqlite';
import { getSettings, getTenantById, maskSettings, updateSettings } from '../db.ts';
import { Router, sendCsv, sendJson } from '../http.ts';
import {
  createAdmission,
  deleteAdmission,
  getAdmissionById,
  listAdmissions,
  updateAdmission,
} from '../services/admissions.ts';
import {
  SESSION_COOKIE_NAME,
  authenticateUser,
  createUser,
  deleteUser,
  getPermissionsForRole,
  listUsers,
  requirePermission,
  revokeSession,
  updateUser,
} from '../services/auth.ts';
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
import { createTenant, listTenants, updateTenant } from '../services/tenants.ts';
import {
  listWhatsAppMessages,
  sendBulkWhatsApp,
  sendWhatsAppMessage,
} from '../services/whatsapp.ts';
import type {
  CreateAdmissionInput,
  CreateTenantInput,
  CreateUserInput,
  FeeFrequency,
  PaymentMethod,
  ReportFilter,
  SchoolSettings,
  StaffRole,
  UpdateAdmissionInput,
  UpdateTenantInput,
  UpdateUserInput,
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
  router.add('GET', '/api/health', ({ res, tenant }) => {
    sendJson(res, 200, {
      ok: true,
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
      timestamp: new Date().toISOString(),
    });
  });

  // Public branding for Login Screen
  router.add('GET', '/api/auth/context', ({ res, tenant }) => {
    sendJson(res, 200, {
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        tagline: tenant.tagline,
        academic_year: tenant.academic_year,
        logo_url: tenant.logo_url,
        address: tenant.address,
        phone: tenant.phone,
        email: tenant.email,
        website: tenant.website,
        primary_color: tenant.primary_color,
      },
    });
  });

  router.add('POST', '/api/auth/login', ({ res, body }) => {
    const { token, user } = authenticateUser(
      db,
      String(body.username ?? ''),
      String(body.password ?? '')
    );
    const activeTenant = user.tenant_id ? getTenantById(db, user.tenant_id) : null;
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}`
    );
    sendJson(res, 200, {
      token,
      user,
      permissions: getPermissionsForRole(user.role),
      tenant: activeTenant,
    });
  });

  router.add('POST', '/api/auth/logout', ({ res, sessionToken }) => {
    revokeSession(db, sessionToken);
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`
    );
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/auth/me', ({ res, user, tenant }) => {
    if (!user) {
      sendJson(res, 200, { authenticated: false, user: null, permissions: [] });
      return;
    }
    const effectiveTenant = user.tenant_id ? getTenantById(db, user.tenant_id) ?? tenant : tenant;
    sendJson(res, 200, {
      authenticated: true,
      user,
      permissions: getPermissionsForRole(user.role),
      tenant: effectiveTenant,
    });
  });

  // Tenants (ONLY Super Admin can create/edit/switch across all tenants)
  router.add('GET', '/api/tenants', ({ res, tenant, user }) => {
    if (user!.role === 'super_admin') {
      sendJson(res, 200, { tenants: listTenants(db), active_tenant: tenant });
      return;
    }
    sendJson(res, 200, { tenants: [tenant], active_tenant: tenant });
  });

  router.add('POST', '/api/tenants', ({ res, user, body }) => {
    if (user!.role !== 'super_admin') {
      throw new Error('Forbidden: Only Super Admin can create new school tenants');
    }
    const created = createTenant(db, body as unknown as CreateTenantInput);
    sendJson(res, 201, { tenant: created });
  });

  router.add('PATCH', '/api/tenants/:id', ({ res, user, params, body }) => {
    if (user!.role !== 'super_admin') {
      throw new Error('Forbidden: Only Super Admin can modify school tenants');
    }
    const id = parseId(params.id);
    const updated = updateTenant(db, id, body as unknown as UpdateTenantInput);
    sendJson(res, 200, { tenant: updated });
  });

  // Staff & User Management (Super Admin & School Admin)
  router.add('GET', '/api/users', ({ res, user, tenant }) => {
    const users = listUsers(db, user!, tenant.id);
    sendJson(res, 200, { users });
  });

  router.add('POST', '/api/users', ({ res, user, tenant, body }) => {
    const created = createUser(db, user!, tenant.id, {
      tenant_id: body.tenant_id ? Number(body.tenant_id) : undefined,
      username: String(body.username ?? ''),
      full_name: String(body.full_name ?? ''),
      email: body.email ? String(body.email) : '',
      role: String(body.role ?? 'staff') as StaffRole,
      password: String(body.password ?? ''),
    });
    sendJson(res, 201, { user: created });
  });

  router.add('PATCH', '/api/users/:id', ({ res, user, params, body }) => {
    const id = parseId(params.id);
    const updated = updateUser(db, user!, id, {
      full_name: body.full_name !== undefined ? String(body.full_name) : undefined,
      email: body.email !== undefined ? String(body.email) : undefined,
      role: body.role !== undefined ? (String(body.role) as StaffRole) : undefined,
      password: body.password !== undefined ? String(body.password) : undefined,
      is_active: body.is_active !== undefined ? Boolean(body.is_active) : undefined,
    });
    sendJson(res, 200, { user: updated });
  });

  router.add('DELETE', '/api/users/:id', ({ res, user, params }) => {
    const id = parseId(params.id);
    const deleted = deleteUser(db, user!, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'User not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  // Settings (scoped to active tenant)
  router.add('GET', '/api/settings', ({ res, tenant, user }) => {
    const settings = maskSettings(getSettings(db, tenant.id));
    if (user!.role !== 'super_admin' && user!.role !== 'admin') {
      // Mask sensitive integration secrets for non-admin staff
      settings.whatsapp_access_token = '';
      settings.whatsapp_phone_number_id = '';
      settings.smtp_pass = '';
      settings.smtp_user = '';
    }
    sendJson(res, 200, { tenant, settings });
  });

  router.add('PUT', '/api/settings', ({ res, tenant, user, body }) => {
    requirePermission(user!, 'settings:manage');
    const updated = updateSettings(db, tenant.id, body as Partial<SchoolSettings>);
    sendJson(res, 200, { settings: maskSettings(updated) });
  });

  // Admissions
  router.add('GET', '/api/admissions', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'admissions:read');
    const items = listAdmissions(db, tenant.id, {
      status: url.searchParams.get('status') || undefined,
      grade: url.searchParams.get('grade') || undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { admissions: items });
  });

  router.add('GET', '/api/admissions/:id', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'admissions:read');
    const id = parseId(params.id);
    const admission = getAdmissionById(db, tenant.id, id);
    if (!admission) {
      sendJson(res, 404, { error: 'Admission not found' });
      return;
    }
    const invoices = listInvoices(db, tenant.id, { admission_id: id });
    const payments = listPayments(db, tenant.id, { admission_id: id });
    const messages = listWhatsAppMessages(db, tenant.id, { admission_id: id });
    const emails = listEmailMessages(db, tenant.id, { admission_id: id });
    sendJson(res, 200, { admission, invoices, payments, messages, emails });
  });

  router.add('POST', '/api/admissions', async ({ res, tenant, user, body }) => {
    requirePermission(user!, 'admissions:write');
    const result = await createAdmission(
      db,
      tenant.id,
      body as unknown as CreateAdmissionInput
    );
    sendJson(res, 201, result);
  });

  router.add('PATCH', '/api/admissions/:id', async ({ res, tenant, user, params, body }) => {
    requirePermission(user!, 'admissions:write');
    const id = parseId(params.id);
    const result = await updateAdmission(
      db,
      tenant.id,
      id,
      body as unknown as UpdateAdmissionInput
    );
    sendJson(res, 200, result);
  });

  router.add('DELETE', '/api/admissions/:id', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'admissions:write');
    const id = parseId(params.id);
    const deleted = deleteAdmission(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Admission not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  // Fee Structures
  router.add('GET', '/api/fees/structures', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'fees:read');
    const grade = url.searchParams.get('grade') || undefined;
    sendJson(res, 200, { structures: listFeeStructures(db, tenant.id, grade) });
  });

  router.add('POST', '/api/fees/structures', ({ res, tenant, user, body }) => {
    requirePermission(user!, 'fees:structure');
    const structure = createFeeStructure(db, tenant.id, {
      grade: String(body.grade ?? ''),
      title: String(body.title ?? ''),
      amount: Number(body.amount),
      frequency: (body.frequency as FeeFrequency) || 'annual',
      is_mandatory: body.is_mandatory !== false,
    });
    sendJson(res, 201, { structure });
  });

  router.add('DELETE', '/api/fees/structures/:id', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'fees:structure');
    const id = parseId(params.id);
    const deleted = deleteFeeStructure(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Fee structure not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  // Fee Invoices & Payments
  router.add('GET', '/api/fees/invoices', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'fees:read');
    const admParam = url.searchParams.get('admission_id');
    const invoices = listInvoices(db, tenant.id, {
      admission_id: admParam ? parseId(admParam) : undefined,
      status: url.searchParams.get('status') || undefined,
      grade: url.searchParams.get('grade') || undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { invoices });
  });

  router.add('POST', '/api/fees/invoices', async ({ res, tenant, user, body }) => {
    requirePermission(user!, 'fees:collect');
    const invoice = createInvoice(db, tenant.id, {
      admission_id: Number(body.admission_id),
      title: String(body.title ?? ''),
      total_amount: Number(body.total_amount),
      discount_amount: body.discount_amount ? Number(body.discount_amount) : 0,
      due_date: body.due_date ? String(body.due_date) : undefined,
    });
    let whatsappMessage = null;
    if (body.sendWhatsAppNotice && invoice.whatsapp_number) {
      whatsappMessage = await sendInvoiceNoticeWhatsApp(db, tenant.id, invoice.id);
    }
    let emailMessage = null;
    if (body.sendEmailNotice && invoice.parent_email) {
      emailMessage = await sendInvoiceNoticeEmail(db, tenant.id, invoice.id);
    }
    sendJson(res, 201, {
      invoice,
      whatsapp_message: whatsappMessage,
      email_message: emailMessage,
    });
  });

  router.add('PATCH', '/api/fees/invoices/:id', ({ res, tenant, user, params, body }) => {
    requirePermission(user!, 'fees:collect');
    const id = parseId(params.id);
    const invoice = updateInvoice(db, tenant.id, id, {
      title: body.title !== undefined ? String(body.title) : undefined,
      total_amount: body.total_amount !== undefined ? Number(body.total_amount) : undefined,
      discount_amount:
        body.discount_amount !== undefined ? Number(body.discount_amount) : undefined,
      due_date: body.due_date !== undefined ? String(body.due_date) : undefined,
    });
    sendJson(res, 200, { invoice });
  });

  router.add('DELETE', '/api/fees/invoices/:id', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'fees:collect');
    const id = parseId(params.id);
    const deleted = deleteInvoice(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Fee invoice not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  router.add('POST', '/api/fees/invoices/generate/:admissionId', ({ res, tenant, user, params, body }) => {
    requirePermission(user!, 'fees:collect');
    const admissionId = parseId(params.admissionId);
    const dueDate = body.due_date ? String(body.due_date) : undefined;
    const invoices = generateGradeInvoicesForAdmission(db, tenant.id, admissionId, dueDate);
    sendJson(res, 201, { invoices, count: invoices.length });
  });

  router.add('GET', '/api/fees/by-admission/:applicationNo', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'fees:read');
    const result = getStudentFeesByApplicationNo(db, tenant.id, params.applicationNo);
    sendJson(res, 200, result);
  });

  router.add('GET', '/api/fees/payments', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'fees:read');
    const admParam = url.searchParams.get('admission_id');
    const payments = listPayments(db, tenant.id, {
      admission_id: admParam ? parseId(admParam) : undefined,
      payment_method: url.searchParams.get('payment_method') || undefined,
      search: url.searchParams.get('search') || undefined,
      from: url.searchParams.get('from') || undefined,
      to: url.searchParams.get('to') || undefined,
    });
    sendJson(res, 200, { payments });
  });

  router.add('POST', '/api/fees/payments', async ({ res, tenant, user, body }) => {
    requirePermission(user!, 'fees:collect');
    const result = await recordPayment(db, tenant.id, {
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

  router.add('POST', '/api/fees/invoices/:id/remind', async ({ res, tenant, user, params }) => {
    requirePermission(user!, 'comm:send');
    const id = parseId(params.id);
    const message = await sendFeeReminderWhatsApp(db, tenant.id, id);
    sendJson(res, 201, { whatsapp_message: message });
  });

  router.add('POST', '/api/fees/remind-all', async ({ res, tenant, user }) => {
    requirePermission(user!, 'comm:send');
    const result = await sendAllDueRemindersWhatsApp(db, tenant.id);
    sendJson(res, 200, result);
  });

  router.add('POST', '/api/fees/invoices/:id/remind-email', async ({ res, tenant, user, params }) => {
    requirePermission(user!, 'comm:send');
    const id = parseId(params.id);
    const message = await sendFeeReminderEmail(db, tenant.id, id);
    sendJson(res, 201, { email_message: message });
  });

  router.add('POST', '/api/fees/remind-all-email', async ({ res, tenant, user }) => {
    requirePermission(user!, 'comm:send');
    const result = await sendAllDueRemindersEmail(db, tenant.id);
    sendJson(res, 200, result);
  });

  // WhatsApp Communication
  router.add('GET', '/api/whatsapp/messages', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'comm:read');
    const admParam = url.searchParams.get('admission_id');
    const messages = listWhatsAppMessages(db, tenant.id, {
      category: url.searchParams.get('category') || undefined,
      status: url.searchParams.get('status') || undefined,
      admission_id: admParam ? parseId(admParam) : undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { messages });
  });

  router.add('POST', '/api/whatsapp/send', async ({ res, tenant, user, body }) => {
    requirePermission(user!, 'comm:send');
    const msg = await sendWhatsAppMessage(db, tenant.id, {
      admission_id: body.admission_id ? Number(body.admission_id) : null,
      recipient_name: String(body.recipient_name ?? 'Parent'),
      recipient_phone: String(body.recipient_phone ?? ''),
      category: (body.category as WhatsAppCategory) || 'custom',
      template_name: body.template_name ? String(body.template_name) : '',
      message_body: String(body.message_body ?? ''),
    });
    sendJson(res, 201, { message: msg });
  });

  router.add('POST', '/api/whatsapp/broadcast', async ({ res, tenant, user, body }) => {
    requirePermission(user!, 'comm:send');
    const result = await sendBulkWhatsApp(db, tenant.id, {
      target:
        (body.target as 'all_enrolled' | 'all_admissions' | 'grade' | 'fee_defaulters') ||
        'all_enrolled',
      grade: body.grade ? String(body.grade) : undefined,
      category: (body.category as WhatsAppCategory) || 'announcement',
      template_name: body.template_name ? String(body.template_name) : 'bulk_broadcast',
      message_body: String(body.message_body ?? ''),
    });
    sendJson(res, 200, result);
  });

  // Email Communication
  router.add('GET', '/api/email/messages', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'comm:read');
    const admParam = url.searchParams.get('admission_id');
    const messages = listEmailMessages(db, tenant.id, {
      category: url.searchParams.get('category') || undefined,
      status: url.searchParams.get('status') || undefined,
      admission_id: admParam ? parseId(admParam) : undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { messages });
  });

  router.add('POST', '/api/email/send', async ({ res, tenant, user, body }) => {
    requirePermission(user!, 'comm:send');
    const msg = await sendEmailMessage(db, tenant.id, {
      admission_id: body.admission_id ? Number(body.admission_id) : null,
      recipient_name: String(body.recipient_name ?? 'Parent'),
      recipient_email: String(body.recipient_email ?? ''),
      category: (body.category as WhatsAppCategory) || 'custom',
      subject: String(body.subject ?? ''),
      message_body: String(body.message_body ?? ''),
    });
    sendJson(res, 201, { message: msg });
  });

  router.add('POST', '/api/email/broadcast', async ({ res, tenant, user, body }) => {
    requirePermission(user!, 'comm:send');
    const result = await sendBulkEmail(db, tenant.id, {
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
  router.add('GET', '/api/reports/summary', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'reports:read');
    sendJson(res, 200, getExecutiveSummary(db, tenant.id, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/admissions', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'reports:read');
    sendJson(res, 200, getAdmissionsReport(db, tenant.id, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/fees', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'reports:financial');
    sendJson(res, 200, getFeesReport(db, tenant.id, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/defaulters', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'reports:financial');
    sendJson(res, 200, getDefaultersReport(db, tenant.id, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/whatsapp', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'reports:read');
    sendJson(res, 200, getWhatsAppReport(db, tenant.id, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/email', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'reports:read');
    sendJson(res, 200, getEmailReport(db, tenant.id, parseReportFilter(url)));
  });

  router.add('GET', '/api/reports/export/:type', ({ res, tenant, user, params, url }) => {
    const type = params.type;
    if (type === 'fees' || type === 'invoices' || type === 'payments' || type === 'defaulters') {
      requirePermission(user!, 'reports:financial');
    } else {
      requirePermission(user!, 'reports:read');
    }
    const { filename, csv } = exportReportCsv(
      db,
      tenant.id,
      type,
      parseReportFilter(url)
    );
    sendCsv(res, filename, csv);
  });
}
