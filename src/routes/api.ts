import { DatabaseSync } from 'node:sqlite';
import { getSettings, getTenantById, maskSettings, updateSettings } from '../db.ts';
import { Router, sendCsv, sendJson } from '../http.ts';
import {
  computeNextAcademicYear,
  createAdmission,
  deleteAdmission,
  getAdmissionById,
  importPreviousStudents,
  listAcademicBatches,
  listAdmissions,
  markStudentLeft,
  promoteStudentsBatch,
  rejoinLeftStudent,
  updateAdmission,
  type ImportStudentRowInput,
} from '../services/admissions.ts';
import {
  createExam,
  createHomework,
  createNotice,
  createStaffProfile,
  deleteExam,
  deleteHomework,
  deleteNotice,
  deleteStaffProfile,
  deleteTimetableSlot,
  getExamMarksSheet,
  getStaffAttendanceSheet,
  getStudentAttendanceSheet,
  getStudentAttendanceSummary,
  getStudentProfile360,
  getStudentReportCard,
  listExams,
  listHomework,
  listNotices,
  listStaffProfiles,
  listTimetable,
  markStaffLeft,
  rejoinStaffProfile,
  saveExamMarks,
  saveStaffAttendance,
  saveStudentAttendance,
  updateStaffProfile,
  upsertTimetableSlot,
} from '../services/erp.ts';
import {
  SESSION_COOKIE_NAME,
  authenticateUser,
  changeOwnPassword,
  createUser,
  deleteUser,
  getPermissionsForRole,
  hasPermission,
  listUsers,
  requirePermission,
  revokeSession,
  updateUser,
} from '../services/auth.ts';
import { listAuditLogs, recordAudit } from '../services/audit.ts';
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
  toCsv,
} from '../services/reports.ts';
import { createTenant, listTenants, updateTenant } from '../services/tenants.ts';
import {
  listWhatsAppMessages,
  sendBulkWhatsApp,
  sendWhatsAppMessage,
} from '../services/whatsapp.ts';
import type {
  AdmissionStatus,
  AttendanceStatus,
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

function buildSessionCookie(token: string, maxAgeSeconds: number, isSecure: boolean): string {
  const secureFlag = isSecure ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secureFlag}`;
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
      demo_login_enabled: process.env.ENABLE_DEMO_LOGIN === 'true',
      demo_sandbox_enabled: process.env.DISABLE_DEMO_SANDBOX !== 'true',
      demo_account: {
        username: 'demo',
        teacher_username: 'demo.teacher',
        tenant_slug: 'demo',
        tenant_name: 'Demo International School',
      },
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        tagline: tenant.tagline,
        academic_year: tenant.academic_year,
        logo_url: tenant.logo_url,
        emblem_url: tenant.emblem_url,
        address: tenant.address,
        phone: tenant.phone,
        email: tenant.email,
        website: tenant.website,
        primary_color: tenant.primary_color,
      },
    });
  });

  router.add('POST', '/api/auth/demo', ({ res, body, clientIp, isSecure }) => {
    if (process.env.DISABLE_DEMO_SANDBOX === 'true') {
      throw new Error('Forbidden: Demo sandbox login is disabled');
    }
    const requestedRole = String(body.role ?? 'admin').toLowerCase();
    const demoUser = requestedRole === 'teacher' ? 'demo.teacher' : 'demo';
    const demoPw = requestedRole === 'teacher' ? 'Teacher@123' : 'Demo@123';
    const { token, user } = authenticateUser(db, demoUser, demoPw, clientIp);
    const activeTenant = user.tenant_id ? getTenantById(db, user.tenant_id) : null;
    res.setHeader('Set-Cookie', buildSessionCookie(token, 7 * 86400, isSecure));
    recordAudit(db, {
      tenantId: user.tenant_id ?? activeTenant?.id ?? null,
      user,
      action: 'DEMO_LOGIN',
      entityType: 'session',
      summary: `Signed into isolated Demo Sandbox (${user.username}) from ${clientIp}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, {
      token,
      user,
      permissions: getPermissionsForRole(user.role),
      tenant: activeTenant,
    });
  });

  router.add('POST', '/api/auth/login', ({ res, body, clientIp, isSecure, tenant }) => {
    const username = String(body.username ?? '');
    try {
      const { token, user } = authenticateUser(
        db,
        username,
        String(body.password ?? ''),
        clientIp
      );
      const activeTenant = user.tenant_id ? getTenantById(db, user.tenant_id) : tenant;
      res.setHeader('Set-Cookie', buildSessionCookie(token, 7 * 86400, isSecure));
      recordAudit(db, {
        tenantId: user.tenant_id ?? activeTenant?.id ?? null,
        user,
        action: 'LOGIN_SUCCESS',
        entityType: 'session',
        summary: `Signed in from ${clientIp}`,
        ipAddress: clientIp,
      });
      sendJson(res, 200, {
        token,
        user,
        permissions: getPermissionsForRole(user.role),
        tenant: activeTenant,
      });
    } catch (err) {
      recordAudit(db, {
        tenantId: tenant.id,
        username: username.trim().slice(0, 60),
        action: 'LOGIN_FAILED',
        entityType: 'session',
        summary: err instanceof Error ? err.message : 'Login failed',
        ipAddress: clientIp,
      });
      throw err;
    }
  });

  router.add('POST', '/api/auth/logout', ({ res, sessionToken, user, clientIp, isSecure }) => {
    if (user) {
      recordAudit(db, {
        tenantId: user.tenant_id,
        user,
        action: 'LOGOUT',
        entityType: 'session',
        summary: 'User signed out',
        ipAddress: clientIp,
      });
    }
    revokeSession(db, sessionToken);
    res.setHeader('Set-Cookie', buildSessionCookie('', 0, isSecure));
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/auth/change-password', ({ res, user, body, sessionToken, clientIp }) => {
    changeOwnPassword(
      db,
      user!,
      String(body.current_password ?? ''),
      String(body.new_password ?? ''),
      sessionToken
    );
    recordAudit(db, {
      tenantId: user!.tenant_id,
      user,
      action: 'PASSWORD_CHANGED',
      entityType: 'user',
      entityId: user!.id,
      summary: 'User rotated their own password and invalidated other sessions',
      ipAddress: clientIp,
    });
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

  router.add('POST', '/api/tenants', ({ res, user, body, clientIp }) => {
    if (user!.role !== 'super_admin') {
      throw new Error('Forbidden: Only Super Admin can create new school tenants');
    }
    const created = createTenant(db, body as unknown as CreateTenantInput);
    recordAudit(db, {
      tenantId: created.id,
      user,
      action: 'TENANT_CREATED',
      entityType: 'tenant',
      entityId: created.id,
      summary: `Created school tenant "${created.name}" (${created.slug})`,
      ipAddress: clientIp,
    });
    sendJson(res, 201, { tenant: created });
  });

  router.add('PATCH', '/api/tenants/:id', ({ res, user, params, body, clientIp }) => {
    if (user!.role !== 'super_admin') {
      throw new Error('Forbidden: Only Super Admin can modify school tenants');
    }
    const id = parseId(params.id);
    const updated = updateTenant(db, id, body as unknown as UpdateTenantInput);
    recordAudit(db, {
      tenantId: updated.id,
      user,
      action: 'TENANT_UPDATED',
      entityType: 'tenant',
      entityId: updated.id,
      summary: `Updated school tenant "${updated.name}"`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { tenant: updated });
  });

  // Staff & User Management (Super Admin & School Admin)
  router.add('GET', '/api/users', ({ res, user, tenant }) => {
    const users = listUsers(db, user!, tenant.id);
    sendJson(res, 200, { users });
  });

  router.add('POST', '/api/users', ({ res, user, tenant, body, clientIp }) => {
    const created = createUser(db, user!, tenant.id, {
      tenant_id: body.tenant_id ? Number(body.tenant_id) : undefined,
      username: String(body.username ?? ''),
      full_name: String(body.full_name ?? ''),
      email: body.email ? String(body.email) : '',
      role: String(body.role ?? 'staff') as StaffRole,
      password: String(body.password ?? ''),
    });
    recordAudit(db, {
      tenantId: created.tenant_id ?? tenant.id,
      user,
      action: 'USER_CREATED',
      entityType: 'user',
      entityId: created.id,
      summary: `Created ${created.role} account "${created.username}"`,
      ipAddress: clientIp,
    });
    sendJson(res, 201, { user: created });
  });

  router.add('PATCH', '/api/users/:id', ({ res, user, tenant, params, body, clientIp }) => {
    const id = parseId(params.id);
    const updated = updateUser(db, user!, id, {
      full_name: body.full_name !== undefined ? String(body.full_name) : undefined,
      email: body.email !== undefined ? String(body.email) : undefined,
      role: body.role !== undefined ? (String(body.role) as StaffRole) : undefined,
      password: body.password !== undefined ? String(body.password) : undefined,
      is_active: body.is_active !== undefined ? Boolean(body.is_active) : undefined,
    });
    recordAudit(db, {
      tenantId: updated.tenant_id ?? tenant.id,
      user,
      action: 'USER_UPDATED',
      entityType: 'user',
      entityId: updated.id,
      summary: `Updated user "${updated.username}" (role=${updated.role}, active=${updated.is_active})`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { user: updated });
  });

  router.add('DELETE', '/api/users/:id', ({ res, user, tenant, params, clientIp }) => {
    const id = parseId(params.id);
    const deleted = deleteUser(db, user!, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'User not found' });
      return;
    }
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'USER_DELETED',
      entityType: 'user',
      entityId: id,
      summary: `Deleted user ID #${id}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { deleted: true });
  });

  // Audit Logs & School Data Backup
  router.add('GET', '/api/audit-logs', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'audit:read');
    const logs = listAuditLogs(db, user!, tenant.id, {
      action: url.searchParams.get('action') || undefined,
      search: url.searchParams.get('search') || undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
    });
    sendJson(res, 200, { logs });
  });

  router.add('GET', '/api/audit-logs/export', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'audit:read');
    const logs = listAuditLogs(db, user!, tenant.id, {
      action: url.searchParams.get('action') || undefined,
      search: url.searchParams.get('search') || undefined,
      limit: 500,
    });
    const headers = ['ID', 'Timestamp', 'Username', 'Role', 'Action', 'Entity Type', 'Entity ID', 'Summary', 'IP Address'];
    const rows = logs.map((l) => [
      l.id,
      l.created_at,
      l.username,
      l.role,
      l.action,
      l.entity_type,
      l.entity_id,
      l.summary,
      l.ip_address,
    ]);
    sendCsv(res, `audit-logs-${tenant.slug}.csv`, toCsv(headers, rows));
  });

  router.add('GET', '/api/backup/export', ({ res, tenant, user, clientIp }) => {
    requirePermission(user!, 'settings:manage');
    const snapshot = {
      exported_at: new Date().toISOString(),
      exported_by: { username: user!.username, role: user!.role },
      tenant,
      settings: maskSettings(getSettings(db, tenant.id)),
      admissions: listAdmissions(db, tenant.id, {}),
      fee_structures: listFeeStructures(db, tenant.id),
      fee_invoices: listInvoices(db, tenant.id, {}),
      fee_payments: listPayments(db, tenant.id, {}),
      whatsapp_messages: listWhatsAppMessages(db, tenant.id, {}),
      email_messages: listEmailMessages(db, tenant.id, {}),
    };
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'BACKUP_EXPORTED',
      entityType: 'backup',
      entityId: tenant.id,
      summary: `Exported tenant data backup for "${tenant.name}"`,
      ipAddress: clientIp,
    });
    const safeSlug = tenant.slug.replace(/[^a-z0-9-]+/gi, '_');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="schooldesk-backup-${safeSlug}.json"`,
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(snapshot, null, 2));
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

  router.add('PUT', '/api/settings', ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'settings:manage');
    const updated = updateSettings(db, tenant.id, body as Partial<SchoolSettings>);
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'SETTINGS_UPDATED',
      entityType: 'settings',
      entityId: tenant.id,
      summary: `Updated school & communication settings for "${updated.school_name}"`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { settings: maskSettings(updated) });
  });

  // Admissions & Academic Batches
  router.add('GET', '/api/admissions', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'admissions:read');
    const items = listAdmissions(db, tenant.id, {
      status: url.searchParams.get('status') || undefined,
      grade: url.searchParams.get('grade') || undefined,
      academic_batch: url.searchParams.get('academic_batch') || undefined,
      search: url.searchParams.get('search') || undefined,
    });
    const batches = listAcademicBatches(db, tenant.id);
    sendJson(res, 200, { admissions: items, batches });
  });

  router.add('GET', '/api/admissions/batches', ({ res, tenant, user }) => {
    requirePermission(user!, 'admissions:read');
    const settings = getSettings(db, tenant.id);
    sendJson(res, 200, {
      current_academic_year: settings.academic_year,
      next_academic_year: computeNextAcademicYear(settings.academic_year),
      batches: listAcademicBatches(db, tenant.id),
    });
  });

  router.add('POST', '/api/admissions/promote', async ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'admissions:write');
    const result = await promoteStudentsBatch(db, tenant.id, {
      from_batch: body.from_batch ? String(body.from_batch) : undefined,
      from_grade: body.from_grade ? String(body.from_grade) : undefined,
      to_batch: String(body.to_batch ?? ''),
      admission_ids: Array.isArray(body.admission_ids)
        ? body.admission_ids.map((n) => Number(n))
        : undefined,
      autoGenerateFees: body.autoGenerateFees !== false,
      includeOneTimeFees: Boolean(body.includeOneTimeFees),
      feeDueDate: body.feeDueDate ? String(body.feeDueDate) : undefined,
      updateSchoolAcademicYear: Boolean(body.updateSchoolAcademicYear),
      sendNotifications: Boolean(body.sendNotifications),
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STUDENTS_PROMOTED',
      entityType: 'admission_batch',
      entityId: result.to_batch,
      summary: `Promoted ${result.promoted_count}, graduated ${result.graduated_count} students to ${result.to_batch} (invoices=${result.generated_invoices_count})`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, result);
  });

  router.add('POST', '/api/admissions/import', ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'admissions:write');
    const result = importPreviousStudents(db, tenant.id, {
      csv_text: typeof body.csv_text === 'string' ? body.csv_text : undefined,
      students: Array.isArray(body.students)
        ? (body.students as ImportStudentRowInput[])
        : undefined,
      default_batch: body.default_batch ? String(body.default_batch) : undefined,
      default_status: body.default_status ? (String(body.default_status) as AdmissionStatus) : undefined,
      skip_duplicates: body.skip_duplicates !== false,
      autoGenerateFees: Boolean(body.autoGenerateFees),
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STUDENTS_IMPORTED',
      entityType: 'admission_batch',
      entityId: result.default_batch,
      summary: `Imported ${result.imported_count} previous students into ${result.default_batch} (skipped=${result.skipped_count}, failed=${result.failed_count})`,
      ipAddress: clientIp,
    });
    sendJson(res, 201, result);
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

  router.add('POST', '/api/admissions', async ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'admissions:write');
    const result = await createAdmission(
      db,
      tenant.id,
      body as unknown as CreateAdmissionInput
    );
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'ADMISSION_CREATED',
      entityType: 'admission',
      entityId: result.admission.id,
      summary: `Created admission ${result.admission.application_no} for ${result.admission.student_name} (${result.admission.grade})`,
      ipAddress: clientIp,
    });
    sendJson(res, 201, result);
  });

  router.add('PATCH', '/api/admissions/:id', async ({ res, tenant, user, params, body, clientIp }) => {
    requirePermission(user!, 'admissions:write');
    const id = parseId(params.id);
    const result = await updateAdmission(
      db,
      tenant.id,
      id,
      body as unknown as UpdateAdmissionInput
    );
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'ADMISSION_UPDATED',
      entityType: 'admission',
      entityId: id,
      summary: `Updated admission ${result.admission.application_no} (status=${result.admission.status})`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, result);
  });

  router.add('DELETE', '/api/admissions/:id', ({ res, tenant, user, params, clientIp }) => {
    requirePermission(user!, 'admissions:write');
    const id = parseId(params.id);
    const deleted = deleteAdmission(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Admission not found' });
      return;
    }
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'ADMISSION_DELETED',
      entityType: 'admission',
      entityId: id,
      summary: `Deleted admission #${id}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { deleted: true });
  });

  router.add('POST', '/api/admissions/:id/leave', async ({ res, tenant, user, params, body, clientIp }) => {
    requirePermission(user!, 'admissions:write');
    const id = parseId(params.id);
    const result = await markStudentLeft(db, tenant.id, id, {
      left_date: body.left_date ? String(body.left_date) : undefined,
      leaving_reason: String(body.leaving_reason ?? ''),
      conduct_remark: body.conduct_remark ? String(body.conduct_remark) : undefined,
      tc_number: body.tc_number ? String(body.tc_number) : undefined,
      force_with_dues: Boolean(body.force_with_dues),
      sendNotification: Boolean(body.sendNotification),
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STUDENT_LEFT_TC',
      entityType: 'admission',
      entityId: id,
      summary: `Marked ${result.admission.student_name} (${result.admission.application_no}) Left & issued TC ${result.tc_number}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, result);
  });

  router.add('POST', '/api/admissions/:id/rejoin', ({ res, tenant, user, params, body, clientIp }) => {
    requirePermission(user!, 'admissions:write');
    const id = parseId(params.id);
    const updated = rejoinLeftStudent(
      db,
      tenant.id,
      id,
      body.grade ? String(body.grade) : undefined
    );
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STUDENT_REJOINED',
      entityType: 'admission',
      entityId: id,
      summary: `Restored ${updated.student_name} (${updated.application_no}) from Left to Enrolled`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { admission: updated });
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

  router.add('POST', '/api/fees/payments', async ({ res, tenant, user, body, clientIp }) => {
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
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'PAYMENT_RECORDED',
      entityType: 'fee_payment',
      entityId: result.payment.receipt_no,
      summary: `Collected ${result.payment.amount} (${result.payment.payment_method}) on invoice #${result.payment.invoice_id} (${result.payment.receipt_no})`,
      ipAddress: clientIp,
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

  // Staff Directory & Left Staff HR
  router.add('GET', '/api/staff', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'staff:read');
    const staff = listStaffProfiles(db, tenant.id, {
      status: url.searchParams.get('status') || undefined,
      department: url.searchParams.get('department') || undefined,
      search: url.searchParams.get('search') || undefined,
    });
    sendJson(res, 200, { staff });
  });

  router.add('POST', '/api/staff', ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'staff:write');
    const created = createStaffProfile(db, tenant.id, {
      emp_code: body.emp_code ? String(body.emp_code) : undefined,
      full_name: String(body.full_name ?? ''),
      designation: String(body.designation ?? ''),
      department: body.department ? String(body.department) : undefined,
      role: (body.role as StaffRole) || 'teacher',
      phone: body.phone ? String(body.phone) : undefined,
      email: body.email ? String(body.email) : undefined,
      qualification: body.qualification ? String(body.qualification) : undefined,
      subjects: body.subjects ? String(body.subjects) : undefined,
      assigned_grade: body.assigned_grade ? String(body.assigned_grade) : undefined,
      joining_date: body.joining_date ? String(body.joining_date) : undefined,
      monthly_salary: body.monthly_salary !== undefined ? Number(body.monthly_salary) : 0,
      notes: body.notes ? String(body.notes) : undefined,
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STAFF_PROFILE_CREATED',
      entityType: 'staff',
      entityId: created.id,
      summary: `Added staff ${created.emp_code} — ${created.full_name} (${created.designation})`,
      ipAddress: clientIp,
    });
    sendJson(res, 201, { staff: created });
  });

  router.add('PATCH', '/api/staff/:id', ({ res, tenant, user, params, body, clientIp }) => {
    requirePermission(user!, 'staff:write');
    const id = parseId(params.id);
    const updated = updateStaffProfile(db, tenant.id, id, {
      full_name: body.full_name !== undefined ? String(body.full_name) : undefined,
      designation: body.designation !== undefined ? String(body.designation) : undefined,
      department: body.department !== undefined ? String(body.department) : undefined,
      role: body.role !== undefined ? (String(body.role) as StaffRole) : undefined,
      phone: body.phone !== undefined ? String(body.phone) : undefined,
      email: body.email !== undefined ? String(body.email) : undefined,
      qualification: body.qualification !== undefined ? String(body.qualification) : undefined,
      subjects: body.subjects !== undefined ? String(body.subjects) : undefined,
      assigned_grade: body.assigned_grade !== undefined ? String(body.assigned_grade) : undefined,
      joining_date: body.joining_date !== undefined ? String(body.joining_date) : undefined,
      monthly_salary: body.monthly_salary !== undefined ? Number(body.monthly_salary) : undefined,
      notes: body.notes !== undefined ? String(body.notes) : undefined,
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STAFF_PROFILE_UPDATED',
      entityType: 'staff',
      entityId: id,
      summary: `Updated staff ${updated.emp_code} — ${updated.full_name}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { staff: updated });
  });

  router.add('POST', '/api/staff/:id/leave', ({ res, tenant, user, params, body, clientIp }) => {
    requirePermission(user!, 'staff:write');
    const id = parseId(params.id);
    const updated = markStaffLeft(db, tenant.id, id, {
      left_date: body.left_date ? String(body.left_date) : undefined,
      leaving_reason: String(body.leaving_reason ?? ''),
      relieving_no: body.relieving_no ? String(body.relieving_no) : undefined,
      deactivate_login: body.deactivate_login !== false,
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STAFF_RELIEVED',
      entityType: 'staff',
      entityId: id,
      summary: `Marked staff ${updated.emp_code} (${updated.full_name}) Left — ${updated.relieving_no}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { staff: updated });
  });

  router.add('POST', '/api/staff/:id/rejoin', ({ res, tenant, user, params, clientIp }) => {
    requirePermission(user!, 'staff:write');
    const id = parseId(params.id);
    const updated = rejoinStaffProfile(db, tenant.id, id);
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STAFF_REJOINED',
      entityType: 'staff',
      entityId: id,
      summary: `Restored staff ${updated.emp_code} (${updated.full_name}) to Active`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { staff: updated });
  });

  router.add('DELETE', '/api/staff/:id', ({ res, tenant, user, params, clientIp }) => {
    requirePermission(user!, 'staff:write');
    const id = parseId(params.id);
    const deleted = deleteStaffProfile(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Staff profile not found' });
      return;
    }
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STAFF_PROFILE_DELETED',
      entityType: 'staff',
      entityId: id,
      summary: `Deleted staff profile #${id}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { deleted: true });
  });

  // Student & Staff Attendance
  router.add('GET', '/api/attendance/students/summary', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'attendance:read');
    const summary = getStudentAttendanceSummary(db, tenant.id, {
      from: url.searchParams.get('from') || undefined,
      to: url.searchParams.get('to') || undefined,
      grade: url.searchParams.get('grade') || undefined,
    });
    sendJson(res, 200, { summary });
  });

  router.add('GET', '/api/attendance/students', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'attendance:read');
    const data = getStudentAttendanceSheet(db, tenant.id, {
      date: url.searchParams.get('date') || new Date().toISOString().slice(0, 10),
      grade: url.searchParams.get('grade') || 'Grade 1',
      academic_batch: url.searchParams.get('academic_batch') || undefined,
    });
    sendJson(res, 200, data);
  });

  router.add('POST', '/api/attendance/students', async ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'attendance:write');
    const result = await saveStudentAttendance(db, tenant.id, {
      date: String(body.date ?? ''),
      grade: String(body.grade ?? ''),
      academic_batch: body.academic_batch ? String(body.academic_batch) : undefined,
      entries: (body.entries as Array<{ admission_id: number; status: AttendanceStatus; remarks?: string }>) ?? [],
      markedBy: user!.username,
      sendAbsentAlerts: Boolean(body.sendAbsentAlerts),
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STUDENT_ATTENDANCE_SAVED',
      entityType: 'attendance',
      entityId: `${result.grade}@${result.date}`,
      summary: `Marked ${result.grade} attendance (${result.date}): ${result.present_count} present, ${result.absent_count} absent`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, result);
  });

  router.add('GET', '/api/attendance/staff', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'staff:read');
    const data = getStaffAttendanceSheet(
      db,
      tenant.id,
      url.searchParams.get('date') || undefined
    );
    sendJson(res, 200, data);
  });

  router.add('POST', '/api/attendance/staff', ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'staff:write');
    const result = saveStaffAttendance(db, tenant.id, {
      date: String(body.date ?? ''),
      entries: (body.entries as Array<{ staff_id: number; status: AttendanceStatus; remarks?: string }>) ?? [],
      markedBy: user!.username,
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'STAFF_ATTENDANCE_SAVED',
      entityType: 'staff_attendance',
      entityId: result.date,
      summary: `Saved attendance for ${result.saved_count} staff member(s) (${result.date})`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, result);
  });

  // Exams & Report Cards
  router.add('GET', '/api/exams', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'exams:read');
    const exams = listExams(db, tenant.id, {
      grade: url.searchParams.get('grade') || undefined,
      academic_batch: url.searchParams.get('academic_batch') || undefined,
    });
    sendJson(res, 200, { exams });
  });

  router.add('POST', '/api/exams', ({ res, tenant, user, body, clientIp }) => {
    requirePermission(user!, 'exams:write');
    const exam = createExam(db, tenant.id, {
      name: String(body.name ?? ''),
      grade: String(body.grade ?? ''),
      academic_batch: body.academic_batch ? String(body.academic_batch) : undefined,
      subject: String(body.subject ?? ''),
      exam_date: body.exam_date ? String(body.exam_date) : undefined,
      max_marks: body.max_marks !== undefined ? Number(body.max_marks) : 100,
      pass_marks: body.pass_marks !== undefined ? Number(body.pass_marks) : 35,
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'EXAM_CREATED',
      entityType: 'exam',
      entityId: exam.id,
      summary: `Scheduled exam "${exam.name}" (${exam.grade} · ${exam.subject})`,
      ipAddress: clientIp,
    });
    sendJson(res, 201, { exam });
  });

  router.add('DELETE', '/api/exams/:id', ({ res, tenant, user, params, clientIp }) => {
    requirePermission(user!, 'exams:write');
    const id = parseId(params.id);
    const deleted = deleteExam(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Exam not found' });
      return;
    }
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'EXAM_DELETED',
      entityType: 'exam',
      entityId: id,
      summary: `Deleted exam #${id}`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, { deleted: true });
  });

  router.add('GET', '/api/exams/:id/marks', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'exams:read');
    const examId = parseId(params.id);
    sendJson(res, 200, getExamMarksSheet(db, tenant.id, examId));
  });

  router.add('POST', '/api/exams/:id/marks', ({ res, tenant, user, params, body, clientIp }) => {
    requirePermission(user!, 'exams:write');
    const examId = parseId(params.id);
    const sheet = saveExamMarks(
      db,
      tenant.id,
      examId,
      (body.entries as Array<{ admission_id: number; marks_obtained: number; remarks?: string }>) ?? []
    );
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'EXAM_MARKS_SAVED',
      entityType: 'exam',
      entityId: examId,
      summary: `Saved marks for ${sheet.exam.name} (${sheet.exam.grade} · ${sheet.exam.subject})`,
      ipAddress: clientIp,
    });
    sendJson(res, 200, sheet);
  });

  router.add('GET', '/api/students/:id/report-card', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'exams:read');
    const studentId = parseId(params.id);
    sendJson(res, 200, getStudentReportCard(db, tenant.id, studentId));
  });

  router.add('GET', '/api/students/:id/profile360', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'admissions:read');
    const studentId = parseId(params.id);
    sendJson(
      res,
      200,
      getStudentProfile360(db, tenant.id, studentId, hasPermission(user!.role, 'fees:read'))
    );
  });

  // Timetable, Homework & Notices
  router.add('GET', '/api/timetable', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'exams:read');
    const grade = url.searchParams.get('grade') || undefined;
    sendJson(res, 200, { slots: listTimetable(db, tenant.id, grade) });
  });

  router.add('POST', '/api/timetable', ({ res, tenant, user, body }) => {
    requirePermission(user!, 'exams:write');
    const slot = upsertTimetableSlot(db, tenant.id, {
      grade: String(body.grade ?? ''),
      day_of_week: String(body.day_of_week ?? ''),
      period_no: Number(body.period_no),
      start_time: body.start_time ? String(body.start_time) : '',
      end_time: body.end_time ? String(body.end_time) : '',
      subject: String(body.subject ?? ''),
      teacher_name: body.teacher_name ? String(body.teacher_name) : '',
      room_no: body.room_no ? String(body.room_no) : '',
    });
    sendJson(res, 201, { slot });
  });

  router.add('DELETE', '/api/timetable/:id', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'exams:write');
    const id = parseId(params.id);
    const deleted = deleteTimetableSlot(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Timetable slot not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  router.add('GET', '/api/homework', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'exams:read');
    const grade = url.searchParams.get('grade') || undefined;
    sendJson(res, 200, { homework: listHomework(db, tenant.id, grade) });
  });

  router.add('POST', '/api/homework', ({ res, tenant, user, body }) => {
    requirePermission(user!, 'exams:write');
    const item = createHomework(db, tenant.id, {
      grade: String(body.grade ?? ''),
      subject: String(body.subject ?? ''),
      title: String(body.title ?? ''),
      description: body.description ? String(body.description) : '',
      due_date: body.due_date ? String(body.due_date) : undefined,
      assigned_by: user!.full_name,
    });
    sendJson(res, 201, { homework: item });
  });

  router.add('DELETE', '/api/homework/:id', ({ res, tenant, user, params }) => {
    requirePermission(user!, 'exams:write');
    const id = parseId(params.id);
    const deleted = deleteHomework(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Homework item not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  router.add('GET', '/api/notices', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'admissions:read');
    const category = url.searchParams.get('category') || undefined;
    sendJson(res, 200, { notices: listNotices(db, tenant.id, category) });
  });

  router.add('POST', '/api/notices', ({ res, tenant, user, body, clientIp }) => {
    if (!hasPermission(user!.role, 'admissions:write') && !hasPermission(user!.role, 'exams:write')) {
      throw new Error(`Forbidden: Role "${user!.role}" cannot post school notices`);
    }
    const notice = createNotice(db, tenant.id, {
      title: String(body.title ?? ''),
      category: (body.category as 'general' | 'holiday' | 'exam' | 'ptm' | 'event') || 'general',
      target_grade: body.target_grade ? String(body.target_grade) : '',
      event_date: body.event_date ? String(body.event_date) : '',
      body: String(body.body ?? ''),
      is_pinned: body.is_pinned !== false,
      created_by: user!.full_name,
    });
    recordAudit(db, {
      tenantId: tenant.id,
      user,
      action: 'NOTICE_POSTED',
      entityType: 'notice',
      entityId: notice.id,
      summary: `Posted ${notice.category} notice "${notice.title}"`,
      ipAddress: clientIp,
    });
    sendJson(res, 201, { notice });
  });

  router.add('DELETE', '/api/notices/:id', ({ res, tenant, user, params }) => {
    if (!hasPermission(user!.role, 'admissions:write') && !hasPermission(user!.role, 'exams:write')) {
      throw new Error(`Forbidden: Role "${user!.role}" cannot delete school notices`);
    }
    const id = parseId(params.id);
    const deleted = deleteNotice(db, tenant.id, id);
    if (!deleted) {
      sendJson(res, 404, { error: 'Notice not found' });
      return;
    }
    sendJson(res, 200, { deleted: true });
  });

  // Reports
  router.add('GET', '/api/reports/summary', ({ res, tenant, user, url }) => {
    requirePermission(user!, 'reports:read');
    sendJson(
      res,
      200,
      getExecutiveSummary(
        db,
        tenant.id,
        parseReportFilter(url),
        hasPermission(user!.role, 'reports:financial')
      )
    );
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
    } else if (type === 'staff' || type === 'left_staff') {
      requirePermission(user!, 'staff:read');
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
