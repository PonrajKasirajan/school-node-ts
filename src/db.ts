import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SchoolSettings, Tenant } from './types.ts';

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

function makeSvgLogoDataUri(bg: string, label: string, accent: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${bg}"/><circle cx="32" cy="24" r="10" fill="${accent}" opacity="0.25"/><text x="32" y="40" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" font-weight="700" fill="#ffffff">${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function makeSvgEmblemDataUri(primary: string, label: string, accent: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 4L56 13v17c0 15.5-10.2 26.8-24 30C18.2 56.8 8 45.5 8 30V13L32 4z" fill="${primary}" stroke="${accent}" stroke-width="2.5"/><path d="M32 10l18 7v12.5c0 11.8-7.6 20.5-18 23.2-10.4-2.7-18-11.4-18-23.2V17l18-7z" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="1.5"/><text x="32" y="38" text-anchor="middle" font-family="Georgia,serif" font-size="16" font-weight="700" fill="#ffffff">${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export const DEFAULT_GREENFIELD_LOGO = makeSvgLogoDataUri('#2563eb', 'GF', '#93c5fd');
export const DEFAULT_BUTTERFLY_LOGO = makeSvgLogoDataUri('#db2777', 'BK', '#fbcfe8');
export const DEFAULT_DEMO_LOGO = makeSvgLogoDataUri('#0284c7', 'DM', '#bae6fd');

export const DEFAULT_GREENFIELD_EMBLEM = makeSvgEmblemDataUri('#1e40af', 'GF', '#93c5fd');
export const DEFAULT_BUTTERFLY_EMBLEM = makeSvgEmblemDataUri('#9d174d', 'BK', '#fbcfe8');
export const DEFAULT_DEMO_EMBLEM = makeSvgEmblemDataUri('#0369a1', 'DM', '#bae6fd');

export function sanitizeSafeUrl(
  raw: string | undefined,
  options: { allowDataImage?: boolean } = {}
): string {
  const val = (raw ?? '').trim();
  if (!val) return '';

  if (val.startsWith('/') && !val.startsWith('//')) {
    return val;
  }

  if (/^https?:\/\//i.test(val)) {
    try {
      const parsed = new URL(val);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return val;
      }
    } catch {
      throw new Error('Invalid URL format');
    }
  }

  if (options.allowDataImage && /^data:image\//i.test(val)) {
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(val)) {
      return val;
    }
    if (/^data:image\/svg\+xml/i.test(val)) {
      let decoded = val;
      const b64Match = val.match(/^data:image\/svg\+xml[^,]*;base64,([a-z0-9+/=\s]+)$/i);
      if (b64Match) {
        try {
          decoded = Buffer.from(b64Match[1].replace(/\s+/g, ''), 'base64').toString('utf8');
        } catch {
          throw new Error('Invalid base64 SVG image');
        }
      } else {
        try {
          decoded = decodeURIComponent(val);
        } catch {
          // Keep raw if partially encoded
        }
      }
      if (/(<script|javascript:|vbscript:|on[a-z]+\s*=)/i.test(decoded)) {
        throw new Error('Unsafe SVG image content rejected');
      }
      return val;
    }
  }

  throw new Error('Invalid or unsafe URL scheme');
}

export function createDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  initSchema(db);
  seedDefaults(db);
  return db;
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === column);
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table);
  return Boolean(row);
}

