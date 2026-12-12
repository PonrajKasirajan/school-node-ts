import { DatabaseSync } from 'node:sqlite';
import type { ReportFilter } from '../types.ts';

function buildDateGradeWhere(
  tenantCol: string,
  tenantId: number,
  dateCol: string,
  gradeCol: string | null,
  filter: ReportFilter
): { where: string; params: Array<string | number> } {
  const clauses: string[] = [`${tenantCol} = ?`];
  const params: Array<string | number> = [tenantId];

  if (filter.from) {
    clauses.push(`substr(${dateCol}, 1, 10) >= ?`);
    params.push(filter.from);
  }
  if (filter.to) {
    clauses.push(`substr(${dateCol}, 1, 10) <= ?`);
    params.push(filter.to);
  }
  if (filter.grade && gradeCol) {
    clauses.push(`${gradeCol} = ?`);
    params.push(filter.grade);
  }

  return {
    where: `WHERE ${clauses.join(' AND ')}`,
    params,
  };
}

export function getExecutiveSummary(
  db: DatabaseSync,
  tenantId: number,
  filter: ReportFilter = {},
  includeFinancial = true
) {
  const admFilter = buildDateGradeWhere('tenant_id', tenantId, 'applied_at', 'grade', filter);
  const admRows = db
    .prepare(`SELECT status, COUNT(*) AS count FROM admissions ${admFilter.where} GROUP BY status`)
    .all(...admFilter.params) as Array<{ status: string; count: number }>;

  const admissionCounts: Record<string, number> = {
    total: 0,
    applied: 0,
    under_review: 0,
    approved: 0,
    enrolled: 0,
    graduated: 0,
    left: 0,
    rejected: 0,
  };
  for (const r of admRows) {
    admissionCounts[r.status] = r.count;
    admissionCounts.total += r.count;
  }
  const conversionRate =
    admissionCounts.total > 0
      ? Number(((admissionCounts.enrolled / admissionCounts.total) * 100).toFixed(1))
      : 0;

  const invFilter = buildDateGradeWhere('i.tenant_id', tenantId, 'i.created_at', 'a.grade', filter);
  const feeSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(i.total_amount), 0) AS total_billed,
         COALESCE(SUM(i.discount_amount), 0) AS total_discount,
         COALESCE(SUM(i.total_amount - i.discount_amount), 0) AS net_billed,
         COALESCE(SUM(i.paid_amount), 0) AS total_collected,
         COALESCE(SUM(MAX(0, i.total_amount - i.discount_amount - i.paid_amount)), 0) AS total_pending,
         COALESCE(SUM(CASE WHEN i.status = 'overdue' THEN 1 ELSE 0 END), 0) AS overdue_count,
         COALESCE(SUM(CASE WHEN i.status = 'overdue' THEN MAX(0, i.total_amount - i.discount_amount - i.paid_amount) ELSE 0 END), 0) AS overdue_amount
       FROM fee_invoices i
       JOIN admissions a ON a.id = i.admission_id AND a.tenant_id = i.tenant_id
       ${invFilter.where}`
    )
    .get(...invFilter.params) as {
    total_billed: number;
    total_discount: number;
    net_billed: number;
    total_collected: number;
    total_pending: number;
    overdue_count: number;
    overdue_amount: number;
  };

  const collectionRate =
    feeSummary.net_billed > 0
      ? Number(((feeSummary.total_collected / feeSummary.net_billed) * 100).toFixed(1))
      : 0;

  const waFilter = buildDateGradeWhere('w.tenant_id', tenantId, 'w.sent_at', 'a.grade', filter);
  const waRows = db
    .prepare(
      `SELECT w.status, COUNT(*) AS count
       FROM whatsapp_messages w
       LEFT JOIN admissions a ON a.id = w.admission_id AND a.tenant_id = w.tenant_id
       ${waFilter.where}
       GROUP BY w.status`
    )
    .all(...waFilter.params) as Array<{ status: string; count: number }>;

  const waSummary = { total: 0, delivered_or_sent: 0, failed: 0 };
  for (const r of waRows) {
    waSummary.total += r.count;
    if (r.status === 'failed') waSummary.failed += r.count;
    else waSummary.delivered_or_sent += r.count;
  }

  const emailFilter = buildDateGradeWhere('e.tenant_id', tenantId, 'e.sent_at', 'a.grade', filter);
  const emailRows = db
    .prepare(
      `SELECT e.status, COUNT(*) AS count
       FROM email_messages e
       LEFT JOIN admissions a ON a.id = e.admission_id AND a.tenant_id = e.tenant_id
       ${emailFilter.where}
       GROUP BY e.status`
    )
    .all(...emailFilter.params) as Array<{ status: string; count: number }>;

  const emailSummary = { total: 0, delivered_or_sent: 0, failed: 0 };
  for (const r of emailRows) {
    emailSummary.total += r.count;
    if (r.status === 'failed') emailSummary.failed += r.count;
    else emailSummary.delivered_or_sent += r.count;
  }

  const gradeParams: Array<string | number> = [tenantId];
  let gradeWhere = 'WHERE a.tenant_id = ?';
  if (filter.grade) {
    gradeWhere += ' AND a.grade = ?';
    gradeParams.push(filter.grade);
  }

  const gradeBreakdown = db
    .prepare(
      `SELECT
         a.grade,
         COUNT(DISTINCT a.id) AS total_students,
         COUNT(DISTINCT CASE WHEN a.status = 'enrolled' THEN a.id END) AS enrolled_students,
         COALESCE(SUM(i.total_amount - i.discount_amount), 0) AS net_billed,
         COALESCE(SUM(i.paid_amount), 0) AS total_collected,
         COALESCE(SUM(MAX(0, i.total_amount - i.discount_amount - i.paid_amount)), 0) AS total_pending
       FROM admissions a
       LEFT JOIN fee_invoices i ON i.admission_id = a.id AND i.tenant_id = a.tenant_id
       ${gradeWhere}
       GROUP BY a.grade
       ORDER BY a.grade ASC`
    )
    .all(...gradeParams) as Array<{
    grade: string;
    total_students: number;
    enrolled_students: number;
    net_billed: number;
    total_collected: number;
    total_pending: number;
  }>;

  return {
    admissions: {
      ...admissionCounts,
      conversion_rate: conversionRate,
    },
    fees: includeFinancial
      ? {
          ...feeSummary,
          collection_rate: collectionRate,
        }
      : null,
    whatsapp: waSummary,
    email: emailSummary,
    grade_breakdown: includeFinancial
      ? gradeBreakdown
      : gradeBreakdown.map((g) => ({
          grade: g.grade,
          total_students: g.total_students,
          enrolled_students: g.enrolled_students,
        })),
  };
}

export function getAdmissionsReport(
  db: DatabaseSync,
  tenantId: number,
  filter: ReportFilter = {}
) {
  const { where, params } = buildDateGradeWhere('tenant_id', tenantId, 'applied_at', 'grade', filter);
  const extraClause = filter.status ? `${where} AND status = ?` : where;
  const fullParams = filter.status ? [...params, filter.status] : params;

  const rows = db
    .prepare(`SELECT * FROM admissions ${extraClause} ORDER BY applied_at DESC, id DESC`)
    .all(...fullParams);

  const byStatus = db
    .prepare(`SELECT status, COUNT(*) AS count FROM admissions ${where} GROUP BY status`)
    .all(...params);

  const byGrade = db
    .prepare(
      `SELECT grade,
              COUNT(*) AS total,
              SUM(CASE WHEN status = 'enrolled' THEN 1 ELSE 0 END) AS enrolled,
              SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
              SUM(CASE WHEN status IN ('applied', 'under_review') THEN 1 ELSE 0 END) AS in_pipeline
       FROM admissions ${where}
       GROUP BY grade
       ORDER BY grade ASC`
    )
    .all(...params);

  return { by_status: byStatus, by_grade: byGrade, records: rows };
}

export function getFeesReport(
  db: DatabaseSync,
  tenantId: number,
  filter: ReportFilter = {}
) {
  const invFilter = buildDateGradeWhere('i.tenant_id', tenantId, 'i.created_at', 'a.grade', filter);
  const invoices = db
    .prepare(
      `SELECT i.*, a.student_name, a.application_no, a.grade, a.parent_name, a.whatsapp_number,
              MAX(0, i.total_amount - i.discount_amount - i.paid_amount) AS balance_amount
       FROM fee_invoices i
       JOIN admissions a ON a.id = i.admission_id AND a.tenant_id = i.tenant_id
       ${invFilter.where}
       ORDER BY i.created_at DESC, i.id DESC`
    )
    .all(...invFilter.params);

  const payFilter = buildDateGradeWhere('p.tenant_id', tenantId, 'p.paid_at', 'a.grade', filter);
  const payments = db
    .prepare(
      `SELECT p.*, a.student_name, a.application_no, a.grade, i.invoice_no, i.title AS invoice_title
       FROM fee_payments p
       JOIN admissions a ON a.id = p.admission_id AND a.tenant_id = p.tenant_id
       JOIN fee_invoices i ON i.id = p.invoice_id AND i.tenant_id = p.tenant_id
       ${payFilter.where}
       ORDER BY p.paid_at DESC, p.id DESC`
    )
    .all(...payFilter.params);

  const byMethod = db
    .prepare(
      `SELECT p.payment_method, COUNT(*) AS transactions, COALESCE(SUM(p.amount), 0) AS total_amount
       FROM fee_payments p
       JOIN admissions a ON a.id = p.admission_id AND a.tenant_id = p.tenant_id
       ${payFilter.where}
       GROUP BY p.payment_method
       ORDER BY total_amount DESC`
    )
    .all(...payFilter.params);

  const byGrade = db
    .prepare(
      `SELECT a.grade,
              COUNT(i.id) AS invoice_count,
              COALESCE(SUM(i.total_amount - i.discount_amount), 0) AS net_billed,
              COALESCE(SUM(i.paid_amount), 0) AS collected,
              COALESCE(SUM(MAX(0, i.total_amount - i.discount_amount - i.paid_amount)), 0) AS pending
       FROM fee_invoices i
       JOIN admissions a ON a.id = i.admission_id AND a.tenant_id = i.tenant_id
       ${invFilter.where}
       GROUP BY a.grade
       ORDER BY a.grade ASC`
    )
    .all(...invFilter.params);

  return {
    by_payment_method: byMethod,
    by_grade: byGrade,
    invoices,
    payments,
  };
}

export function getDefaultersReport(
  db: DatabaseSync,
  tenantId: number,
  filter: ReportFilter = {}
) {
  const clauses = [
    'a.tenant_id = ?',
    '(i.total_amount - i.discount_amount - i.paid_amount) > 0',
  ];
  const params: Array<string | number> = [tenantId];

  if (filter.grade) {
    clauses.push('a.grade = ?');
    params.push(filter.grade);
  }
  if (filter.from) {
    clauses.push('i.due_date >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    clauses.push('i.due_date <= ?');
    params.push(filter.to);
  }

  const rows = db
    .prepare(
      `SELECT
         a.id AS admission_id,
         a.application_no,
         a.student_name,
         a.grade,
         a.parent_name,
         a.whatsapp_number,
         COUNT(i.id) AS pending_invoices,
         SUM(CASE WHEN i.status = 'overdue' THEN 1 ELSE 0 END) AS overdue_invoices,
         COALESCE(SUM(i.total_amount - i.discount_amount), 0) AS net_billed,
         COALESCE(SUM(i.paid_amount), 0) AS total_paid,
         COALESCE(SUM(MAX(0, i.total_amount - i.discount_amount - i.paid_amount)), 0) AS balance_due,
         MIN(i.due_date) AS earliest_due_date,
         (
           SELECT MAX(w.sent_at)
           FROM whatsapp_messages w
           WHERE w.tenant_id = a.tenant_id AND w.admission_id = a.id AND w.category = 'fee_reminder'
         ) AS last_reminder_at
       FROM admissions a
       JOIN fee_invoices i ON i.admission_id = a.id AND i.tenant_id = a.tenant_id
       WHERE ${clauses.join(' AND ')}
       GROUP BY a.id
       ORDER BY balance_due DESC, earliest_due_date ASC`
    )
    .all(...params);

  return {
    total_defaulters: rows.length,
    total_balance_due: rows.reduce(
      (sum, r) => sum + Number((r as { balance_due: number }).balance_due || 0),
      0
    ),
    records: rows,
  };
}

export function getWhatsAppReport(
  db: DatabaseSync,
  tenantId: number,
  filter: ReportFilter = {}
) {
  const { where, params } = buildDateGradeWhere('w.tenant_id', tenantId, 'w.sent_at', 'a.grade', filter);

  const byCategory = db
    .prepare(
      `SELECT w.category, COUNT(*) AS count
       FROM whatsapp_messages w
       LEFT JOIN admissions a ON a.id = w.admission_id AND a.tenant_id = w.tenant_id
       ${where}
       GROUP BY w.category
       ORDER BY count DESC`
    )
    .all(...params);

  const byStatus = db
    .prepare(
      `SELECT w.status, COUNT(*) AS count
       FROM whatsapp_messages w
       LEFT JOIN admissions a ON a.id = w.admission_id AND a.tenant_id = w.tenant_id
       ${where}
       GROUP BY w.status`
    )
    .all(...params);

  const messages = db
    .prepare(
      `SELECT w.*, a.student_name, a.grade, a.application_no
       FROM whatsapp_messages w
       LEFT JOIN admissions a ON a.id = w.admission_id AND a.tenant_id = w.tenant_id
       ${where}
       ORDER BY w.sent_at DESC, w.id DESC`
    )
    .all(...params);

  return {
    by_category: byCategory,
    by_status: byStatus,
    records: messages,
  };
}

export function getEmailReport(
  db: DatabaseSync,
  tenantId: number,
  filter: ReportFilter = {}
) {
  const { where, params } = buildDateGradeWhere('e.tenant_id', tenantId, 'e.sent_at', 'a.grade', filter);

  const byCategory = db
    .prepare(
      `SELECT e.category, COUNT(*) AS count
       FROM email_messages e
       LEFT JOIN admissions a ON a.id = e.admission_id AND a.tenant_id = e.tenant_id
       ${where}
       GROUP BY e.category
       ORDER BY count DESC`
    )
    .all(...params);

  const byStatus = db
    .prepare(
      `SELECT e.status, COUNT(*) AS count
       FROM email_messages e
       LEFT JOIN admissions a ON a.id = e.admission_id AND a.tenant_id = e.tenant_id
       ${where}
       GROUP BY e.status`
    )
    .all(...params);

  const messages = db
    .prepare(
      `SELECT e.*, a.student_name, a.grade, a.application_no
       FROM email_messages e
       LEFT JOIN admissions a ON a.id = e.admission_id AND a.tenant_id = e.tenant_id
       ${where}
       ORDER BY e.sent_at DESC, e.id DESC`
    )
    .all(...params);

  return {
    by_category: byCategory,
    by_status: byStatus,
    records: messages,
  };
}

export function exportReportCsv(
  db: DatabaseSync,
  tenantId: number,
  reportType: string,
  filter: ReportFilter = {}
): { filename: string; csv: string } {
  if (reportType === 'admissions') {
    const data = getAdmissionsReport(db, tenantId, filter);
    const headers = [
      'Application No',
      'Academic Batch',
      'Student Name',
      'Grade',
      'Status',
      'Parent Name',
      'Parent Phone',
      'WhatsApp Number',
      'Email',
      'Applied At',
      'Enrolled At',
    ];
    const rows = (data.records as Array<Record<string, unknown>>).map((r) => [
      r.application_no,
      r.academic_batch,
      r.student_name,
      r.grade,
      r.status,
      r.parent_name,
      r.parent_phone,
      r.whatsapp_number,
      r.parent_email,
      r.applied_at,
      r.enrolled_at ?? '',
    ]);
    return { filename: 'admissions-report.csv', csv: toCsv(headers, rows) };
  }

  if (reportType === 'fees' || reportType === 'invoices') {
    const data = getFeesReport(db, tenantId, filter);
    const headers = [
      'Invoice No',
      'Student Name',
      'Application No',
      'Grade',
      'Fee Title',
      'Total Amount',
      'Discount',
      'Paid Amount',
      'Balance Amount',
      'Due Date',
      'Status',
    ];
    const rows = (data.invoices as Array<Record<string, unknown>>).map((r) => [
      r.invoice_no,
      r.student_name,
      r.application_no,
      r.grade,
      r.title,
      r.total_amount,
      r.discount_amount,
      r.paid_amount,
      r.balance_amount,
      r.due_date,
      r.status,
    ]);
    return { filename: 'fees-invoices-report.csv', csv: toCsv(headers, rows) };
  }

  if (reportType === 'payments') {
    const data = getFeesReport(db, tenantId, filter);
    const headers = [
      'Receipt No',
      'Invoice No',
      'Student Name',
      'Grade',
      'Fee Title',
      'Amount',
      'Payment Method',
      'Reference No',
      'Paid At',
    ];
    const rows = (data.payments as Array<Record<string, unknown>>).map((r) => [
      r.receipt_no,
      r.invoice_no,
      r.student_name,
      r.grade,
      r.invoice_title,
      r.amount,
      r.payment_method,
      r.reference_no,
      r.paid_at,
    ]);
    return { filename: 'fee-payments-report.csv', csv: toCsv(headers, rows) };
  }

  if (reportType === 'defaulters') {
    const data = getDefaultersReport(db, tenantId, filter);
    const headers = [
      'Application No',
      'Student Name',
      'Grade',
      'Parent Name',
      'WhatsApp Number',
      'Pending Invoices',
      'Overdue Invoices',
      'Net Billed',
      'Total Paid',
      'Balance Due',
      'Earliest Due Date',
      'Last Reminder Sent',
    ];
    const rows = (data.records as Array<Record<string, unknown>>).map((r) => [
      r.application_no,
      r.student_name,
      r.grade,
      r.parent_name,
      r.whatsapp_number,
      r.pending_invoices,
      r.overdue_invoices,
      r.net_billed,
      r.total_paid,
      r.balance_due,
      r.earliest_due_date,
      r.last_reminder_at ?? '',
    ]);
    return { filename: 'fee-defaulters-report.csv', csv: toCsv(headers, rows) };
  }

  if (reportType === 'whatsapp') {
    const data = getWhatsAppReport(db, tenantId, filter);
    const headers = [
      'ID',
      'Sent At',
      'Recipient Name',
      'Recipient Phone',
      'Student Name',
      'Grade',
      'Category',
      'Provider',
      'Status',
      'Message Body',
    ];
    const rows = (data.records as Array<Record<string, unknown>>).map((r) => [
      r.id,
      r.sent_at,
      r.recipient_name,
      r.recipient_phone,
      r.student_name ?? '',
      r.grade ?? '',
      r.category,
      r.provider,
      r.status,
      r.message_body,
    ]);
    return { filename: 'whatsapp-communication-report.csv', csv: toCsv(headers, rows) };
  }

  if (reportType === 'email') {
    const data = getEmailReport(db, tenantId, filter);
    const headers = [
      'ID',
      'Sent At',
      'Recipient Name',
      'Recipient Email',
      'Student Name',
      'Grade',
      'Category',
      'Subject',
      'Provider',
      'Status',
      'Message Body',
    ];
    const rows = (data.records as Array<Record<string, unknown>>).map((r) => [
      r.id,
      r.sent_at,
      r.recipient_name,
      r.recipient_email,
      r.student_name ?? '',
      r.grade ?? '',
      r.category,
      r.subject,
      r.provider,
      r.status,
      r.message_body,
    ]);
    return { filename: 'email-communication-report.csv', csv: toCsv(headers, rows) };
  }

  if (reportType === 'left_students') {
    const rows = db
      .prepare("SELECT * FROM admissions WHERE tenant_id = ? AND status = 'left' ORDER BY left_date DESC, id DESC")
      .all(tenantId) as Array<Record<string, unknown>>;
    const headers = [
      'Application No',
      'TC Number',
      'Student Name',
      'Last Grade',
      'Batch',
      'Left Date',
      'Leaving Reason',
      'Conduct',
      'Parent Name',
      'Parent Phone',
    ];
    return {
      filename: 'left-students-tc-register.csv',
      csv: toCsv(
        headers,
        rows.map((r) => [
          r.application_no,
          r.tc_number,
          r.student_name,
          r.grade,
          r.academic_batch,
          r.left_date,
          r.leaving_reason,
          r.conduct_remark,
          r.parent_name,
          r.parent_phone,
        ])
      ),
    };
  }

  if (reportType === 'staff' || reportType === 'left_staff') {
    const statusFilter = reportType === 'left_staff' ? 'left' : 'active';
    const rows = db
      .prepare('SELECT * FROM staff_profiles WHERE tenant_id = ? AND status = ? ORDER BY id ASC')
      .all(tenantId, statusFilter) as Array<Record<string, unknown>>;
    const headers = [
      'Emp Code',
      'Full Name',
      'Designation',
      'Department',
      'Role',
      'Phone',
      'Email',
      'Qualification',
      'Assigned Grade',
      'Joining Date',
      'Monthly Salary',
      'Status',
      'Left Date',
      'Leaving Reason',
      'Relieving No',
    ];
    return {
      filename: reportType === 'left_staff' ? 'left-staff-register.csv' : 'active-staff-directory.csv',
      csv: toCsv(
        headers,
        rows.map((r) => [
          r.emp_code,
          r.full_name,
          r.designation,
          r.department,
          r.role,
          r.phone,
          r.email,
          r.qualification,
          r.assigned_grade,
          r.joining_date,
          r.monthly_salary,
          r.status,
          r.left_date,
          r.leaving_reason,
          r.relieving_no,
        ])
      ),
    };
  }

  if (reportType === 'attendance') {
    const rows = db
      .prepare(
        `SELECT sa.attendance_date, a.application_no, a.student_name, sa.grade, sa.academic_batch, sa.status, sa.remarks, sa.marked_by
         FROM student_attendance sa
         JOIN admissions a ON a.id = sa.admission_id AND a.tenant_id = sa.tenant_id
         WHERE sa.tenant_id = ?
         ORDER BY sa.attendance_date DESC, sa.grade ASC, a.student_name ASC`
      )
      .all(tenantId) as Array<Record<string, unknown>>;
    const headers = ['Date', 'Admission No', 'Student Name', 'Grade', 'Batch', 'Status', 'Remarks', 'Marked By'];
    return {
      filename: 'student-attendance-register.csv',
      csv: toCsv(
        headers,
        rows.map((r) => [
          r.attendance_date,
          r.application_no,
          r.student_name,
          r.grade,
          r.academic_batch,
          r.status,
          r.remarks,
          r.marked_by,
        ])
      ),
    };
  }

  throw new Error(`Unsupported CSV report type: ${reportType}`);
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const escape = (val: unknown): string => {
    let str = val === null || val === undefined ? '' : String(val);
    // Prevent CSV/spreadsheet formula injection on untrusted cell values
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [headers.map(escape).join(',')];
  for (const row of rows) {
    lines.push(row.map(escape).join(','));
  }
  return lines.join('\r\n');
}
