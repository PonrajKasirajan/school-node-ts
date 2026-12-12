import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { createDatabase } from '../src/db.ts';

describe('SchoolDesk Node.ts API', () => {
  const db = createDatabase(':memory:');
  const { server } = createApp(db);
  let baseUrl = '';
  let superToken = '';
  let createdAdmissionId = 0;
  let createdInvoiceId = 0;

  async function loginAs(username: string, password: string) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      token?: string;
      user?: { id: number; username: string; role: string; tenant_id: number | null };
      permissions?: string[];
      tenant?: { id: number; slug: string } | null;
      error?: string;
    };
    return { status: res.status, body };
  }

  function apiFetch(path: string, options: RequestInit = {}, token = superToken) {
    const headers = new Headers(options.headers || {});
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return fetch(`${baseUrl}${path}`, { ...options, headers });
  }

  before(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const login = await loginAs('superadmin', 'SuperAdmin@123');
    assert.equal(login.status, 200);
    assert.ok(login.body.token);
    superToken = login.body.token;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    db.close();
  });

  it('serves the frontend HTML, public health, auth context, and requires auth on protected APIs', async () => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('SchoolDesk'));
    assert.ok(html.includes('login-screen'));

    const appJsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(appJsRes.status, 200);
    const appJs = await appJsRes.text();
    assert.ok(appJs.includes("shellEl.style.display = 'flex'"));

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean };
    assert.equal(health.ok, true);

    const ctxRes = await fetch(`${baseUrl}/api/auth/context?tenant=butterfly-kids`);
    assert.equal(ctxRes.status, 200);
    const ctx = (await ctxRes.json()) as {
      tenant: { slug: string; name: string; address: string; logo_url: string };
    };
    assert.equal(ctx.tenant.slug, 'butterfly-kids');
    assert.equal(ctx.tenant.name, 'Butterfly Kids Pre-School');
    assert.ok(ctx.tenant.logo_url.startsWith('data:image/svg+xml'));

    // Unauthenticated API calls must return 401
    const unauthAdm = await fetch(`${baseUrl}/api/admissions`);
    assert.equal(unauthAdm.status, 401);
    const unauthTenants = await fetch(`${baseUrl}/api/tenants`);
    assert.equal(unauthTenants.status, 401);
  });

  it('creates an admission with WhatsApp welcome and auto-generates grade fee invoices on enrollment', async () => {
    const createRes = await apiFetch('/api/admissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        student_name: 'Riya Kapoor',
        grade: 'Grade 5',
        parent_name: 'Vikram Kapoor',
        parent_phone: '9810012345',
        status: 'enrolled',
        sendWhatsAppWelcome: true,
        autoGenerateFees: true,
      }),
    });

    assert.equal(createRes.status, 201);
    const data = (await createRes.json()) as {
      admission: { id: number; application_no: string; whatsapp_number: string; status: string };
      generated_invoices: Array<{ id: number; title: string; total_amount: number }>;
      whatsapp_message: { status: string; wa_me_link: string } | null;
    };

    createdAdmissionId = data.admission.id;
    assert.ok(data.admission.application_no.startsWith('ADM-'));
    assert.equal(data.admission.whatsapp_number, '919810012345');
    assert.equal(data.admission.status, 'enrolled');
    assert.ok(data.generated_invoices.length >= 2);
    assert.ok(data.whatsapp_message);
    assert.equal(data.whatsapp_message.status, 'delivered');
    assert.ok(data.whatsapp_message.wa_me_link.startsWith('https://wa.me/919810012345'));

    createdInvoiceId = data.generated_invoices[0].id;
  });

  it('records partial payment with WhatsApp receipt and rejects overpayment', async () => {
    const payRes = await apiFetch('/api/fees/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoice_id: createdInvoiceId,
        amount: 2500,
        payment_method: 'upi',
        reference_no: 'UPI-TEST-1',
        sendWhatsAppReceipt: true,
      }),
    });

    assert.equal(payRes.status, 201);
    const payData = (await payRes.json()) as {
      payment: { receipt_no: string; amount: number };
      invoice: { paid_amount: number; balance_amount: number; status: string };
      whatsapp_message: { category: string; status: string } | null;
    };

    assert.ok(payData.payment.receipt_no.startsWith('RCPT-'));
    assert.equal(payData.invoice.paid_amount, 2500);
    assert.equal(payData.invoice.status, 'partial');
    assert.equal(payData.whatsapp_message?.category, 'fee_receipt');

    // Attempt overpayment
    const overRes = await apiFetch('/api/fees/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoice_id: createdInvoiceId,
        amount: 999999,
        payment_method: 'cash',
      }),
    });
    assert.equal(overRes.status, 400);
  });

  it('sends fee reminder and bulk WhatsApp broadcast', async () => {
    const remindRes = await apiFetch(`/api/fees/invoices/${createdInvoiceId}/remind`, {
      method: 'POST',
    });
    assert.equal(remindRes.status, 201);
    const remindData = (await remindRes.json()) as {
      whatsapp_message: { category: string; admission_id: number };
    };
    assert.equal(remindData.whatsapp_message.category, 'fee_reminder');
    assert.equal(remindData.whatsapp_message.admission_id, createdAdmissionId);

    const bcRes = await apiFetch('/api/whatsapp/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target: 'grade',
        grade: 'Grade 5',
        message_body: 'Hello {{parent_name}}, PTM for {{student_name}} ({{grade}}) is on Saturday.',
      }),
    });
    assert.equal(bcRes.status, 200);
    const bcData = (await bcRes.json()) as { total: number; sent: number; failed: number };
    assert.ok(bcData.total >= 2);
    assert.equal(bcData.sent, bcData.total);
    assert.equal(bcData.failed, 0);
  });

  it('returns all JSON reports and valid CSV exports', async () => {
    const endpoints = [
      '/api/reports/summary',
      '/api/reports/admissions',
      '/api/reports/fees',
      '/api/reports/defaulters',
      '/api/reports/whatsapp',
    ];
    for (const ep of endpoints) {
      const res = await apiFetch(ep);
      assert.equal(res.status, 200, `Expected 200 for ${ep}`);
      const json = (await res.json()) as Record<string, unknown>;
      assert.ok(typeof json === 'object' && json !== null);
    }

    const csvTypes = ['admissions', 'fees', 'payments', 'defaulters', 'whatsapp'];
    for (const type of csvTypes) {
      const res = await apiFetch(`/api/reports/export/${type}`);
      assert.equal(res.status, 200, `Expected 200 for CSV ${type}`);
      const contentType = res.headers.get('content-type') || '';
      assert.ok(contentType.includes('text/csv'));
      const csv = await res.text();
      assert.ok(csv.includes('\r\n') || csv.includes(','));
    }
  });

  it('enforces unique fee structures per class and dropdown-only class values', async () => {
    // Reject non-dropdown class on fee structure
    const badClassFeeRes = await apiFetch('/api/fees/structures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grade: 'Custom Class 99',
        title: 'Tuition Fee',
        amount: 5000,
      }),
    });
    assert.equal(badClassFeeRes.status, 400);

    // Reject non-dropdown class on admission
    const badClassAdmRes = await apiFetch('/api/admissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        student_name: 'Test Student',
        grade: 'Random Class',
        parent_name: 'Test Parent',
        parent_phone: '9876500001',
      }),
    });
    assert.equal(badClassAdmRes.status, 400);

    // Create a valid unique fee structure
    const createOkRes = await apiFetch('/api/fees/structures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grade: 'Grade 2',
        title: 'Transport Fee',
        amount: 3000,
        frequency: 'monthly',
      }),
    });
    assert.equal(createOkRes.status, 201);

    // Reject duplicate (case-insensitive / trimmed) fee structure for the same class
    const dupRes = await apiFetch('/api/fees/structures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grade: 'Grade 2',
        title: '  transport fee  ',
        amount: 3500,
        frequency: 'monthly',
      }),
    });
    assert.equal(dupRes.status, 409);
  });

  it('fetches all fees, grade structures, and payments by admission number', async () => {
    const res = await apiFetch('/api/fees/by-admission/adm-2026-0001');
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      admission: { application_no: string; student_name: string; grade: string };
      grade_structures: Array<{ title: string }>;
      invoices: Array<{ invoice_no: string }>;
      payments: Array<{ receipt_no: string }>;
      totals: { net_billed: number; total_paid: number; total_balance: number };
    };
    assert.equal(data.admission.application_no, 'ADM-2026-0001');
    assert.ok(data.grade_structures.length >= 2);
    assert.ok(data.invoices.length >= 2);
    assert.ok(data.payments.length >= 2);
    assert.equal(data.totals.net_billed, 26500);

    // Suffix match (e.g. '0002' -> 'ADM-2026-0002')
    const suffixRes = await apiFetch('/api/fees/by-admission/0002');
    assert.equal(suffixRes.status, 200);
    const suffixData = (await suffixRes.json()) as {
      admission: { application_no: string };
    };
    assert.equal(suffixData.admission.application_no, 'ADM-2026-0002');

    // Missing admission number -> 404
    const missingRes = await apiFetch('/api/fees/by-admission/ADM-9999-9999');
    assert.equal(missingRes.status, 404);
  });

  it('handles individual student special fees, discounts, and deletion guards', async () => {
    const createRes = await apiFetch('/api/fees/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        admission_id: createdAdmissionId,
        title: 'Transport / Bus Fee',
        total_amount: 4000,
        discount_amount: 500,
        due_date: '2026-12-30',
        sendWhatsAppNotice: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      invoice: { id: number; title: string; balance_amount: number };
      whatsapp_message: { status: string; category: string } | null;
    };
    assert.equal(created.invoice.title, 'Transport / Bus Fee');
    assert.equal(created.invoice.balance_amount, 3500);
    assert.equal(created.whatsapp_message?.status, 'delivered');

    // Update special fee discount
    const patchRes = await apiFetch(`/api/fees/invoices/${created.invoice.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ discount_amount: 1000 }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as {
      invoice: { discount_amount: number; balance_amount: number };
    };
    assert.equal(patched.invoice.discount_amount, 1000);
    assert.equal(patched.invoice.balance_amount, 3000);

    // Delete unpaid special fee succeeds
    const delUnpaidRes = await apiFetch(`/api/fees/invoices/${created.invoice.id}`, {
      method: 'DELETE',
    });
    assert.equal(delUnpaidRes.status, 200);

    // Attempting to delete a partially paid invoice fails with 400
    const delPaidRes = await apiFetch(`/api/fees/invoices/${createdInvoiceId}`, {
      method: 'DELETE',
    });
    assert.equal(delPaidRes.status, 400);
  });

  it('supports email communication, receipts, reminders, broadcasts, and reports', async () => {
    // Send direct email in mock mode
    const sendRes = await apiFetch('/api/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient_name: 'Parent Test',
        recipient_email: 'parent.test@example.com',
        category: 'announcement',
        subject: 'School Notice',
        message_body: 'Tomorrow is annual sports day.',
      }),
    });
    assert.equal(sendRes.status, 201);
    const sentData = (await sendRes.json()) as {
      message: { status: string; mailto_link: string; provider: string };
    };
    assert.equal(sentData.message.status, 'delivered');
    assert.equal(sentData.message.provider, 'mock');
    assert.ok(sentData.message.mailto_link.startsWith('mailto:parent.test@example.com'));

    // Reject invalid email
    const badEmailRes = await apiFetch('/api/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient_name: 'Bad',
        recipient_email: 'not-an-email',
        subject: 'Hi',
        message_body: 'Body',
      }),
    });
    assert.equal(badEmailRes.status, 400);

    // Send email fee reminder for a seeded student with email
    const invRes = await apiFetch('/api/fees/invoices?status=overdue');
    const invData = (await invRes.json()) as { invoices: Array<{ id: number }> };
    assert.ok(invData.invoices.length >= 1);
    const remindEmailRes = await apiFetch(
      `/api/fees/invoices/${invData.invoices[0].id}/remind-email`,
      { method: 'POST' }
    );
    assert.equal(remindEmailRes.status, 201);
    const remindJson = (await remindEmailRes.json()) as {
      email_message: { category: string; status: string };
    };
    assert.equal(remindJson.email_message.category, 'fee_reminder');
    assert.equal(remindJson.email_message.status, 'delivered');

    // Bulk email broadcast
    const bcRes = await apiFetch('/api/email/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target: 'all_enrolled',
        subject: 'Update for {{student_name}}',
        message_body: 'Dear {{parent_name}}, update for {{grade}}.',
      }),
    });
    assert.equal(bcRes.status, 200);
    const bcData = (await bcRes.json()) as { sent: number; failed: number };
    assert.ok(bcData.sent >= 3);
    assert.equal(bcData.failed, 0);

    // Email report JSON & CSV
    const repRes = await apiFetch('/api/reports/email');
    assert.equal(repRes.status, 200);
    const repData = (await repRes.json()) as { records: unknown[] };
    assert.ok(repData.records.length >= 4);

    const csvRes = await apiFetch('/api/reports/export/email');
    assert.equal(csvRes.status, 200);
    assert.ok((csvRes.headers.get('content-type') || '').includes('text/csv'));
    const csv = await csvRes.text();
    assert.ok(csv.includes('Recipient Email'));
  });

  it('isolates data per school tenant and includes tenant logo & address in communications', async () => {
    // Check seeded tenants (Greenfield & Butterfly Kids)
    const tenantsRes = await apiFetch('/api/tenants');
    assert.equal(tenantsRes.status, 200);
    const tenantsData = (await tenantsRes.json()) as {
      tenants: Array<{ id: number; slug: string; name: string; logo_url: string; address: string }>;
    };
    assert.ok(tenantsData.tenants.some((t) => t.slug === 'butterfly-kids'));
    assert.ok(tenantsData.tenants.some((t) => t.slug === 'schooldesk-node-ts'));

    // Create a brand new tenant with custom logo and address (super_admin)
    const createTenantRes = await apiFetch('/api/tenants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sunrise Montessori',
        slug: 'sunrise-montessori',
        address: '99 Sunrise Lane, Kochi 682001',
        phone: '+91 484 222 3344',
        email: 'hello@sunrisemontessori.in',
        logo_url: 'https://example.com/sunrise-logo.png',
        primary_color: '#059669',
      }),
    });
    assert.equal(createTenantRes.status, 201);
    const createdTenant = (await createTenantRes.json()) as {
      tenant: { id: number; slug: string; logo_url: string; address: string };
    };
    assert.equal(createdTenant.tenant.slug, 'sunrise-montessori');
    assert.equal(createdTenant.tenant.logo_url, 'https://example.com/sunrise-logo.png');

    // Verify new tenant has isolated admissions (0 admissions initially)
    const admRes = await apiFetch('/api/admissions', {
      headers: { 'X-Tenant-ID': String(createdTenant.tenant.id) },
    });
    assert.equal(admRes.status, 200);
    const admData = (await admRes.json()) as { admissions: unknown[] };
    assert.equal(admData.admissions.length, 0);

    // Create an admission in the new tenant with WhatsApp + Email welcome
    const newAdmRes = await apiFetch('/api/admissions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tenant-ID': String(createdTenant.tenant.id),
      },
      body: JSON.stringify({
        student_name: 'Neha Thomas',
        grade: 'Nursery',
        parent_name: 'Mary Thomas',
        parent_phone: '9895011223',
        parent_email: 'mary.thomas@example.com',
        status: 'enrolled',
        sendWhatsAppWelcome: true,
        sendEmailWelcome: true,
        autoGenerateFees: true,
      }),
    });
    assert.equal(newAdmRes.status, 201);
    const newAdmData = (await newAdmRes.json()) as {
      admission: { application_no: string };
      whatsapp_message: { message_body: string } | null;
      email_message: { message_body: string } | null;
    };
    // Independent sequence starts at ADM-YYYY-0001 for the new tenant
    assert.ok(newAdmData.admission.application_no.endsWith('-0001'));
    // Communications include the tenant's school name, address, and phone
    assert.ok(newAdmData.whatsapp_message?.message_body.includes('99 Sunrise Lane, Kochi 682001'));
    assert.ok(newAdmData.whatsapp_message?.message_body.includes('+91 484 222 3344'));
    assert.ok(newAdmData.email_message?.message_body.includes('99 Sunrise Lane, Kochi 682001'));

    // Query butterfly-kids tenant via ?tenant=butterfly-kids (allowed for super_admin)
    const bkRes = await apiFetch('/api/settings?tenant=butterfly-kids');
    assert.equal(bkRes.status, 200);
    const bkData = (await bkRes.json()) as {
      settings: { school_name: string; logo_url: string; school_address: string };
    };
    assert.equal(bkData.settings.school_name, 'Butterfly Kids Pre-School');
    assert.ok(bkData.settings.logo_url.startsWith('data:image/svg+xml'));
    assert.ok(bkData.settings.school_address.includes('Chennai'));
  });

  it('enforces role-based access and restricts tenant creation/switching strictly to super_admin', async () => {
    const badLogin = await loginAs('admin', 'WrongPass@123');
    assert.equal(badLogin.status, 401);

    const rolesToTest: Array<[string, string, string]> = [
      ['admin', 'Admin@123', 'admin'],
      ['chairman', 'Chairman@123', 'chairman'],
      ['principal', 'Principal@123', 'principal'],
      ['teacher', 'Teacher@123', 'teacher'],
      ['staff', 'Staff@123', 'staff'],
    ];

    const tokens: Record<string, string> = {};
    for (const [uname, pw, expectedRole] of rolesToTest) {
      const res = await loginAs(uname, pw);
      assert.equal(res.status, 200, `Login should succeed for ${uname}`);
      assert.equal(res.body.user?.role, expectedRole);
      assert.ok(res.body.token);
      tokens[expectedRole] = res.body.token;

      // None of these roles can create or update school tenants
      const denyCreateTenant = await apiFetch(
        '/api/tenants',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Unauthorized Academy', slug: `unauth-${expectedRole}` }),
        },
        tokens[expectedRole]
      );
      assert.equal(denyCreateTenant.status, 403, `${expectedRole} must NOT create tenants`);

      const denyPatchTenant = await apiFetch(
        '/api/tenants/1',
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Hijacked School' }),
        },
        tokens[expectedRole]
      );
      assert.equal(denyPatchTenant.status, 403, `${expectedRole} must NOT edit tenants`);

      // Non-super_admin cannot switch to another tenant (e.g., butterfly-kids / tenant 2)
      const denyCrossTenant = await apiFetch(
        '/api/admissions',
        { headers: { 'X-Tenant-ID': '2' } },
        tokens[expectedRole]
      );
      assert.equal(denyCrossTenant.status, 403, `${expectedRole} must NOT switch tenants`);
    }

    // Teacher permissions: can view admissions & send comms, blocked from fees/financial reports/settings/staff
    const teacherInv = await apiFetch('/api/fees/invoices', {}, tokens.teacher);
    assert.equal(teacherInv.status, 403);
    const teacherFinRep = await apiFetch('/api/reports/fees', {}, tokens.teacher);
    assert.equal(teacherFinRep.status, 403);
    const teacherAdmWrite = await apiFetch(
      '/api/admissions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          student_name: 'Blocked',
          grade: 'Grade 1',
          parent_name: 'Parent',
          parent_phone: '9876543210',
        }),
      },
      tokens.teacher
    );
    assert.equal(teacherAdmWrite.status, 403);
    const teacherWa = await apiFetch('/api/whatsapp/messages', {}, tokens.teacher);
    assert.equal(teacherWa.status, 200);

    // Chairman & Principal permissions: can view financial reports, blocked from editing settings or users
    const chairFeesRep = await apiFetch('/api/reports/fees', {}, tokens.chairman);
    assert.equal(chairFeesRep.status, 200);
    const principalFeesRep = await apiFetch('/api/reports/defaulters', {}, tokens.principal);
    assert.equal(principalFeesRep.status, 200);
    const chairUsersDeny = await apiFetch('/api/users', {}, tokens.chairman);
    assert.equal(chairUsersDeny.status, 403);

    // Staff permissions: can list invoices, blocked from updating school settings or fee structures
    const staffInvOk = await apiFetch('/api/fees/invoices', {}, tokens.staff);
    assert.equal(staffInvOk.status, 200);
    const staffStructDeny = await apiFetch(
      '/api/fees/structures',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grade: 'Grade 3', title: 'Lab Fee', amount: 1200 }),
      },
      tokens.staff
    );
    assert.equal(staffStructDeny.status, 403);

    // School Admin can create staff in their own school, but cannot create a super_admin
    const adminCreateSuperDeny = await apiFetch(
      '/api/users',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'rogue.super',
          full_name: 'Rogue Super',
          role: 'super_admin',
          password: 'Password123',
        }),
      },
      tokens.admin
    );
    assert.equal(adminCreateSuperDeny.status, 403);

    const adminCreateTeacher = await apiFetch(
      '/api/users',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'new.teacher1',
          full_name: 'Meera Iyer',
          email: 'meera@school.edu',
          role: 'teacher',
          password: 'Password123',
        }),
      },
      tokens.admin
    );
    assert.equal(adminCreateTeacher.status, 201);

    const newTeacherLogin = await loginAs('new.teacher1', 'Password123');
    assert.equal(newTeacherLogin.status, 200);
    assert.equal(newTeacherLogin.body.user?.role, 'teacher');

    // Butterfly Kids admin is scoped strictly to tenant 2 (Butterfly Kids Pre-School)
    const bkAdminLogin = await loginAs('bk.admin', 'Admin@123');
    assert.equal(bkAdminLogin.status, 200);
    const bkSettingsRes = await apiFetch('/api/settings', {}, bkAdminLogin.body.token);
    assert.equal(bkSettingsRes.status, 200);
    const bkSettings = (await bkSettingsRes.json()) as { settings: { school_name: string } };
    assert.equal(bkSettings.settings.school_name, 'Butterfly Kids Pre-School');
  });

  it('enforces security headers, password rotation, rate limiting, audit logs, CSV/URL sanitization, and safe backups', async () => {
    // 1. Security headers + auth context does not leak demo auto-login by default
    const ctxRes = await fetch(`${baseUrl}/api/auth/context`);
    assert.equal(ctxRes.status, 200);
    assert.equal(ctxRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(ctxRes.headers.get('x-frame-options'), 'DENY');
    assert.ok((ctxRes.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    const ctxJson = (await ctxRes.json()) as { demo_login_enabled: boolean };
    assert.equal(ctxJson.demo_login_enabled, false);

    // 2. Weak password rejected
    const weakUserRes = await apiFetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'weak.user',
        full_name: 'Weak User',
        role: 'staff',
        password: '123',
      }),
    });
    assert.equal(weakUserRes.status, 400);

    // 3. Reject unsafe logo/website URLs (XSS / javascript:)
    const badLogoRes = await apiFetch('/api/tenants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad URL School',
        slug: 'bad-url-school',
        logo_url: 'javascript:alert(1)',
      }),
    });
    assert.equal(badLogoRes.status, 400);

    const badSvgRes = await apiFetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        logo_url: 'data:image/svg+xml;utf8,<svg><script>alert(1)</script></svg>',
      }),
    });
    assert.equal(badSvgRes.status, 400);

    // 4. Own password change revokes other sessions while keeping current session
    const sess1 = await loginAs('staff', 'Staff@123');
    const sess2 = await loginAs('staff', 'Staff@123');
    assert.equal(sess1.status, 200);
    assert.equal(sess2.status, 200);

    const wrongPwRes = await apiFetch(
      '/api/auth/change-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: 'WrongPassword1', new_password: 'NewStaff@123' }),
      },
      sess1.body.token
    );
    assert.equal(wrongPwRes.status, 401);

    const changePwRes = await apiFetch(
      '/api/auth/change-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: 'Staff@123', new_password: 'NewStaff@123' }),
      },
      sess1.body.token
    );
    assert.equal(changePwRes.status, 200);

    // Session 1 stays valid; Session 2 is revoked
    const sess1Check = await apiFetch('/api/admissions', {}, sess1.body.token);
    assert.equal(sess1Check.status, 200);
    const sess2Check = await apiFetch('/api/admissions', {}, sess2.body.token);
    assert.equal(sess2Check.status, 401);

    // 5. Financial summary redacted for teacher & audit/backup restricted by role
    const teacherLogin = await loginAs('teacher', 'Teacher@123');
    assert.equal(teacherLogin.status, 200);
    const teacherSumRes = await apiFetch('/api/reports/summary', {}, teacherLogin.body.token);
    assert.equal(teacherSumRes.status, 200);
    const teacherSum = (await teacherSumRes.json()) as { fees: unknown };
    assert.equal(teacherSum.fees, null);

    const teacherAuditDeny = await apiFetch('/api/audit-logs', {}, teacherLogin.body.token);
    assert.equal(teacherAuditDeny.status, 403);
    const teacherBackupDeny = await apiFetch('/api/backup/export', {}, teacherLogin.body.token);
    assert.equal(teacherBackupDeny.status, 403);

    // 6. CSV formula injection prevention
    const formulaAdm = await apiFetch('/api/admissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        student_name: '=CMD("calc")',
        grade: 'Grade 4',
        parent_name: '+SUM(1,2)',
        parent_phone: '9811122233',
      }),
    });
    assert.equal(formulaAdm.status, 201);
    const admCsvRes = await apiFetch('/api/reports/export/admissions');
    assert.equal(admCsvRes.status, 200);
    const admCsv = await admCsvRes.text();
    assert.ok(admCsv.includes("'=CMD"));
    assert.ok(admCsv.includes("'+SUM"));

    // 7. Audit log + JSON backup export contain expected records without password hashes
    const auditRes = await apiFetch('/api/audit-logs');
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as { logs: Array<{ action: string }> };
    assert.ok(auditJson.logs.some((l) => l.action === 'PASSWORD_CHANGED'));

    const backupRes = await apiFetch('/api/backup/export');
    assert.equal(backupRes.status, 200);
    const backupText = await backupRes.text();
    assert.ok(!backupText.includes('password_hash'));

    // 8. Brute-force login rate limit returns 429 after repeated failures
    for (let i = 0; i < 10; i++) {
      const fail = await loginAs('rate.target', 'WrongPass@1');
      assert.equal(fail.status, 401);
    }
    const throttled = await loginAs('rate.target', 'WrongPass@1');
    assert.equal(throttled.status, 429);
  });

  it('supports academic batches, previous student CSV import, and promote-to-next-year with graduation and fee generation', async () => {
    const batchRes = await apiFetch('/api/admissions/batches');
    assert.equal(batchRes.status, 200);
    const batchJson = (await batchRes.json()) as {
      current_academic_year: string;
      next_academic_year: string;
      batches: string[];
    };
    assert.equal(batchJson.current_academic_year, '2026-2027');
    assert.equal(batchJson.next_academic_year, '2027-2028');
    assert.ok(batchJson.batches.includes('2025-2026'));

    // Teacher cannot import or promote
    const teacherLogin = await loginAs('teacher', 'Teacher@123');
    const teacherImpDeny = await apiFetch(
      '/api/admissions/import',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv_text: 'student_name,grade,parent_name,parent_phone\nA,Grade 1,B,9999999999' }),
      },
      teacherLogin.body.token
    );
    assert.equal(teacherImpDeny.status, 403);

    // Import previous students into 2025-2026 (including Grade 4 + Grade 12 + invalid row)
    const csvPayload = [
      'student_name,grade,parent_name,parent_phone,parent_email,application_no,opening_due',
      '"Ishaan Kulkarni",4,"Deepak Kulkarni",9822001100,deepak@example.com,ADM-2025-0701,3500',
      '"Nandini Verma",Grade 12,"Ramesh Verma",9822002200,ramesh@example.com,ADM-2025-0702,0',
      '"Incomplete Row","","NoGrade Parent",9822003300,,,0',
    ].join('\r\n');

    const impRes = await apiFetch('/api/admissions/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        csv_text: csvPayload,
        default_batch: '2025-2026',
        default_status: 'enrolled',
        skip_duplicates: true,
      }),
    });
    assert.equal(impRes.status, 201);
    const impData = (await impRes.json()) as {
      imported_count: number;
      failed_count: number;
      imported: Array<{ id: number; application_no: string; grade: string; academic_batch: string }>;
    };
    assert.equal(impData.imported_count, 2);
    assert.equal(impData.failed_count, 1);
    assert.equal(impData.imported[0].grade, 'Grade 4');
    assert.equal(impData.imported[0].academic_batch, '2025-2026');

    // Re-importing skips duplicates cleanly
    const dupImpRes = await apiFetch('/api/admissions/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        csv_text: csvPayload,
        default_batch: '2025-2026',
        skip_duplicates: true,
      }),
    });
    assert.equal(dupImpRes.status, 201);
    const dupImpData = (await dupImpRes.json()) as { imported_count: number; skipped_count: number };
    assert.equal(dupImpData.imported_count, 0);
    assert.equal(dupImpData.skipped_count, 2);

    // Previous opening due invoice was created
    const ishaanLedger = await (await apiFetch('/api/fees/by-admission/ADM-2025-0701')).json() as {
      invoices: Array<{ title: string; total_amount: number }>;
    };
    assert.ok(ishaanLedger.invoices.some((inv) => inv.title.includes('2025-2026') && inv.total_amount === 3500));

    // Filter admissions by academic_batch=2025-2026
    const batchListRes = await apiFetch('/api/admissions?academic_batch=2025-2026');
    assert.equal(batchListRes.status, 200);
    const batchList = (await batchListRes.json()) as {
      admissions: Array<{ application_no: string; academic_batch: string }>;
    };
    assert.equal(batchList.admissions.length, 2);

    // Promote 2025-2026 batch -> 2026-2027 (Grade 4 -> Grade 5 with Grade 5 recurring fees; Grade 12 -> graduated)
    const promoRes = await apiFetch('/api/admissions/promote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from_batch: '2025-2026',
        to_batch: '2026-2027',
        autoGenerateFees: true,
        includeOneTimeFees: false,
        sendNotifications: true,
      }),
    });
    assert.equal(promoRes.status, 200);
    const promoData = (await promoRes.json()) as {
      promoted_count: number;
      graduated_count: number;
      generated_invoices_count: number;
      notified_count: number;
      promoted_students: Array<{ from_grade: string; to_grade: string }>;
      graduated_students: Array<{ from_grade: string }>;
    };
    assert.equal(promoData.promoted_count, 1);
    assert.equal(promoData.graduated_count, 1);
    assert.equal(promoData.promoted_students[0].from_grade, 'Grade 4');
    assert.equal(promoData.promoted_students[0].to_grade, 'Grade 5');
    assert.equal(promoData.graduated_students[0].from_grade, 'Grade 12');
    assert.ok(promoData.generated_invoices_count >= 2);
    assert.ok(promoData.notified_count >= 2);

    // Confirm promoted student's invoices skipped one-time Admission Fee and included Grade 5 Tuition Fee
    const afterPromoLedger = await (await apiFetch('/api/fees/by-admission/ADM-2025-0701')).json() as {
      admission: { grade: string; academic_batch: string; status: string };
      invoices: Array<{ title: string }>;
    };
    assert.equal(afterPromoLedger.admission.grade, 'Grade 5');
    assert.equal(afterPromoLedger.admission.academic_batch, '2026-2027');
    assert.ok(afterPromoLedger.invoices.some((i) => i.title.includes('Tuition Fee - Term 1 (2026-2027)')));
    assert.ok(!afterPromoLedger.invoices.some((i) => i.title.includes('Admission Fee (2026-2027)')));

    // Confirm Grade 12 student is marked graduated
    const gradRes = await apiFetch(`/api/admissions/${impData.imported[1].id}`);
    const gradData = (await gradRes.json()) as { admission: { status: string; academic_batch: string } };
    assert.equal(gradData.admission.status, 'graduated');
    assert.equal(gradData.admission.academic_batch, '2026-2027');
  });

  it('supports Left Students/TC no-dues guard, Staff HR/Left Staff, Attendance alerts, and Exams/Report Cards', async () => {
    const teacherLogin = await loginAs('teacher', 'Teacher@123');
    assert.equal(teacherLogin.status, 200);
    const teacherToken = teacherLogin.body.token;

    // 1. Left Student + TC with pending fee no-dues guard
    const stuRes = await apiFetch('/api/admissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        student_name: 'Karan Bedi',
        grade: 'Grade 5',
        parent_name: 'Suresh Bedi',
        parent_phone: '9833001122',
        status: 'enrolled',
        autoGenerateFees: true,
      }),
    });
    assert.equal(stuRes.status, 201);
    const stuJson = (await stuRes.json()) as { admission: { id: number } };

    // Blocked without override when fees are unpaid
    const leaveBlock = await apiFetch(`/api/admissions/${stuJson.admission.id}/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaving_reason: 'Relocation' }),
    });
    assert.equal(leaveBlock.status, 400);

    // Allowed with admin override
    const leaveOk = await apiFetch(`/api/admissions/${stuJson.admission.id}/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leaving_reason: 'Relocated to Pune',
        conduct_remark: 'Very Good',
        force_with_dues: true,
        sendNotification: true,
      }),
    });
    assert.equal(leaveOk.status, 200);
    const leaveData = (await leaveOk.json()) as {
      tc_number: string;
      admission: { status: string; tc_number: string; leaving_reason: string };
    };
    assert.ok(leaveData.tc_number.startsWith('TC-'));
    assert.equal(leaveData.admission.status, 'left');

    const leftCsvRes = await apiFetch('/api/reports/export/left_students');
    assert.equal(leftCsvRes.status, 200);
    assert.ok((await leftCsvRes.text()).includes('Karan Bedi'));

    // Restore left student
    const rejoinStu = await apiFetch(`/api/admissions/${stuJson.admission.id}/rejoin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(rejoinStu.status, 200);
    assert.equal(((await rejoinStu.json()) as { admission: { status: string } }).admission.status, 'enrolled');

    // 2. Staff HR Directory + Left Staff + Staff Attendance (blocked for teacher)
    const teacherStaffDeny = await apiFetch('/api/staff', {}, teacherToken);
    assert.equal(teacherStaffDeny.status, 403);

    const createHrStaff = await apiFetch('/api/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: 'Deepa Krishnan',
        designation: 'English Teacher',
        department: 'Teaching',
        role: 'teacher',
        phone: '9845112233',
        email: 'deepa@school.edu',
        assigned_grade: 'Grade 5',
        monthly_salary: 38000,
      }),
    });
    assert.equal(createHrStaff.status, 201);
    const createdHr = (await createHrStaff.json()) as { staff: { id: number; emp_code: string; status: string } };
    assert.ok(createdHr.staff.emp_code.startsWith('EMP-'));
    assert.equal(createdHr.staff.status, 'active');

    // Save staff attendance while active
    const staffAttRes = await apiFetch('/api/attendance/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2026-12-12',
        entries: [{ staff_id: createdHr.staff.id, status: 'present', remarks: 'On time' }],
      }),
    });
    assert.equal(staffAttRes.status, 200);

    // Mark staff Left -> Relieving number issued -> Left Staff CSV
    const markStaffLeftRes = await apiFetch(`/api/staff/${createdHr.staff.id}/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaving_reason: 'Personal reasons' }),
    });
    assert.equal(markStaffLeftRes.status, 200);
    const leftStaffJson = (await markStaffLeftRes.json()) as {
      staff: { status: string; relieving_no: string };
    };
    assert.equal(leftStaffJson.staff.status, 'left');
    assert.ok(leftStaffJson.staff.relieving_no.startsWith('REL-'));

    const leftStaffCsv = await (await apiFetch('/api/reports/export/left_staff')).text();
    assert.ok(leftStaffCsv.includes('Deepa Krishnan'));

    // Rejoin staff
    const rejoinStaffRes = await apiFetch(`/api/staff/${createdHr.staff.id}/rejoin`, {
      method: 'POST',
    });
    assert.equal(rejoinStaffRes.status, 200);
    assert.equal(((await rejoinStaffRes.json()) as { staff: { status: string } }).staff.status, 'active');

    // 3. Student Attendance (Teacher allowed) + Absentee Alert + Summary
    const sheetRes = await apiFetch('/api/attendance/students?date=2026-12-12&grade=Grade%205', {}, teacherToken);
    assert.equal(sheetRes.status, 200);
    const sheetJson = (await sheetRes.json()) as { records: Array<{ admission_id: number }> };
    assert.ok(sheetJson.records.length >= 2);

    const saveAttRes = await apiFetch(
      '/api/attendance/students',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: '2026-12-12',
          grade: 'Grade 5',
          sendAbsentAlerts: true,
          entries: [
            { admission_id: sheetJson.records[0].admission_id, status: 'absent', remarks: 'Fever' },
            { admission_id: sheetJson.records[1].admission_id, status: 'present' },
          ],
        }),
      },
      teacherToken
    );
    assert.equal(saveAttRes.status, 200);
    const saveAttJson = (await saveAttRes.json()) as { present_count: number; absent_count: number; alerts_sent: number };
    assert.equal(saveAttJson.present_count, 1);
    assert.equal(saveAttJson.absent_count, 1);
    assert.equal(saveAttJson.alerts_sent, 1);

    const attSumRes = await apiFetch('/api/attendance/students/summary?grade=Grade%205', {}, teacherToken);
    assert.equal(attSumRes.status, 200);
    const attSum = (await attSumRes.json()) as { summary: Array<{ attendance_pct: number }> };
    assert.ok(attSum.summary.length >= 2);

    // 4. Exams, Marks Entry & Printable Progress Report Card (Teacher allowed)
    const exRes = await apiFetch(
      '/api/exams',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Unit Test 1',
          grade: 'Grade 5',
          subject: 'Science',
          exam_date: '2026-12-10',
          max_marks: 50,
          pass_marks: 18,
        }),
      },
      teacherToken
    );
    assert.equal(exRes.status, 201);
    const examObj = ((await exRes.json()) as { exam: { id: number } }).exam;

    // Reject out-of-range marks (> 50)
    const badMarks = await apiFetch(
      `/api/exams/${examObj.id}/marks`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries: [{ admission_id: sheetJson.records[0].admission_id, marks_obtained: 80 }],
        }),
      },
      teacherToken
    );
    assert.equal(badMarks.status, 400);

    const marksOk = await apiFetch(
      `/api/exams/${examObj.id}/marks`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries: [{ admission_id: sheetJson.records[0].admission_id, marks_obtained: 46, remarks: 'Great work' }],
        }),
      },
      teacherToken
    );
    assert.equal(marksOk.status, 200);

    const rcRes = await apiFetch(`/api/students/${sheetJson.records[0].admission_id}/report-card`, {}, teacherToken);
    assert.equal(rcRes.status, 200);
    const rc = (await rcRes.json()) as {
      subjects: Array<{ subject: string; grade_letter: string; passed: boolean }>;
      totals: { overall_percentage: number; overall_grade: string };
      attendance: { total_days: number };
    };
    assert.ok(rc.subjects.some((s) => s.subject === 'Science' && s.grade_letter === 'A+' && s.passed));
    assert.ok(rc.totals.overall_percentage >= 90);
    assert.equal(rc.attendance.total_days, 1);
  });

  it('supports Timetable, Homework, Notices, and role-scoped Student 360 Profile', async () => {
    const teacherLogin = await loginAs('teacher', 'Teacher@123');
    const teacherToken = teacherLogin.body.token;

    // 1. Class Timetable (create/upsert, list, delete)
    const ttCreate = await apiFetch(
      '/api/timetable',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grade: 'Grade 5',
          day_of_week: 'Wednesday',
          period_no: 3,
          start_time: '11:00',
          end_time: '11:45',
          subject: 'Computer Science',
          teacher_name: 'Ms. Priya Menon',
          room_no: 'Lab 2',
        }),
      },
      teacherToken
    );
    assert.equal(ttCreate.status, 201);
    const ttSlot = ((await ttCreate.json()) as { slot: { id: number; subject: string } }).slot;
    assert.equal(ttSlot.subject, 'Computer Science');

    const ttList = (await (await apiFetch('/api/timetable?grade=Grade%205', {}, teacherToken)).json()) as {
      slots: Array<{ subject: string }>;
    };
    assert.ok(ttList.slots.some((s) => s.subject === 'Computer Science'));

    const ttDel = await apiFetch(`/api/timetable/${ttSlot.id}`, { method: 'DELETE' }, teacherToken);
    assert.equal(ttDel.status, 200);

    // 2. Homework (create, list, delete)
    const hwRes = await apiFetch(
      '/api/homework',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grade: 'Grade 5',
          subject: 'Science',
          title: 'Solar System Model',
          description: 'Prepare labeled chart of planets',
          due_date: '2026-12-20',
        }),
      },
      teacherToken
    );
    assert.equal(hwRes.status, 201);
    const hwItem = ((await hwRes.json()) as { homework: { id: number; title: string } }).homework;
    assert.equal(hwItem.title, 'Solar System Model');

    const hwList = (await (await apiFetch('/api/homework?grade=Grade%205', {}, teacherToken)).json()) as {
      homework: Array<{ title: string }>;
    };
    assert.ok(hwList.homework.some((h) => h.title === 'Solar System Model'));

    // 3. School Notices (create, list, delete)
    const noticeRes = await apiFetch(
      '/api/notices',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Science Exhibition 2026',
          category: 'event',
          target_grade: 'Grade 5',
          event_date: '2026-12-22',
          body: 'Students present projects in the main auditorium.',
        }),
      },
      teacherToken
    );
    assert.equal(noticeRes.status, 201);
    const noticesList = (await (await apiFetch('/api/notices', {}, teacherToken)).json()) as {
      notices: Array<{ title: string }>;
    };
    assert.ok(noticesList.notices.some((n) => n.title === 'Science Exhibition 2026'));

    // 4. Student 360 Profile redacts fees for teacher, exposes full ledger for superadmin/admin
    const stu360Teacher = (await (await apiFetch('/api/students/1/profile360', {}, teacherToken)).json()) as {
      fees_redacted: boolean;
      invoices: unknown[];
      student: { application_no: string };
    };
    assert.equal(stu360Teacher.fees_redacted, true);
    assert.equal(stu360Teacher.invoices.length, 0);

    const stu360Super = (await (await apiFetch('/api/students/1/profile360')).json()) as {
      fees_redacted: boolean;
      invoices: unknown[];
    };
    assert.equal(stu360Super.fees_redacted, false);
    assert.ok(stu360Super.invoices.length >= 1);
  });

  it('provides isolated Demo International School accounts (demo & demo.teacher) safely', async () => {
    // 1-click Demo Sandbox endpoint logs into isolated 'demo' tenant as admin or teacher
    const demoAdminRes = await fetch(`${baseUrl}/api/auth/demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'admin' }),
    });
    assert.equal(demoAdminRes.status, 200);
    const demoAdmin = (await demoAdminRes.json()) as {
      token: string;
      user: { username: string; role: string };
      tenant: { slug: string; name: string };
    };
    assert.equal(demoAdmin.user.username, 'demo');
    assert.equal(demoAdmin.user.role, 'admin');
    assert.equal(demoAdmin.tenant.slug, 'demo');
    assert.equal(demoAdmin.tenant.name, 'Demo International School');

    // Manual login with demo / Demo@123 also works
    const manualDemo = await loginAs('demo', 'Demo@123');
    assert.equal(manualDemo.status, 200);
    assert.equal(manualDemo.body.tenant?.slug, 'demo');

    // Demo Teacher login
    const demoTeacherRes = await fetch(`${baseUrl}/api/auth/demo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'teacher' }),
    });
    assert.equal(demoTeacherRes.status, 200);
    const demoTeacher = (await demoTeacherRes.json()) as {
      user: { username: string; role: string };
      tenant: { slug: string };
    };
    assert.equal(demoTeacher.user.username, 'demo.teacher');
    assert.equal(demoTeacher.user.role, 'teacher');
    assert.equal(demoTeacher.tenant.slug, 'demo');

    // Demo account CANNOT create tenants or access Greenfield/Butterfly Kids tenants (403)
    const demoTenantDeny = await apiFetch(
      '/api/tenants',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Rogue School' }),
      },
      demoAdmin.token
    );
    assert.equal(demoTenantDeny.status, 403);

    const demoCrossDeny = await apiFetch(
      '/api/admissions',
      { headers: { 'X-Tenant-ID': '1' } },
      demoAdmin.token
    );
    assert.equal(demoCrossDeny.status, 403);
  });

  it('supports School Logo and Official Emblem updates, SVG base64 validation, and auth context branding', async () => {
    // 1. Public /api/auth/context exposes both logo_url and emblem_url for login screen branding
    const ctxRes = await fetch(`${baseUrl}/api/auth/context?tenant=butterfly-kids`);
    assert.equal(ctxRes.status, 200);
    const ctxData = (await ctxRes.json()) as {
      tenant: { slug: string; logo_url: string; emblem_url: string };
    };
    assert.equal(ctxData.tenant.slug, 'butterfly-kids');
    assert.ok(ctxData.tenant.logo_url.startsWith('data:image/svg+xml'));
    assert.ok(ctxData.tenant.emblem_url.startsWith('data:image/svg+xml'));

    // 2. School Admin can upload/update custom SVG base64 Logo & Emblem via PUT /api/settings
    const adminLogin = await loginAs('admin', 'Admin@123');
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.body.token!;

    const safeSvgB64 = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#16a34a"/></svg>',
      'utf8'
    ).toString('base64');
    const emblemDataUri = `data:image/svg+xml;base64,${safeSvgB64}`;

    const updSettingsRes = await apiFetch(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          emblem_url: emblemDataUri,
        }),
      },
      adminToken
    );
    assert.equal(updSettingsRes.status, 200);
    const updSettingsData = (await updSettingsRes.json()) as {
      settings: { logo_url: string; emblem_url: string };
    };
    assert.equal(updSettingsData.settings.emblem_url, emblemDataUri);

    // Verify GET /api/settings & /api/auth/context immediately reflect synced tenant.emblem_url
    const getSettingsRes = await apiFetch('/api/settings', {}, adminToken);
    assert.equal(getSettingsRes.status, 200);
    const getSettingsData = (await getSettingsRes.json()) as {
      settings: { emblem_url: string };
      tenant: { emblem_url: string };
    };
    assert.equal(getSettingsData.settings.emblem_url, emblemDataUri);
    assert.equal(getSettingsData.tenant.emblem_url, emblemDataUri);
    const ctxUpdatedRes = await fetch(`${baseUrl}/api/auth/context?tenant=schooldesk-node-ts`);
    assert.equal(ctxUpdatedRes.status, 200);
    const ctxUpdated = (await ctxUpdatedRes.json()) as {
      tenant: { emblem_url: string };
    };
    assert.equal(ctxUpdated.tenant.emblem_url, emblemDataUri);

    // 3. XSS inside base64 SVG emblem must be rejected
    const xssSvgB64 = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8'
    ).toString('base64');
    const badSvgRes = await apiFetch(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          emblem_url: `data:image/svg+xml;base64,${xssSvgB64}`,
        }),
      },
      adminToken
    );
    assert.equal(badSvgRes.status, 400);

    // 4. Super Admin can update tenant logo & emblem via PATCH /api/tenants/:id
    const patchRes = await apiFetch('/api/tenants/2', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emblem_url: 'https://example.com/butterfly-emblem.png',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchData = (await patchRes.json()) as { tenant: { emblem_url: string } };
    assert.equal(patchData.tenant.emblem_url, 'https://example.com/butterfly-emblem.png');

    // Verify GET /api/settings?tenant=butterfly-kids matches synced emblem_url
    const bkSettingsRes = await apiFetch('/api/settings?tenant=butterfly-kids');
    assert.equal(bkSettingsRes.status, 200);
    const bkSettings = (await bkSettingsRes.json()) as { settings: { emblem_url: string } };
    assert.equal(bkSettings.settings.emblem_url, 'https://example.com/butterfly-emblem.png');

    // 5. Clearing emblem_url to empty string works cleanly
    const clearRes = await apiFetch(
      '/api/settings',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emblem_url: '' }),
      },
      adminToken
    );
    assert.equal(clearRes.status, 200);
    const clearData = (await clearRes.json()) as { settings: { emblem_url: string } };
    assert.equal(clearData.settings.emblem_url, '');
  });
});
