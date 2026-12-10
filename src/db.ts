import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SchoolSettings } from './types.ts';

export function createDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  initSchema(db);
  seedDefaults(db);
  return db;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_no TEXT UNIQUE NOT NULL,
      student_name TEXT NOT NULL,
      dob TEXT NOT NULL DEFAULT '',
      gender TEXT NOT NULL DEFAULT '',
      grade TEXT NOT NULL,
      parent_name TEXT NOT NULL,
      parent_phone TEXT NOT NULL,
      whatsapp_number TEXT NOT NULL,
      parent_email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      previous_school TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'applied',
      notes TEXT NOT NULL DEFAULT '',
      applied_at TEXT NOT NULL,
      enrolled_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fee_structures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grade TEXT NOT NULL,
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      frequency TEXT NOT NULL DEFAULT 'annual',
      is_mandatory INTEGER NOT NULL DEFAULT 1
    );

    DELETE FROM fee_structures
    WHERE id NOT IN (
      SELECT MIN(id)
      FROM fee_structures
      GROUP BY lower(trim(grade)), lower(trim(title))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_structures_grade_title
      ON fee_structures(grade COLLATE NOCASE, title COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS fee_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_no TEXT UNIQUE NOT NULL,
      admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      total_amount REAL NOT NULL,
      discount_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unpaid',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fee_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_no TEXT UNIQUE NOT NULL,
      invoice_id INTEGER NOT NULL REFERENCES fee_invoices(id) ON DELETE CASCADE,
      admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'cash',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      paid_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admission_id INTEGER REFERENCES admissions(id) ON DELETE SET NULL,
      recipient_name TEXT NOT NULL,
      recipient_phone TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'custom',
      template_name TEXT NOT NULL DEFAULT '',
      message_body TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'mock',
      status TEXT NOT NULL DEFAULT 'sent',
      external_message_id TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      wa_me_link TEXT NOT NULL DEFAULT '',
      sent_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admission_id INTEGER REFERENCES admissions(id) ON DELETE SET NULL,
      recipient_name TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'custom',
      subject TEXT NOT NULL,
      message_body TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'mock',
      status TEXT NOT NULL DEFAULT 'sent',
      external_message_id TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      mailto_link TEXT NOT NULL DEFAULT '',
      sent_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admissions_status ON admissions(status);
    CREATE INDEX IF NOT EXISTS idx_admissions_grade ON admissions(grade);
    CREATE INDEX IF NOT EXISTS idx_invoices_admission ON fee_invoices(admission_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_status ON fee_invoices(status);
    CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON fee_payments(paid_at);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_sent_at ON whatsapp_messages(sent_at);
    CREATE INDEX IF NOT EXISTS idx_email_sent_at ON email_messages(sent_at);
  `);
}

function seedDefaults(db: DatabaseSync): void {
  const defaultSettings: Record<string, string> = {
    school_name: 'Greenfield Public School',
    academic_year: '2026-2027',
    currency_symbol: '₹',
    whatsapp_mode: process.env.WHATSAPP_MODE === 'cloud_api' ? 'cloud_api' : 'mock',
    whatsapp_phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID ?? '',
    whatsapp_access_token: process.env.WHATSAPP_ACCESS_TOKEN ?? '',
    whatsapp_api_version: process.env.WHATSAPP_API_VERSION ?? 'v21.0',
    whatsapp_default_country_code: process.env.WHATSAPP_DEFAULT_COUNTRY_CODE ?? '91',
    email_mode: process.env.EMAIL_MODE === 'smtp' ? 'smtp' : 'mock',
    smtp_host: process.env.SMTP_HOST ?? '',
    smtp_port: process.env.SMTP_PORT ?? '587',
    smtp_secure: process.env.SMTP_SECURE === 'true' ? 'true' : 'false',
    smtp_user: process.env.SMTP_USER ?? '',
    smtp_pass: process.env.SMTP_PASS ?? '',
    smtp_from: process.env.SMTP_FROM ?? 'admissions@greenfieldschool.edu',
  };

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  for (const [key, value] of Object.entries(defaultSettings)) {
    insertSetting.run(key, value);
  }

  const fsCount = db.prepare('SELECT COUNT(*) AS cnt FROM fee_structures').get() as {
    cnt: number;
  };
  if (fsCount.cnt === 0) {
    const insertFeeStructure = db.prepare(
      'INSERT INTO fee_structures (grade, title, amount, frequency, is_mandatory) VALUES (?, ?, ?, ?, ?)'
    );
    const structures: Array<[string, string, number, string, number]> = [
      ['Nursery', 'Admission Fee', 5000, 'one_time', 1],
      ['Nursery', 'Tuition Fee - Term 1', 12000, 'quarterly', 1],
      ['KG', 'Admission Fee', 5000, 'one_time', 1],
      ['KG', 'Tuition Fee - Term 1', 13500, 'quarterly', 1],
      ['Grade 1', 'Admission Fee', 7500, 'one_time', 1],
      ['Grade 1', 'Tuition Fee - Term 1', 15000, 'quarterly', 1],
      ['Grade 1', 'Books & Activity Kit', 3500, 'annual', 1],
      ['Grade 5', 'Admission Fee', 8500, 'one_time', 1],
      ['Grade 5', 'Tuition Fee - Term 1', 18000, 'quarterly', 1],
      ['Grade 5', 'Books & Lab Fee', 4500, 'annual', 1],
      ['Grade 8', 'Admission Fee', 10000, 'one_time', 1],
      ['Grade 8', 'Tuition Fee - Term 1', 22000, 'quarterly', 1],
      ['Grade 8', 'Science & Computer Lab', 5500, 'annual', 1],
      ['Grade 10', 'Admission Fee', 12000, 'one_time', 1],
      ['Grade 10', 'Tuition Fee - Term 1', 26000, 'quarterly', 1],
      ['Grade 10', 'Board Exam & Lab Fee', 6500, 'annual', 1],
    ];
    for (const row of structures) {
      insertFeeStructure.run(...row);
    }
  }

  const admCount = db.prepare('SELECT COUNT(*) AS cnt FROM admissions').get() as {
    cnt: number;
  };
  if (admCount.cnt === 0) {
    seedSampleData(db);
  }
}

function seedSampleData(db: DatabaseSync): void {
  const insertAdm = db.prepare(`
    INSERT INTO admissions (
      application_no, student_name, dob, gender, grade, parent_name,
      parent_phone, whatsapp_number, parent_email, address, previous_school,
      status, notes, applied_at, enrolled_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sampleAdmissions: Array<[
    string, string, string, string, string, string,
    string, string, string, string, string, string,
    string, string, string | null, string
  ]> = [
    [
      'ADM-2026-0001', 'Aarav Sharma', '2016-04-12', 'Male', 'Grade 5', 'Rajesh Sharma',
      '9876543210', '919876543210', 'rajesh.sharma@example.com', '14 Park Avenue, Sector 4',
      'Oakridge Primary', 'enrolled', 'Transfer certificate verified',
      '2026-11-05T09:30:00.000Z', '2026-11-12T11:00:00.000Z', '2026-11-12T11:00:00.000Z'
    ],
    [
      'ADM-2026-0002', 'Ananya Verma', '2013-08-21', 'Female', 'Grade 8', 'Meera Verma',
      '9811223344', '919811223344', 'meera.verma@example.com', '22 Lakeview Road',
      'St. Xavier Middle School', 'enrolled', 'Scholarship 10% on tuition',
      '2026-11-10T10:15:00.000Z', '2026-11-18T14:20:00.000Z', '2026-11-18T14:20:00.000Z'
    ],
    [
      'ADM-2026-0003', 'Vihaan Patel', '2020-02-03', 'Male', 'Grade 1', 'Kiran Patel',
      '9822334455', '919822334455', 'kiran.patel@example.com', '8 Greenwoods Layout',
      'Little Steps Preschool', 'enrolled', 'All documents complete',
      '2026-11-15T12:00:00.000Z', '2026-11-22T09:45:00.000Z', '2026-11-22T09:45:00.000Z'
    ],
    [
      'ADM-2026-0004', 'Diya Nair', '2011-06-18', 'Female', 'Grade 10', 'Suresh Nair',
      '9845012345', '919845012345', 'suresh.nair@example.com', '71 MG Road',
      'National Public School', 'approved', 'Awaiting admission fee payment',
      '2026-12-01T08:45:00.000Z', null, '2026-12-03T16:10:00.000Z'
    ],
    [
      'ADM-2026-0005', 'Kabir Khan', '2022-01-27', 'Male', 'Nursery', 'Imran Khan',
      '9898765432', '919898765432', 'imran.khan@example.com', '33 Blossom Enclave',
      '', 'under_review', 'Birth certificate pending',
      '2026-12-05T11:30:00.000Z', null, '2026-12-06T10:00:00.000Z'
    ],
    [
      'ADM-2026-0006', 'Sara Dsouza', '2016-11-09', 'Female', 'Grade 5', 'Anita Dsouza',
      '9765432109', '919765432109', 'anita.dsouza@example.com', '5 Hilltop Colony',
      'Sacred Heart School', 'applied', 'Entrance interaction scheduled',
      '2026-12-08T09:10:00.000Z', null, '2026-12-08T09:10:00.000Z'
    ]
  ];

  for (const row of sampleAdmissions) {
    insertAdm.run(...row);
  }

  const insertInv = db.prepare(`
    INSERT INTO fee_invoices (
      invoice_no, admission_id, title, total_amount, discount_amount,
      paid_amount, due_date, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sampleInvoices: Array<[string, number, string, number, number, number, string, string, string]> = [
    ['INV-2026-0001', 1, 'Admission Fee', 8500, 0, 8500, '2026-11-20', 'paid', '2026-11-12T11:05:00.000Z'],
    ['INV-2026-0002', 1, 'Tuition Fee - Term 1', 18000, 0, 18000, '2026-11-30', 'paid', '2026-11-12T11:05:00.000Z'],
    ['INV-2026-0003', 2, 'Admission Fee', 10000, 0, 10000, '2026-11-25', 'paid', '2026-11-18T14:25:00.000Z'],
    ['INV-2026-0004', 2, 'Tuition Fee - Term 1', 22000, 2200, 10000, '2026-12-01', 'overdue', '2026-11-18T14:25:00.000Z'],
    ['INV-2026-0005', 3, 'Admission Fee', 7500, 0, 7500, '2026-11-30', 'paid', '2026-11-22T09:50:00.000Z'],
    ['INV-2026-0006', 3, 'Tuition Fee - Term 1', 15000, 0, 5000, '2026-12-15', 'partial', '2026-11-22T09:50:00.000Z'],
    ['INV-2026-0007', 4, 'Admission Fee', 12000, 0, 0, '2026-12-18', 'unpaid', '2026-12-03T16:15:00.000Z'],
  ];

  for (const inv of sampleInvoices) {
    insertInv.run(...inv);
  }

  const insertPay = db.prepare(`
    INSERT INTO fee_payments (
      receipt_no, invoice_id, admission_id, amount, payment_method, reference_no, notes, paid_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const samplePayments: Array<[string, number, number, number, string, string, string, string]> = [
    ['RCPT-2026-0001', 1, 1, 8500, 'upi', 'UPI-48291022', 'Paid at admission desk', '2026-11-12T11:10:00.000Z'],
    ['RCPT-2026-0002', 2, 1, 18000, 'bank_transfer', 'NEFT-993012', 'Full Term 1 fee', '2026-11-15T15:20:00.000Z'],
    ['RCPT-2026-0003', 3, 2, 10000, 'card', 'CARD-7721', 'Admission fee', '2026-11-18T14:30:00.000Z'],
    ['RCPT-2026-0004', 4, 2, 10000, 'upi', 'UPI-55102911', 'First installment', '2026-11-20T10:00:00.000Z'],
    ['RCPT-2026-0005', 5, 3, 7500, 'cash', 'CASH-001', 'Cash receipt issued', '2026-11-22T10:00:00.000Z'],
    ['RCPT-2026-0006', 6, 3, 5000, 'upi', 'UPI-61829300', 'Partial Term 1 payment', '2026-12-02T13:15:00.000Z'],
  ];

  for (const pay of samplePayments) {
    insertPay.run(...pay);
  }

  const insertWa = db.prepare(`
    INSERT INTO whatsapp_messages (
      admission_id, recipient_name, recipient_phone, category, template_name,
      message_body, provider, status, external_message_id, error_message, wa_me_link, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sampleWa: Array<[number | null, string, string, string, string, string, string, string, string, string, string, string]> = [
    [
      1, 'Rajesh Sharma', '919876543210', 'admission', 'admission_enrolled',
      'Dear Rajesh Sharma, Aarav Sharma (ADM-2026-0001) is officially enrolled in Grade 5 at Greenfield Public School.',
      'mock', 'read', 'wamid.mock.1001', '', 'https://wa.me/919876543210?text=Dear%20Rajesh%20Sharma',
      '2026-11-12T11:02:00.000Z'
    ],
    [
      2, 'Meera Verma', '919811223344', 'fee_reminder', 'fee_due_reminder',
      'Dear Meera Verma, a balance of ₹9,800 is pending for Ananya Verma (INV-2026-0004, due 2026-12-01). Please settle at the earliest.',
      'mock', 'delivered', 'wamid.mock.1002', '', 'https://wa.me/919811223344?text=Dear%20Meera%20Verma',
      '2026-12-04T09:00:00.000Z'
    ],
    [
      3, 'Kiran Patel', '919822334455', 'fee_receipt', 'payment_receipt',
      'Thank you Kiran Patel! Received ₹5,000 for Vihaan Patel (Receipt RCPT-2026-0006). Remaining balance on INV-2026-0006: ₹10,000.',
      'mock', 'read', 'wamid.mock.1003', '', 'https://wa.me/919822334455?text=Thank%20you%20Kiran%20Patel',
      '2026-12-02T13:16:00.000Z'
    ],
    [
      4, 'Suresh Nair', '919845012345', 'admission', 'admission_approved',
      'Congratulations Suresh Nair! Admission application ADM-2026-0004 for Diya Nair (Grade 10) has been approved.',
      'mock', 'sent', 'wamid.mock.1004', '', 'https://wa.me/919845012345?text=Congratulations%20Suresh%20Nair',
      '2026-12-03T16:12:00.000Z'
    ]
  ];

  for (const wa of sampleWa) {
    insertWa.run(...wa);
  }

  const insertEmail = db.prepare(`
    INSERT INTO email_messages (
      admission_id, recipient_name, recipient_email, category, subject,
      message_body, provider, status, external_message_id, error_message, mailto_link, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sampleEmails: Array<[number | null, string, string, string, string, string, string, string, string, string, string, string]> = [
    [
      1, 'Rajesh Sharma', 'rajesh.sharma@example.com', 'admission',
      'Enrollment Confirmed: Aarav Sharma (ADM-2026-0001)',
      'Dear Rajesh Sharma,\n\nWelcome to Greenfield Public School! Aarav Sharma (ADM-2026-0001) is officially enrolled in Grade 5.',
      'mock', 'delivered', 'msg.mock.2001@schooldesk.local', '',
      'mailto:rajesh.sharma@example.com?subject=Enrollment%20Confirmed',
      '2026-11-12T11:03:00.000Z'
    ],
    [
      2, 'Meera Verma', 'meera.verma@example.com', 'fee_reminder',
      'Fee Reminder: Ananya Verma (INV-2026-0004)',
      'Dear Meera Verma,\n\nA balance of ₹9,800 is pending for Ananya Verma (INV-2026-0004, due 2026-12-01). Please settle at the earliest.',
      'mock', 'delivered', 'msg.mock.2002@schooldesk.local', '',
      'mailto:meera.verma@example.com?subject=Fee%20Reminder',
      '2026-12-04T09:05:00.000Z'
    ]
  ];

  for (const em of sampleEmails) {
    insertEmail.run(...em);
  }
}

export function getSettings(db: DatabaseSync): SchoolSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }

  return {
    school_name: map.school_name ?? 'Greenfield Public School',
    academic_year: map.academic_year ?? '2026-2027',
    currency_symbol: map.currency_symbol ?? '₹',
    whatsapp_mode: map.whatsapp_mode === 'cloud_api' ? 'cloud_api' : 'mock',
    whatsapp_phone_number_id: map.whatsapp_phone_number_id ?? '',
    whatsapp_access_token: map.whatsapp_access_token ?? '',
    whatsapp_api_version: map.whatsapp_api_version ?? 'v21.0',
    whatsapp_default_country_code: map.whatsapp_default_country_code ?? '91',
    email_mode: map.email_mode === 'smtp' ? 'smtp' : 'mock',
    smtp_host: map.smtp_host ?? '',
    smtp_port: map.smtp_port ?? '587',
    smtp_secure: map.smtp_secure === 'true' ? 'true' : 'false',
    smtp_user: map.smtp_user ?? '',
    smtp_pass: map.smtp_pass ?? '',
    smtp_from: map.smtp_from ?? 'admissions@greenfieldschool.edu',
  };
}

export function updateSettings(
  db: DatabaseSync,
  patch: Partial<SchoolSettings>
): SchoolSettings {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  const allowedKeys: Array<keyof SchoolSettings> = [
    'school_name',
    'academic_year',
    'currency_symbol',
    'whatsapp_mode',
    'whatsapp_phone_number_id',
    'whatsapp_access_token',
    'whatsapp_api_version',
    'whatsapp_default_country_code',
    'email_mode',
    'smtp_host',
    'smtp_port',
    'smtp_secure',
    'smtp_user',
    'smtp_pass',
    'smtp_from',
  ];

  for (const key of allowedKeys) {
    const val = patch[key];
    if (val !== undefined) {
      // Avoid overwriting stored secrets with masked placeholder from UI
      if (
        (key === 'whatsapp_access_token' || key === 'smtp_pass') &&
        val.includes('••••')
      ) {
        continue;
      }
      upsert.run(key, String(val));
    }
  }
  return getSettings(db);
}

export function maskSettings(settings: SchoolSettings): SchoolSettings {
  const maskSecret = (secret: string): string =>
    secret.length > 8
      ? `${secret.slice(0, 4)}••••${secret.slice(-4)}`
      : secret.length > 0
        ? '••••'
        : '';

  return {
    ...settings,
    whatsapp_access_token: maskSecret(settings.whatsapp_access_token),
    smtp_pass: maskSecret(settings.smtp_pass),
  };
}