function hasSingleColUnique(db: DatabaseSync, table: string, col: string): boolean {
  const idxList = db.prepare(`PRAGMA index_list(${table})`).all() as Array<{
    name: string;
    unique: number;
  }>;
  for (const idx of idxList) {
    if (!idx.unique) continue;
    const cols = db.prepare(`PRAGMA index_info(${idx.name})`).all() as Array<{ name: string }>;
    if (cols.length === 1 && cols[0].name === col) {
      return true;
    }
  }
  return false;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      tagline TEXT NOT NULL DEFAULT '',
      academic_year TEXT NOT NULL DEFAULT '2026-2027',
      currency_symbol TEXT NOT NULL DEFAULT '₹',
      logo_url TEXT NOT NULL DEFAULT '',
      emblem_url TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      primary_color TEXT NOT NULL DEFAULT '#2563eb',
      created_at TEXT NOT NULL
    );
  `);

  if (tableExists(db, 'tenants') && !hasColumn(db, 'tenants', 'emblem_url')) {
    db.exec("ALTER TABLE tenants ADD COLUMN emblem_url TEXT NOT NULL DEFAULT '';");
  }

  // Migrate legacy single-tenant DB or single-column UNIQUE constraints
  if (
    tableExists(db, 'admissions') &&
    (!hasColumn(db, 'admissions', 'tenant_id') ||
      hasSingleColUnique(db, 'admissions', 'application_no'))
  ) {
    migrateLegacySchema(db);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (tenant_id, key)
    );

    CREATE TABLE IF NOT EXISTS admissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
      application_no TEXT NOT NULL,
      student_name TEXT NOT NULL,
      dob TEXT NOT NULL DEFAULT '',
      gender TEXT NOT NULL DEFAULT '',
      grade TEXT NOT NULL,
      academic_batch TEXT NOT NULL DEFAULT '2026-2027',
      parent_name TEXT NOT NULL,
      parent_phone TEXT NOT NULL,
      whatsapp_number TEXT NOT NULL,
      parent_email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      previous_school TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'applied',
      notes TEXT NOT NULL DEFAULT '',
      tc_number TEXT NOT NULL DEFAULT '',
      left_date TEXT NOT NULL DEFAULT '',
      leaving_reason TEXT NOT NULL DEFAULT '',
      conduct_remark TEXT NOT NULL DEFAULT 'Good',
      applied_at TEXT NOT NULL,
      enrolled_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, application_no)
    );

    CREATE TABLE IF NOT EXISTS fee_structures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
      grade TEXT NOT NULL,
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      frequency TEXT NOT NULL DEFAULT 'annual',
      is_mandatory INTEGER NOT NULL DEFAULT 1
    );

    DROP INDEX IF EXISTS idx_fee_structures_grade_title;
    DELETE FROM fee_structures
    WHERE id NOT IN (
      SELECT MIN(id)
      FROM fee_structures
      GROUP BY tenant_id, lower(trim(grade)), lower(trim(title))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_structures_tenant_grade_title
      ON fee_structures(tenant_id, grade COLLATE NOCASE, title COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS fee_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
      invoice_no TEXT NOT NULL,
      admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      total_amount REAL NOT NULL,
      discount_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unpaid',
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, invoice_no)
    );

    CREATE TABLE IF NOT EXISTS fee_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
      receipt_no TEXT NOT NULL,
      invoice_id INTEGER NOT NULL REFERENCES fee_invoices(id) ON DELETE CASCADE,
      admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'cash',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      paid_at TEXT NOT NULL,
      UNIQUE(tenant_id, receipt_no)
    );

    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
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
      tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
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

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
      username TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      username TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL DEFAULT '',
      entity_id TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      emp_code TEXT NOT NULL,
      full_name TEXT NOT NULL,
      designation TEXT NOT NULL,
      department TEXT NOT NULL DEFAULT 'Teaching',
      role TEXT NOT NULL DEFAULT 'teacher',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      qualification TEXT NOT NULL DEFAULT '',
      subjects TEXT NOT NULL DEFAULT '',
      assigned_grade TEXT NOT NULL DEFAULT '',
      joining_date TEXT NOT NULL DEFAULT '',
      monthly_salary REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      left_date TEXT NOT NULL DEFAULT '',
      leaving_reason TEXT NOT NULL DEFAULT '',
      relieving_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, emp_code)
    );

    CREATE TABLE IF NOT EXISTS student_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      grade TEXT NOT NULL,
      academic_batch TEXT NOT NULL DEFAULT '2026-2027',
      status TEXT NOT NULL DEFAULT 'present',
      remarks TEXT NOT NULL DEFAULT '',
      marked_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, admission_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS staff_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      staff_id INTEGER NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'present',
      remarks TEXT NOT NULL DEFAULT '',
      marked_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, staff_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      grade TEXT NOT NULL,
      academic_batch TEXT NOT NULL DEFAULT '2026-2027',
      subject TEXT NOT NULL,
      exam_date TEXT NOT NULL,
      max_marks REAL NOT NULL DEFAULT 100,
      pass_marks REAL NOT NULL DEFAULT 35,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS exam_marks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
      marks_obtained REAL NOT NULL DEFAULT 0,
      remarks TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, exam_id, admission_id)
    );

    CREATE TABLE IF NOT EXISTS class_timetable (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      grade TEXT NOT NULL,
      day_of_week TEXT NOT NULL,
      period_no INTEGER NOT NULL,
      start_time TEXT NOT NULL DEFAULT '',
      end_time TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL,
      teacher_name TEXT NOT NULL DEFAULT '',
      room_no TEXT NOT NULL DEFAULT '',
      UNIQUE(tenant_id, grade, day_of_week, period_no)
    );

    CREATE TABLE IF NOT EXISTS homework (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      grade TEXT NOT NULL,
      subject TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      due_date TEXT NOT NULL,
      assigned_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS school_notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      target_grade TEXT NOT NULL DEFAULT '',
      event_date TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admissions_tenant_status ON admissions(tenant_id, status);
    CREATE INDEX IF NOT EXISTS idx_admissions_tenant_grade ON admissions(tenant_id, grade);
    CREATE INDEX IF NOT EXISTS idx_invoices_tenant_admission ON fee_invoices(tenant_id, admission_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_tenant_status ON fee_invoices(tenant_id, status);
    CREATE INDEX IF NOT EXISTS idx_payments_tenant_paid_at ON fee_payments(tenant_id, paid_at);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_tenant_sent_at ON whatsapp_messages(tenant_id, sent_at);
    CREATE INDEX IF NOT EXISTS idx_email_tenant_sent_at ON email_messages(tenant_id, sent_at);
    CREATE INDEX IF NOT EXISTS idx_users_tenant_role ON users(tenant_id, role);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_tenant_created ON audit_logs(tenant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_staff_tenant_status ON staff_profiles(tenant_id, status);
    CREATE INDEX IF NOT EXISTS idx_stu_att_tenant_date ON student_attendance(tenant_id, attendance_date, grade);
    CREATE INDEX IF NOT EXISTS idx_staff_att_tenant_date ON staff_attendance(tenant_id, attendance_date);
    CREATE INDEX IF NOT EXISTS idx_exams_tenant_grade ON exams(tenant_id, grade);
    CREATE INDEX IF NOT EXISTS idx_timetable_tenant_grade ON class_timetable(tenant_id, grade, day_of_week);
    CREATE INDEX IF NOT EXISTS idx_homework_tenant_grade ON homework(tenant_id, grade);
    CREATE INDEX IF NOT EXISTS idx_notices_tenant_created ON school_notices(tenant_id, created_at);
  `);

  if (tableExists(db, 'admissions') && !hasColumn(db, 'admissions', 'academic_batch')) {
    db.exec(`ALTER TABLE admissions ADD COLUMN academic_batch TEXT NOT NULL DEFAULT '2026-2027';`);
    db.exec(`
      UPDATE admissions
      SET academic_batch = COALESCE(
        (SELECT academic_year FROM tenants WHERE tenants.id = admissions.tenant_id),
        '2026-2027'
      );
    `);
  }
  if (tableExists(db, 'admissions')) {
    for (const [col, def] of [
      ['tc_number', "TEXT NOT NULL DEFAULT ''"],
      ['left_date', "TEXT NOT NULL DEFAULT ''"],
      ['leaving_reason', "TEXT NOT NULL DEFAULT ''"],
      ['conduct_remark', "TEXT NOT NULL DEFAULT 'Good'"],
    ]) {
      if (!hasColumn(db, 'admissions', col)) {
        db.exec(`ALTER TABLE admissions ADD COLUMN ${col} ${def};`);
      }
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_admissions_tenant_batch ON admissions(tenant_id, academic_batch);');
}

function migrateLegacySchema(db: DatabaseSync): void {
  const now = new Date().toISOString();
  const legacySettingsRows = tableExists(db, 'settings')
    ? (db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>)
    : [];
  const legacyMap: Record<string, string> = {};
  for (const r of legacySettingsRows) legacyMap[r.key] = r.value;

  const existingTenant = db.prepare('SELECT id FROM tenants ORDER BY id ASC LIMIT 1').get() as
    | { id: number }
    | undefined;
  let tenantId = existingTenant?.id;
  if (!tenantId) {
    const info = db
      .prepare(
        `INSERT INTO tenants (
          slug, name, tagline, academic_year, currency_symbol, logo_url, emblem_url,
          address, phone, email, website, primary_color, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'schooldesk-node-ts',
        legacyMap.school_name ?? 'Greenfield Public School',
        'Excellence in Education',
        legacyMap.academic_year ?? '2026-2027',
        legacyMap.currency_symbol ?? '₹',
        DEFAULT_GREENFIELD_LOGO,
        DEFAULT_GREENFIELD_EMBLEM,
        '14 Knowledge Park Avenue, Sector 4, Bengaluru 560001',
        '+91 80 4123 7890',
        legacyMap.smtp_from ?? 'admissions@greenfieldschool.edu',
        'https://schooldesk-node-ts.onrender.com',
        '#2563eb',
        now
      );
    tenantId = Number(info.lastInsertRowid);
  }

  for (const tbl of [
    'admissions',
    'fee_structures',
    'fee_invoices',
    'fee_payments',
    'whatsapp_messages',
    'email_messages',
  ]) {
    if (tableExists(db, tbl) && !hasColumn(db, tbl, 'tenant_id')) {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN tenant_id INTEGER NOT NULL DEFAULT ${tenantId};`);
    }
  }

  if (tableExists(db, 'settings') && !hasColumn(db, 'settings', 'tenant_id')) {
    db.exec(`
      CREATE TABLE settings_new (
        tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (tenant_id, key)
      );
    `);
    const ins = db.prepare('INSERT OR IGNORE INTO settings_new (tenant_id, key, value) VALUES (?, ?, ?)');
    for (const r of legacySettingsRows) {
      ins.run(tenantId, r.key, r.value);
    }
    db.exec('DROP TABLE settings; ALTER TABLE settings_new RENAME TO settings;');
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    if (tableExists(db, 'admissions') && hasSingleColUnique(db, 'admissions', 'application_no')) {
      db.exec(`
        CREATE TABLE admissions_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          application_no TEXT NOT NULL,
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
          updated_at TEXT NOT NULL,
          UNIQUE(tenant_id, application_no)
        );
        INSERT INTO admissions_new (
          id, tenant_id, application_no, student_name, dob, gender, grade, parent_name,
          parent_phone, whatsapp_number, parent_email, address, previous_school,
          status, notes, applied_at, enrolled_at, updated_at
        )
        SELECT
          id, COALESCE(tenant_id, ${tenantId}), application_no, student_name, dob, gender, grade, parent_name,
          parent_phone, whatsapp_number, parent_email, address, previous_school,
          status, notes, applied_at, enrolled_at, updated_at
        FROM admissions;
        DROP TABLE admissions;
        ALTER TABLE admissions_new RENAME TO admissions;
      `);
    }

    if (tableExists(db, 'fee_invoices') && hasSingleColUnique(db, 'fee_invoices', 'invoice_no')) {
      db.exec(`
        CREATE TABLE fee_invoices_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          invoice_no TEXT NOT NULL,
          admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          total_amount REAL NOT NULL,
          discount_amount REAL NOT NULL DEFAULT 0,
          paid_amount REAL NOT NULL DEFAULT 0,
          due_date TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'unpaid',
          created_at TEXT NOT NULL,
          UNIQUE(tenant_id, invoice_no)
        );
        INSERT INTO fee_invoices_new (
          id, tenant_id, invoice_no, admission_id, title, total_amount,
          discount_amount, paid_amount, due_date, status, created_at
        )
        SELECT
          id, COALESCE(tenant_id, ${tenantId}), invoice_no, admission_id, title, total_amount,
          discount_amount, paid_amount, due_date, status, created_at
        FROM fee_invoices;
        DROP TABLE fee_invoices;
        ALTER TABLE fee_invoices_new RENAME TO fee_invoices;
      `);
    }

    if (tableExists(db, 'fee_payments') && hasSingleColUnique(db, 'fee_payments', 'receipt_no')) {
      db.exec(`
        CREATE TABLE fee_payments_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          receipt_no TEXT NOT NULL,
          invoice_id INTEGER NOT NULL REFERENCES fee_invoices(id) ON DELETE CASCADE,
          admission_id INTEGER NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
          amount REAL NOT NULL,
          payment_method TEXT NOT NULL DEFAULT 'cash',
          reference_no TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          paid_at TEXT NOT NULL,
          UNIQUE(tenant_id, receipt_no)
        );
        INSERT INTO fee_payments_new (
          id, tenant_id, receipt_no, invoice_id, admission_id, amount,
          payment_method, reference_no, notes, paid_at
        )
        SELECT
          id, COALESCE(tenant_id, ${tenantId}), receipt_no, invoice_id, admission_id, amount,
          payment_method, reference_no, notes, paid_at
        FROM fee_payments;
        DROP TABLE fee_payments;
        ALTER TABLE fee_payments_new RENAME TO fee_payments;
      `);
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function seedTenantDefaultSettings(db: DatabaseSync, tenant: Tenant): void {
  const defaults: Record<string, string> = {
    school_name: tenant.name,
    academic_year: tenant.academic_year,
    currency_symbol: tenant.currency_symbol,
    logo_url: tenant.logo_url,
    emblem_url: tenant.emblem_url ?? '',
    school_address: tenant.address,
    school_phone: tenant.phone,
    school_email: tenant.email,
    school_website: tenant.website,
    primary_color: tenant.primary_color,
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
    smtp_from: tenant.email || process.env.SMTP_FROM || 'admissions@schooldesk.local',
  };

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (tenant_id, key, value) VALUES (?, ?, ?)'
  );
  for (const [key, value] of Object.entries(defaults)) {
    insertSetting.run(tenant.id, key, value);
  }
}

function seedDefaults(db: DatabaseSync): void {
  const tenantCount = db.prepare('SELECT COUNT(*) AS cnt FROM tenants').get() as { cnt: number };
  const now = new Date().toISOString();

  if (tenantCount.cnt === 0) {
    db.prepare(
      `INSERT INTO tenants (
        slug, name, tagline, academic_year, currency_symbol, logo_url, emblem_url,
        address, phone, email, website, primary_color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'schooldesk-node-ts',
      'Greenfield Public School',
      'Excellence in Education',
      '2026-2027',
      '₹',
      DEFAULT_GREENFIELD_LOGO,
      DEFAULT_GREENFIELD_EMBLEM,
      '14 Knowledge Park Avenue, Sector 4, Bengaluru 560001',
      '+91 80 4123 7890',
      'admissions@greenfieldschool.edu',
      'https://schooldesk-node-ts.onrender.com',
      '#2563eb',
      now
    );
  }

  // Ensure Butterfly Kids tenant exists as a ready-to-use multi-tenant school
  const bkExists = db.prepare('SELECT id FROM tenants WHERE slug = ?').get('butterfly-kids') as
    | { id: number }
    | undefined;
  if (!bkExists) {
    db.prepare(
      `INSERT INTO tenants (
        slug, name, tagline, academic_year, currency_symbol, logo_url, emblem_url,
        address, phone, email, website, primary_color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'butterfly-kids',
      'Butterfly Kids Pre-School',
      'Nurturing Joyful Early Learners',
      '2026-2027',
      '₹',
      DEFAULT_BUTTERFLY_LOGO,
      DEFAULT_BUTTERFLY_EMBLEM,
      '42 Blossom Garden Road, Anna Nagar, Chennai 600040',
      '+91 98400 11223',
      'hello@butterflykids.edu.in',
      'https://butterfly-kids.onrender.com',
      '#db2777',
      now
    );
  }

  // Ensure isolated Demo Sandbox tenant exists for safe public exploration
  const demoExists = db.prepare('SELECT id FROM tenants WHERE slug = ?').get('demo') as
    | { id: number }
    | undefined;
  if (!demoExists) {
    db.prepare(
      `INSERT INTO tenants (
        slug, name, tagline, academic_year, currency_symbol, logo_url, emblem_url,
        address, phone, email, website, primary_color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'demo',
      'Demo International School',
      'Live Interactive ERP Sandbox',
      '2026-2027',
      '₹',
      DEFAULT_DEMO_LOGO,
      DEFAULT_DEMO_EMBLEM,
      '100 Campus Innovation Drive, Demo City 500001',
      '+91 90000 12345',
      'demo@schooldesk.local',
      'https://schooldesk-node-ts.onrender.com/?tenant=demo',
      '#0284c7',
      now
    );
  }

  // Backfill default school emblems on upgraded existing DBs when not yet configured
  const defaultEmblems: Record<string, string> = {
    'schooldesk-node-ts': DEFAULT_GREENFIELD_EMBLEM,
    'butterfly-kids': DEFAULT_BUTTERFLY_EMBLEM,
    demo: DEFAULT_DEMO_EMBLEM,
  };
  for (const [slug, emblemUri] of Object.entries(defaultEmblems)) {
    const existingT = db
      .prepare('SELECT id, emblem_url FROM tenants WHERE slug = ?')
      .get(slug) as { id: number; emblem_url: string } | undefined;
    if (existingT && !existingT.emblem_url) {
      const settingRow = db
        .prepare("SELECT value FROM settings WHERE tenant_id = ? AND key = 'emblem_url'")
        .get(existingT.id) as { value: string } | undefined;
      if (!settingRow) {
        db.prepare('UPDATE tenants SET emblem_url = ? WHERE id = ?').run(emblemUri, existingT.id);
      }
    }
  }

  const allTenants = db.prepare('SELECT * FROM tenants ORDER BY id ASC').all() as unknown as Tenant[];
  for (const t of allTenants) {
    seedTenantDefaultSettings(db, t);
  }

  const greenfield = allTenants.find((t) => t.slug === 'schooldesk-node-ts') ?? allTenants[0];
  const butterfly = allTenants.find((t) => t.slug === 'butterfly-kids');
  const demoTenant = allTenants.find((t) => t.slug === 'demo');

  const gfFs = db
    .prepare('SELECT COUNT(*) AS cnt FROM fee_structures WHERE tenant_id = ?')
    .get(greenfield.id) as { cnt: number };
  if (gfFs.cnt === 0) {
    seedGreenfieldData(db, greenfield);
  }

  if (butterfly) {
    const bkFs = db
      .prepare('SELECT COUNT(*) AS cnt FROM fee_structures WHERE tenant_id = ?')
      .get(butterfly.id) as { cnt: number };
    if (bkFs.cnt === 0) {
      seedButterflyKidsData(db, butterfly);
    }
  }

  if (demoTenant) {
    const demoFs = db
      .prepare('SELECT COUNT(*) AS cnt FROM fee_structures WHERE tenant_id = ?')
      .get(demoTenant.id) as { cnt: number };
    if (demoFs.cnt === 0) {
      seedGreenfieldData(db, demoTenant);
    }
  }

  seedDefaultUsers(db, greenfield, butterfly ?? null, demoTenant ?? null);
  seedDefaultErpModules(db, greenfield, butterfly ?? null, demoTenant ?? null);
}

function seedDefaultErpModules(
  db: DatabaseSync,
  greenfield: Tenant,
  butterfly: Tenant | null,
  demoTenant: Tenant | null
): void {
  const existingStaff = db
    .prepare('SELECT COUNT(*) AS cnt FROM staff_profiles WHERE tenant_id = ?')
    .get(greenfield.id) as { cnt: number };

  const now = new Date().toISOString();
  if (existingStaff.cnt === 0) {
    const insStaff = db.prepare(`
      INSERT OR IGNORE INTO staff_profiles (
        tenant_id, emp_code, full_name, designation, department, role, phone, email,
        qualification, subjects, assigned_grade, joining_date, monthly_salary, status,
        left_date, leaving_reason, relieving_no, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insStaff.run(
      greenfield.id, 'EMP-2026-0001', 'Mrs. Kavitha Rao', 'Principal', 'Administration', 'principal',
      '9845000101', 'principal@greenfieldschool.edu', 'M.Sc., M.Ed.', 'Leadership & Academics', '',
      '2021-06-01', 85000, 'active', '', '', '', 'Head of Institution', now, now
    );
    insStaff.run(
      greenfield.id, 'EMP-2026-0002', 'Ms. Priya Menon', 'Senior Mathematics Teacher', 'Teaching', 'teacher',
      '9845000102', 'teacher@greenfieldschool.edu', 'M.Sc. Math, B.Ed.', 'Mathematics, Science', 'Grade 5',
      '2022-06-15', 42000, 'active', '', '', '', 'Class teacher for Grade 5', now, now
    );
    insStaff.run(
      greenfield.id, 'EMP-2026-0003', 'Mr. Arun Kumar', 'Accounts & Office Executive', 'Accounts & Office', 'staff',
      '9845000103', 'staff@greenfieldschool.edu', 'B.Com.', '', '',
      '2023-04-01', 32000, 'active', '', '', '', 'Fees, receipts & parent desk', now, now
    );
    insStaff.run(
      greenfield.id, 'EMP-2025-0004', 'Mr. Rajesh Kulkarni', 'Physics Lecturer', 'Teaching', 'teacher',
      '9845000104', 'rajesh.k@example.com', 'M.Sc. Physics, B.Ed.', 'Physics', 'Grade 10',
      '2020-07-01', 48000, 'left', '2026-03-31', 'Relocated to hometown', 'REL-2026-0001',
      'Relieved cleanly with experience certificate', now, now
    );
  }

  const existingExams = db
    .prepare('SELECT COUNT(*) AS cnt FROM exams WHERE tenant_id = ?')
    .get(greenfield.id) as { cnt: number };
  if (existingExams.cnt === 0) {
    const exInfo = db
      .prepare(
        `INSERT INTO exams (tenant_id, name, grade, academic_batch, subject, exam_date, max_marks, pass_marks, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(greenfield.id, 'Mid-Term Assessment', 'Grade 1', '2026-2027', 'Mathematics', '2026-10-15', 100, 35, now);
    const examId = Number(exInfo.lastInsertRowid);
    const enrolledG1 = db
      .prepare("SELECT id FROM admissions WHERE tenant_id = ? AND grade = 'Grade 1' AND status = 'enrolled' LIMIT 5")
      .all(greenfield.id) as Array<{ id: number }>;
    for (let i = 0; i < enrolledG1.length; i++) {
      db.prepare(
        'INSERT OR IGNORE INTO exam_marks (tenant_id, exam_id, admission_id, marks_obtained, remarks, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(greenfield.id, examId, enrolledG1[i].id, 84 - i * 6, 'Very good analytical skills', now);
    }
  }

  if (butterfly) {
    const bkStaffCnt = db
      .prepare('SELECT COUNT(*) AS cnt FROM staff_profiles WHERE tenant_id = ?')
      .get(butterfly.id) as { cnt: number };
    if (bkStaffCnt.cnt === 0) {
      const insBk = db.prepare(`
        INSERT OR IGNORE INTO staff_profiles (
          tenant_id, emp_code, full_name, designation, department, role, phone, email,
          qualification, subjects, assigned_grade, joining_date, monthly_salary, status,
          left_date, leaving_reason, relieving_no, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insBk.run(
        butterfly.id, 'EMP-2026-0001', 'Mrs. Sneha Iyer', 'Pre-School Principal', 'Administration', 'principal',
        '9840011224', 'principal@butterflykids.edu.in', 'Montessori Dip., M.A.', 'Early Childhood Care', '',
        '2022-05-01', 62000, 'active', '', '', '', 'Campus Head', now, now
      );
      insBk.run(
        butterfly.id, 'EMP-2026-0002', 'Ms. Divya S', 'Montessori Lead Teacher', 'Teaching', 'teacher',
        '9840011225', 'teacher@butterflykids.edu.in', 'NTT, B.Ed.', 'Phonics, Art & Play', 'Nursery',
        '2024-06-01', 30000, 'active', '', '', '', 'Nursery coordinator', now, now
      );
    }
  }

  // Seed sample Timetable, Homework & Notices for both schools
  const gfTtCnt = db.prepare('SELECT COUNT(*) AS cnt FROM class_timetable WHERE tenant_id = ?').get(greenfield.id) as { cnt: number };
  if (gfTtCnt.cnt === 0) {
    const insTt = db.prepare(
      'INSERT OR IGNORE INTO class_timetable (tenant_id, grade, day_of_week, period_no, start_time, end_time, subject, teacher_name, room_no) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insTt.run(greenfield.id, 'Grade 5', 'Monday', 1, '09:00', '09:45', 'Mathematics', 'Ms. Priya Menon', 'Room 201');
    insTt.run(greenfield.id, 'Grade 5', 'Monday', 2, '09:50', '10:35', 'Science', 'Mr. Arvind Rao', 'Lab 1');
    insTt.run(greenfield.id, 'Grade 5', 'Tuesday', 1, '09:00', '09:45', 'English Literature', 'Mrs. Anita Roy', 'Room 201');
    insTt.run(greenfield.id, 'Grade 1', 'Monday', 1, '09:00', '09:45', 'English & Phonics', 'Ms. Neha Singh', 'Room 102');
    insTt.run(greenfield.id, 'Grade 1', 'Monday', 2, '09:50', '10:35', 'Numbers & Logic', 'Ms. Priya Menon', 'Room 102');
  }

  const gfHwCnt = db.prepare('SELECT COUNT(*) AS cnt FROM homework WHERE tenant_id = ?').get(greenfield.id) as { cnt: number };
  if (gfHwCnt.cnt === 0) {
    db.prepare(
      'INSERT INTO homework (tenant_id, grade, subject, title, description, due_date, assigned_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      greenfield.id, 'Grade 5', 'Mathematics', 'Fractions & Decimals Practice',
      'Complete Exercise 4.2 questions 1 to 10 in your homework notebook.', '2026-12-18', 'Ms. Priya Menon', now
    );
  }

  const gfNoticeCnt = db.prepare('SELECT COUNT(*) AS cnt FROM school_notices WHERE tenant_id = ?').get(greenfield.id) as { cnt: number };
  if (gfNoticeCnt.cnt === 0) {
    const insNot = db.prepare(
      'INSERT INTO school_notices (tenant_id, title, category, target_grade, event_date, body, is_pinned, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insNot.run(
      greenfield.id, 'Parent-Teacher Meeting (Term 1 Review)', 'ptm', '', '2026-12-19',
      'All parents are requested to attend the Term 1 progress review between 9:30 AM and 1:00 PM.', 1, 'Mrs. Kavitha Rao', now
    );
    insNot.run(
      greenfield.id, 'Winter Vacation Schedule', 'holiday', '', '2026-12-24',
      'School will remain closed for Winter Break from Dec 24 to Jan 2.', 1, 'Greenfield Admin', now
    );
  }

  if (butterfly) {
    const bkNoticeCnt = db.prepare('SELECT COUNT(*) AS cnt FROM school_notices WHERE tenant_id = ?').get(butterfly.id) as { cnt: number };
    if (bkNoticeCnt.cnt === 0) {
      db.prepare(
        'INSERT INTO school_notices (tenant_id, title, category, target_grade, event_date, body, is_pinned, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        butterfly.id, 'Annual Joyful Blossom Day', 'event', 'Nursery', '2026-12-21',
        'Parents are cordially invited to our Annual Pre-School Cultural Morning at 10:00 AM.', 1, 'Mrs. Sneha Iyer', now
      );
    }
  }

  if (demoTenant) {
    const demoStaffCnt = db
      .prepare('SELECT COUNT(*) AS cnt FROM staff_profiles WHERE tenant_id = ?')
      .get(demoTenant.id) as { cnt: number };
    if (demoStaffCnt.cnt === 0) {
      const insDemo = db.prepare(`
        INSERT OR IGNORE INTO staff_profiles (
          tenant_id, emp_code, full_name, designation, department, role, phone, email,
          qualification, subjects, assigned_grade, joining_date, monthly_salary, status,
          left_date, leaving_reason, relieving_no, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insDemo.run(
        demoTenant.id, 'EMP-2026-0001', 'Demo School Admin', 'Campus Administrator', 'Administration', 'admin',
        '9000012345', 'demo@schooldesk.local', 'MBA, B.Ed.', 'Operations & Admissions', '',
        '2023-06-01', 55000, 'active', '', '', '', 'Interactive sandbox admin', now, now
      );
      insDemo.run(
        demoTenant.id, 'EMP-2026-0002', 'Demo Class Teacher', 'Grade 5 Coordinator', 'Teaching', 'teacher',
        '9000012346', 'demo.teacher@schooldesk.local', 'M.Sc., B.Ed.', 'Mathematics, Science', 'Grade 5',
        '2024-06-01', 38000, 'active', '', '', '', 'Demo teacher', now, now
      );
    }
    const demoNoticeCnt = db.prepare('SELECT COUNT(*) AS cnt FROM school_notices WHERE tenant_id = ?').get(demoTenant.id) as { cnt: number };
    if (demoNoticeCnt.cnt === 0) {
      db.prepare(
        'INSERT INTO school_notices (tenant_id, title, category, target_grade, event_date, body, is_pinned, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        demoTenant.id, 'Welcome to SchoolDesk Demo Sandbox', 'general', '', '2026-12-15',
        'Feel free to add students, mark attendance, enter exam marks, collect fee receipts, and test WhatsApp/Email notifications.',
        1, 'Demo Admin', now
      );
    }
    const demoTtCnt = db.prepare('SELECT COUNT(*) AS cnt FROM class_timetable WHERE tenant_id = ?').get(demoTenant.id) as { cnt: number };
    if (demoTtCnt.cnt === 0) {
      db.prepare(
        'INSERT OR IGNORE INTO class_timetable (tenant_id, grade, day_of_week, period_no, start_time, end_time, subject, teacher_name, room_no) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(demoTenant.id, 'Grade 5', 'Monday', 1, '09:00', '09:45', 'Mathematics', 'Demo Class Teacher', 'Room 101');
    }
  }
}

function seedDefaultUsers(
  db: DatabaseSync,
  greenfield: Tenant,
  butterfly: Tenant | null,
  demoTenant: Tenant | null
): void {
  const now = new Date().toISOString();
  const insertUser = db.prepare(`
    INSERT OR IGNORE INTO users (
      tenant_id, username, full_name, email, role, password_hash, is_active, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
  `);

  // Always ensure isolated Demo Sandbox accounts exist (safe on existing DBs too)
  if (demoTenant) {
    insertUser.run(
      demoTenant.id,
      'demo',
      'Demo Admin User',
      'demo@schooldesk.local',
      'admin',
      hashPassword('Demo@123'),
      now
    );
    insertUser.run(
      demoTenant.id,
      'demo.teacher',
      'Demo Teacher User',
      'demo.teacher@schooldesk.local',
      'teacher',
      hashPassword('Teacher@123'),
      now
    );
  }

  const hasCoreUsers = db.prepare("SELECT 1 FROM users WHERE username = 'superadmin'").get();
  if (hasCoreUsers) return;

  // Global Super Admin (only role allowed to create/manage school tenants)
  const initialSuperPw = process.env.SUPER_ADMIN_PASSWORD?.trim() || 'SuperAdmin@123';
  insertUser.run(
    null,
    'superadmin',
    'Platform Super Admin',
    'superadmin@schooldesk.local',
    'super_admin',
    hashPassword(initialSuperPw),
    now
  );

  // Greenfield Public School role accounts
  const gfUsers: Array<[string, string, string, string, string]> = [
    ['admin', 'Greenfield Admin', 'admin@greenfieldschool.edu', 'admin', 'Admin@123'],
    ['chairman', 'Dr. R. Subramanian', 'chairman@greenfieldschool.edu', 'chairman', 'Chairman@123'],
    ['principal', 'Mrs. Kavitha Rao', 'principal@greenfieldschool.edu', 'principal', 'Principal@123'],
    ['teacher', 'Ms. Priya Menon', 'teacher@greenfieldschool.edu', 'teacher', 'Teacher@123'],
    ['staff', 'Mr. Arun Kumar', 'staff@greenfieldschool.edu', 'staff', 'Staff@123'],
  ];
  for (const [uname, fname, email, role, pwd] of gfUsers) {
    insertUser.run(greenfield.id, uname, fname, email, role, hashPassword(pwd), now);
  }

  // Butterfly Kids Pre-School role accounts
  if (butterfly) {
    const bkUsers: Array<[string, string, string, string, string]> = [
      ['bk.admin', 'Butterfly Kids Admin', 'admin@butterflykids.edu.in', 'admin', 'Admin@123'],
      ['bk.chairman', 'Mr. Vikram Nair', 'chairman@butterflykids.edu.in', 'chairman', 'Chairman@123'],
      ['bk.principal', 'Mrs. Sneha Iyer', 'principal@butterflykids.edu.in', 'principal', 'Principal@123'],
      ['bk.teacher', 'Ms. Divya S', 'teacher@butterflykids.edu.in', 'teacher', 'Teacher@123'],
      ['bk.staff', 'Mr. Karthik R', 'staff@butterflykids.edu.in', 'staff', 'Staff@123'],
    ];
    for (const [uname, fname, email, role, pwd] of bkUsers) {
      insertUser.run(butterfly.id, uname, fname, email, role, hashPassword(pwd), now);
    }
  }
}

function seedGreenfieldData(db: DatabaseSync, tenant: Tenant): void {
  const tid = tenant.id;
  const insertFeeStructure = db.prepare(
    'INSERT INTO fee_structures (tenant_id, grade, title, amount, frequency, is_mandatory) VALUES (?, ?, ?, ?, ?, ?)'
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
    insertFeeStructure.run(tid, ...row);
  }

  const admCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM admissions WHERE tenant_id = ?')
    .get(tid) as { cnt: number };
  if (admCount.cnt > 0) return;

  const insertAdm = db.prepare(`
    INSERT INTO admissions (
      tenant_id, application_no, student_name, dob, gender, grade, parent_name,
      parent_phone, whatsapp_number, parent_email, address, previous_school,
      status, notes, applied_at, enrolled_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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

  const admIds: number[] = [];
  for (const row of sampleAdmissions) {
    const res = insertAdm.run(tid, ...row);
    admIds.push(Number(res.lastInsertRowid));
  }

  const insertInv = db.prepare(`
    INSERT INTO fee_invoices (
      tenant_id, invoice_no, admission_id, title, total_amount, discount_amount,
      paid_amount, due_date, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sampleInvoices: Array<[string, number, string, number, number, number, string, string, string]> = [
    ['INV-2026-0001', admIds[0], 'Admission Fee', 8500, 0, 8500, '2026-11-20', 'paid', '2026-11-12T11:05:00.000Z'],
    ['INV-2026-0002', admIds[0], 'Tuition Fee - Term 1', 18000, 0, 18000, '2026-11-30', 'paid', '2026-11-12T11:05:00.000Z'],
    ['INV-2026-0003', admIds[1], 'Admission Fee', 10000, 0, 10000, '2026-11-25', 'paid', '2026-11-18T14:25:00.000Z'],
    ['INV-2026-0004', admIds[1], 'Tuition Fee - Term 1', 22000, 2200, 10000, '2026-12-01', 'overdue', '2026-11-18T14:25:00.000Z'],
    ['INV-2026-0005', admIds[2], 'Admission Fee', 7500, 0, 7500, '2026-11-30', 'paid', '2026-11-22T09:50:00.000Z'],
    ['INV-2026-0006', admIds[2], 'Tuition Fee - Term 1', 15000, 0, 5000, '2026-12-15', 'partial', '2026-11-22T09:50:00.000Z'],
    ['INV-2026-0007', admIds[3], 'Admission Fee', 12000, 0, 0, '2026-12-18', 'unpaid', '2026-12-03T16:15:00.000Z'],
  ];

  const invIds: number[] = [];
  for (const inv of sampleInvoices) {
    const res = insertInv.run(tid, ...inv);
    invIds.push(Number(res.lastInsertRowid));
  }

  const insertPay = db.prepare(`
    INSERT INTO fee_payments (
      tenant_id, receipt_no, invoice_id, admission_id, amount, payment_method, reference_no, notes, paid_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const samplePayments: Array<[string, number, number, number, string, string, string, string]> = [
    ['RCPT-2026-0001', invIds[0], admIds[0], 8500, 'upi', 'UPI-48291022', 'Paid at admission desk', '2026-11-12T11:10:00.000Z'],
    ['RCPT-2026-0002', invIds[1], admIds[0], 18000, 'bank_transfer', 'NEFT-993012', 'Full Term 1 fee', '2026-11-15T15:20:00.000Z'],
    ['RCPT-2026-0003', invIds[2], admIds[1], 10000, 'card', 'CARD-7721', 'Admission fee', '2026-11-18T14:30:00.000Z'],
    ['RCPT-2026-0004', invIds[3], admIds[1], 10000, 'upi', 'UPI-55102911', 'First installment', '2026-11-20T10:00:00.000Z'],
    ['RCPT-2026-0005', invIds[4], admIds[2], 7500, 'cash', 'CASH-001', 'Cash receipt issued', '2026-11-22T10:00:00.000Z'],
    ['RCPT-2026-0006', invIds[5], admIds[2], 5000, 'upi', 'UPI-61829300', 'Partial Term 1 payment', '2026-12-02T13:15:00.000Z'],
  ];

  for (const pay of samplePayments) {
    insertPay.run(tid, ...pay);
  }

  const insertWa = db.prepare(`
    INSERT INTO whatsapp_messages (
      tenant_id, admission_id, recipient_name, recipient_phone, category, template_name,
      message_body, provider, status, external_message_id, error_message, wa_me_link, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const footer = `${tenant.name} | ${tenant.address} | Tel: ${tenant.phone}`;
  const sampleWa: Array<[number | null, string, string, string, string, string, string, string, string, string, string, string]> = [
    [
      admIds[0], 'Rajesh Sharma', '919876543210', 'admission', 'admission_enrolled',
      `Dear Rajesh Sharma, Aarav Sharma (ADM-2026-0001) is officially enrolled in Grade 5.\n— ${footer}`,
      'mock', 'read', 'wamid.mock.1001', '', 'https://wa.me/919876543210?text=Dear%20Rajesh%20Sharma',
      '2026-11-12T11:02:00.000Z'
    ],
    [
      admIds[1], 'Meera Verma', '919811223344', 'fee_reminder', 'fee_due_reminder',
      `Dear Meera Verma, a balance of ₹9,800 is pending for Ananya Verma (INV-2026-0004, due 2026-12-01).\n— ${footer}`,
      'mock', 'delivered', 'wamid.mock.1002', '', 'https://wa.me/919811223344?text=Dear%20Meera%20Verma',
      '2026-12-04T09:00:00.000Z'
    ],
    [
      admIds[2], 'Kiran Patel', '919822334455', 'fee_receipt', 'payment_receipt',
      `Thank you Kiran Patel! Received ₹5,000 for Vihaan Patel (Receipt RCPT-2026-0006).\n— ${footer}`,
      'mock', 'read', 'wamid.mock.1003', '', 'https://wa.me/919822334455?text=Thank%20you%20Kiran%20Patel',
      '2026-12-02T13:16:00.000Z'
    ],
    [
      admIds[3], 'Suresh Nair', '919845012345', 'admission', 'admission_approved',
      `Congratulations Suresh Nair! Admission ADM-2026-0004 for Diya Nair (Grade 10) is approved.\n— ${footer}`,
      'mock', 'sent', 'wamid.mock.1004', '', 'https://wa.me/919845012345?text=Congratulations%20Suresh%20Nair',
      '2026-12-03T16:12:00.000Z'
    ]
  ];
  for (const wa of sampleWa) {
    insertWa.run(tid, ...wa);
  }

  const insertEmail = db.prepare(`
    INSERT INTO email_messages (
      tenant_id, admission_id, recipient_name, recipient_email, category, subject,
      message_body, provider, status, external_message_id, error_message, mailto_link, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sampleEmails: Array<[number | null, string, string, string, string, string, string, string, string, string, string, string]> = [
    [
      admIds[0], 'Rajesh Sharma', 'rajesh.sharma@example.com', 'admission',
      'Enrollment Confirmed: Aarav Sharma (ADM-2026-0001)',
      `Dear Rajesh Sharma,\n\nWelcome to ${tenant.name}! Aarav Sharma (ADM-2026-0001) is enrolled in Grade 5.\n\n${footer}`,
      'mock', 'delivered', 'msg.mock.2001@schooldesk.local', '',
      'mailto:rajesh.sharma@example.com?subject=Enrollment%20Confirmed',
      '2026-11-12T11:03:00.000Z'
    ],
    [
      admIds[1], 'Meera Verma', 'meera.verma@example.com', 'fee_reminder',
      'Fee Reminder: Ananya Verma (INV-2026-0004)',
      `Dear Meera Verma,\n\nA balance of ₹9,800 is pending for Ananya Verma (INV-2026-0004, due 2026-12-01).\n\n${footer}`,
      'mock', 'delivered', 'msg.mock.2002@schooldesk.local', '',
      'mailto:meera.verma@example.com?subject=Fee%20Reminder',
      '2026-12-04T09:05:00.000Z'
    ]
  ];
  for (const em of sampleEmails) {
    insertEmail.run(tid, ...em);
  }
}

function seedButterflyKidsData(db: DatabaseSync, tenant: Tenant): void {
  const tid = tenant.id;
  const insertFs = db.prepare(
    'INSERT INTO fee_structures (tenant_id, grade, title, amount, frequency, is_mandatory) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const structures: Array<[string, string, number, string, number]> = [
    ['Nursery', 'Admission & Activity Kit', 6000, 'one_time', 1],
    ['Nursery', 'Playgroup Tuition - Term 1', 14000, 'quarterly', 1],
    ['KG', 'Admission & Activity Kit', 6500, 'one_time', 1],
    ['KG', 'Kindergarten Tuition - Term 1', 15500, 'quarterly', 1],
    ['Grade 1', 'Admission Fee', 7500, 'one_time', 1],
    ['Grade 1', 'Tuition Fee - Term 1', 17000, 'quarterly', 1],
  ];
  for (const s of structures) {
    insertFs.run(tid, ...s);
  }

  const admCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM admissions WHERE tenant_id = ?')
    .get(tid) as { cnt: number };
  if (admCount.cnt > 0) return;

  const insertAdm = db.prepare(`
    INSERT INTO admissions (
      tenant_id, application_no, student_name, dob, gender, grade, parent_name,
      parent_phone, whatsapp_number, parent_email, address, previous_school,
      status, notes, applied_at, enrolled_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const rows: Array<[
    string, string, string, string, string, string,
    string, string, string, string, string, string,
    string, string, string | null, string
  ]> = [
    [
      'ADM-2026-0001', 'Maya Krishnan', '2022-05-14', 'Female', 'Nursery', 'Lakshmi Krishnan',
      '9840123456', '919840123456', 'lakshmi.k@example.com', '18 East Coast Road, Chennai',
      '', 'enrolled', 'Morning batch',
      '2026-11-18T09:00:00.000Z', '2026-11-20T10:00:00.000Z', '2026-11-20T10:00:00.000Z'
    ],
    [
      'ADM-2026-0002', 'Rohan Menon', '2021-09-02', 'Male', 'KG', 'Arvind Menon',
      '9840987654', '919840987654', 'arvind.menon@example.com', '7 Kilpauk Garden, Chennai',
      'Tiny Tots', 'enrolled', 'Van transport requested',
      '2026-11-25T11:30:00.000Z', '2026-11-28T15:00:00.000Z', '2026-11-28T15:00:00.000Z'
    ],
    [
      'ADM-2026-0003', 'Zara Ahmed', '2022-03-19', 'Female', 'Nursery', 'Farhan Ahmed',
      '9840556677', '919840556677', 'farhan.ahmed@example.com', '9 Besant Nagar, Chennai',
      '', 'approved', 'Campus tour completed',
      '2026-12-06T10:15:00.000Z', null, '2026-12-07T14:00:00.000Z'
    ],
  ];

  const admIds: number[] = [];
  for (const r of rows) {
    const res = insertAdm.run(tid, ...r);
    admIds.push(Number(res.lastInsertRowid));
  }

  const inv1 = Number(
    db
      .prepare(
        `INSERT INTO fee_invoices (tenant_id, invoice_no, admission_id, title, total_amount, discount_amount, paid_amount, due_date, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(tid, 'INV-2026-0001', admIds[0], 'Admission & Activity Kit', 6000, 0, 6000, '2026-11-25', 'paid', '2026-11-20T10:05:00.000Z')
      .lastInsertRowid
  );
  db.prepare(
    `INSERT INTO fee_invoices (tenant_id, invoice_no, admission_id, title, total_amount, discount_amount, paid_amount, due_date, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(tid, 'INV-2026-0002', admIds[1], 'Kindergarten Tuition - Term 1', 15500, 0, 7500, '2026-12-20', 'partial', '2026-11-28T15:05:00.000Z');

  db.prepare(
    `INSERT INTO fee_payments (tenant_id, receipt_no, invoice_id, admission_id, amount, payment_method, reference_no, notes, paid_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(tid, 'RCPT-2026-0001', inv1, admIds[0], 6000, 'upi', 'UPI-BK-101', 'Paid online', '2026-11-20T10:10:00.000Z');

  const footer = `${tenant.name} | ${tenant.address} | Tel: ${tenant.phone}`;
  db.prepare(
    `INSERT INTO whatsapp_messages (tenant_id, admission_id, recipient_name, recipient_phone, category, template_name, message_body, provider, status, external_message_id, error_message, wa_me_link, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    tid, admIds[0], 'Lakshmi Krishnan', '919840123456', 'admission', 'admission_enrolled',
    `Dear Lakshmi Krishnan, welcome! Maya Krishnan (ADM-2026-0001) is enrolled in Nursery.\n— ${footer}`,
    'mock', 'delivered', 'wamid.mock.bk1', '', 'https://wa.me/919840123456?text=Welcome', '2026-11-20T10:12:00.000Z'
  );

  db.prepare(
    `INSERT INTO email_messages (tenant_id, admission_id, recipient_name, recipient_email, category, subject, message_body, provider, status, external_message_id, error_message, mailto_link, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    tid, admIds[0], 'Lakshmi Krishnan', 'lakshmi.k@example.com', 'admission',
    `Welcome to ${tenant.name} — Maya Krishnan`,
    `Dear Lakshmi Krishnan,\n\nMaya Krishnan (ADM-2026-0001) is enrolled in Nursery.\n\n${footer}`,
    'mock', 'delivered', 'msg.mock.bk1@schooldesk.local', '', 'mailto:lakshmi.k@example.com?subject=Welcome', '2026-11-20T10:13:00.000Z'
  );
}

export function getTenantById(db: DatabaseSync, id: number): Tenant | null {
  const row = db.prepare('SELECT * FROM tenants WHERE id = ?').get(id) as Tenant | undefined;
  return row ?? null;
}

export function getTenantBySlug(db: DatabaseSync, slug: string): Tenant | null {
  const row = db.prepare('SELECT * FROM tenants WHERE lower(slug) = lower(?)').get(slug) as
    | Tenant
    | undefined;
  return row ?? null;
}

export function resolveTenant(
  db: DatabaseSync,
  hints: {
    tenantIdHeader?: string;
    tenantSlugHeader?: string;
    queryTenant?: string;
    hostHeader?: string;
  }
): Tenant {
  if (hints.tenantIdHeader) {
    const num = Number(hints.tenantIdHeader);
    if (Number.isInteger(num) && num > 0) {
      const byId = getTenantById(db, num);
      if (byId) return byId;
    }
  }

  const slugHint = (hints.queryTenant || hints.tenantSlugHeader || '').trim();
  if (slugHint) {
    const bySlug = getTenantBySlug(db, slugHint);
    if (bySlug) return bySlug;
  }

  if (hints.hostHeader) {
    const hostname = hints.hostHeader.split(':')[0].toLowerCase();
    const subdomain = hostname.split('.')[0];
    if (subdomain && subdomain !== 'localhost' && subdomain !== '127') {
      const byHost = getTenantBySlug(db, subdomain);
      if (byHost) return byHost;
    }
  }

  const first = db.prepare('SELECT * FROM tenants ORDER BY id ASC LIMIT 1').get() as
    | Tenant
    | undefined;
  if (!first) {
    throw new Error('No school tenants configured');
  }
  return first;
}

export function getSettings(db: DatabaseSync, tenantId: number): SchoolSettings {
  const tenant = getTenantById(db, tenantId);
  const rows = db
    .prepare('SELECT key, value FROM settings WHERE tenant_id = ?')
    .all(tenantId) as Array<{ key: string; value: string }>;
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }

  return {
    school_name: tenant?.name ?? map.school_name ?? 'Greenfield Public School',
    academic_year: tenant?.academic_year ?? map.academic_year ?? '2026-2027',
    currency_symbol: tenant?.currency_symbol ?? map.currency_symbol ?? '₹',
    logo_url: tenant?.logo_url ?? map.logo_url ?? '',
    emblem_url: tenant?.emblem_url ?? map.emblem_url ?? '',
    school_address: tenant?.address ?? map.school_address ?? '',
    school_phone: tenant?.phone ?? map.school_phone ?? '',
    school_email: tenant?.email ?? map.school_email ?? '',
    school_website: tenant?.website ?? map.school_website ?? '',
    primary_color: tenant?.primary_color ?? map.primary_color ?? '#2563eb',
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
    smtp_from: map.smtp_from ?? tenant?.email ?? 'admissions@schooldesk.local',
  };
}

export function updateSettings(
  db: DatabaseSync,
  tenantId: number,
  patch: Partial<SchoolSettings>
): SchoolSettings {
  const upsert = db.prepare(
    'INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value'
  );
  const allowedKeys: Array<keyof SchoolSettings> = [
    'school_name',
    'academic_year',
    'currency_symbol',
    'logo_url',
    'emblem_url',
    'school_address',
    'school_phone',
    'school_email',
    'school_website',
    'primary_color',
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
      if (
        (key === 'whatsapp_access_token' || key === 'smtp_pass') &&
        val.includes('••••')
      ) {
        continue;
      }
      if (key === 'logo_url' || key === 'emblem_url') {
        upsert.run(tenantId, key, sanitizeSafeUrl(String(val), { allowDataImage: true }));
        continue;
      }
      if (key === 'school_website') {
        upsert.run(tenantId, key, sanitizeSafeUrl(String(val)));
        continue;
      }
      upsert.run(tenantId, key, String(val));
    }
  }

  // Keep tenant profile fields in sync with settings
  const current = getTenantById(db, tenantId);
  if (current) {
    const safeLogo =
      patch.logo_url !== undefined
        ? sanitizeSafeUrl(patch.logo_url, { allowDataImage: true })
        : current.logo_url;
    const safeEmblem =
      patch.emblem_url !== undefined
        ? sanitizeSafeUrl(patch.emblem_url, { allowDataImage: true })
        : (current.emblem_url ?? '');
    const safeWebsite =
      patch.school_website !== undefined
        ? sanitizeSafeUrl(patch.school_website)
        : current.website;
    db.prepare(
      `UPDATE tenants
       SET name = ?, academic_year = ?, currency_symbol = ?, logo_url = ?, emblem_url = ?,
           address = ?, phone = ?, email = ?, website = ?, primary_color = ?
       WHERE id = ?`
    ).run(
      patch.school_name?.trim() || current.name,
      patch.academic_year?.trim() || current.academic_year,
      patch.currency_symbol?.trim() || current.currency_symbol,
      safeLogo,
      safeEmblem,
      patch.school_address !== undefined ? patch.school_address.trim() : current.address,
      patch.school_phone !== undefined ? patch.school_phone.trim() : current.phone,
      patch.school_email !== undefined ? patch.school_email.trim() : current.email,
      safeWebsite,
      patch.primary_color?.trim() || current.primary_color,
      tenantId
    );
  }

  return getSettings(db, tenantId);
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
