import { DatabaseSync } from 'node:sqlite';
import { getSettings } from '../db.ts';
import type {
  Admission,
  AttendanceStatus,
  Exam,
  ExamMark,
  HomeworkItem,
  SchoolNotice,
  StaffAttendance,
  StaffProfile,
  StaffRole,
  StudentAttendance,
  TimetableSlot,
} from '../types.ts';
import { SCHOOL_GRADES } from '../types.ts';
import { isValidEmail, sendEmailMessage } from './email.ts';
import { formatSchoolSignature, sendWhatsAppMessage } from './whatsapp.ts';

function nextHrCode(
  db: DatabaseSync,
  tenantId: number,
  col: 'emp_code' | 'relieving_no',
  prefix: string
): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare(`SELECT COUNT(*) + 1 AS next_id FROM staff_profiles WHERE tenant_id = ?`)
    .get(tenantId) as { next_id: number };
  let seq = row.next_id;
  while (true) {
    const candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
    const exists = db
      .prepare(`SELECT 1 FROM staff_profiles WHERE tenant_id = ? AND ${col} = ?`)
      .get(tenantId, candidate);
    if (!exists) return candidate;
    seq++;
  }
}

/* ================= STAFF DIRECTORY & LEFT STAFF (HR) ================= */
export function listStaffProfiles(
  db: DatabaseSync,
  tenantId: number,
  filters: { status?: string; department?: string; search?: string } = {}
): StaffProfile[] {
  const clauses: string[] = ['tenant_id = ?'];
  const params: Array<string | number> = [tenantId];

  if (filters.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  if (filters.department) {
    clauses.push('department = ?');
    params.push(filters.department);
  }
  if (filters.search) {
    const q = `%${filters.search}%`;
    clauses.push(
      '(full_name LIKE ? OR emp_code LIKE ? OR designation LIKE ? OR department LIKE ? OR phone LIKE ? OR email LIKE ?)'
    );
    params.push(q, q, q, q, q, q);
  }

  return db
    .prepare(`SELECT * FROM staff_profiles WHERE ${clauses.join(' AND ')} ORDER BY status ASC, id ASC`)
    .all(...params) as unknown as StaffProfile[];
}

export function getStaffProfileById(
  db: DatabaseSync,
  tenantId: number,
  id: number
): StaffProfile | null {
  const row = db
    .prepare('SELECT * FROM staff_profiles WHERE id = ? AND tenant_id = ?')
    .get(id, tenantId) as StaffProfile | undefined;
  return row ?? null;
}

export function createStaffProfile(
  db: DatabaseSync,
  tenantId: number,
  input: {
    emp_code?: string;
    full_name: string;
    designation: string;
    department?: string;
    role?: StaffRole;
    phone?: string;
    email?: string;
    qualification?: string;
    subjects?: string;
    assigned_grade?: string;
    joining_date?: string;
    monthly_salary?: number;
    notes?: string;
  }
): StaffProfile {
  const fullName = (input.full_name ?? '').trim();
  const designation = (input.designation ?? '').trim();
  if (!fullName || !designation) {
    throw new Error('Staff full name and designation are required');
  }
  const customCode = input.emp_code?.trim().toUpperCase();
  if (customCode) {
    const dup = db
      .prepare('SELECT 1 FROM staff_profiles WHERE tenant_id = ? AND lower(emp_code) = lower(?)')
      .get(tenantId, customCode);
    if (dup) {
      throw new Error(`Employee code "${customCode}" already exists`);
    }
  }
  const empCode = customCode || nextHrCode(db, tenantId, 'emp_code', 'EMP');
  const salary = Number(input.monthly_salary ?? 0);
  if (!Number.isFinite(salary) || salary < 0) {
    throw new Error('Monthly salary must be 0 or greater');
  }
  const assignedGrade = (input.assigned_grade ?? '').trim();
  if (assignedGrade && !(SCHOOL_GRADES as readonly string[]).includes(assignedGrade)) {
    throw new Error(`Invalid class/grade "${assignedGrade}"`);
  }

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO staff_profiles (
        tenant_id, emp_code, full_name, designation, department, role, phone, email,
        qualification, subjects, assigned_grade, joining_date, monthly_salary, status,
        left_date, leaving_reason, relieving_no, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', '', '', ?, ?, ?)`
    )
    .run(
      tenantId,
      empCode,
      fullName,
      designation,
      (input.department ?? 'Teaching').trim() || 'Teaching',
      input.role ?? 'teacher',
      (input.phone ?? '').trim(),
      (input.email ?? '').trim(),
      (input.qualification ?? '').trim(),
      (input.subjects ?? '').trim(),
      assignedGrade,
      (input.joining_date ?? now.slice(0, 10)).trim(),
      salary,
      (input.notes ?? '').trim(),
      now,
      now
    );

  return getStaffProfileById(db, tenantId, Number(info.lastInsertRowid))!;
}

export function updateStaffProfile(
  db: DatabaseSync,
  tenantId: number,
  id: number,
  input: Partial<{
    full_name: string;
    designation: string;
    department: string;
    role: StaffRole;
    phone: string;
    email: string;
    qualification: string;
    subjects: string;
    assigned_grade: string;
    joining_date: string;
    monthly_salary: number;
    notes: string;
  }>
): StaffProfile {
  const existing = getStaffProfileById(db, tenantId, id);
  if (!existing) throw new Error('Staff profile not found');

  const nextSalary =
    input.monthly_salary !== undefined ? Number(input.monthly_salary) : existing.monthly_salary;
  if (!Number.isFinite(nextSalary) || nextSalary < 0) {
    throw new Error('Monthly salary must be 0 or greater');
  }
  const nextGrade =
    input.assigned_grade !== undefined ? input.assigned_grade.trim() : existing.assigned_grade;
  if (nextGrade && !(SCHOOL_GRADES as readonly string[]).includes(nextGrade)) {
    throw new Error(`Invalid class/grade "${nextGrade}"`);
  }

  db.prepare(
    `UPDATE staff_profiles
     SET full_name = ?, designation = ?, department = ?, role = ?, phone = ?, email = ?,
         qualification = ?, subjects = ?, assigned_grade = ?, joining_date = ?, monthly_salary = ?,
         notes = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  ).run(
    input.full_name?.trim() || existing.full_name,
    input.designation?.trim() || existing.designation,
    input.department?.trim() || existing.department,
    input.role ?? existing.role,
    input.phone !== undefined ? input.phone.trim() : existing.phone,
    input.email !== undefined ? input.email.trim() : existing.email,
    input.qualification !== undefined ? input.qualification.trim() : existing.qualification,
    input.subjects !== undefined ? input.subjects.trim() : existing.subjects,
    nextGrade,
    input.joining_date !== undefined ? input.joining_date.trim() : existing.joining_date,
    nextSalary,
    input.notes !== undefined ? input.notes.trim() : existing.notes,
    new Date().toISOString(),
    id,
    tenantId
  );

  return getStaffProfileById(db, tenantId, id)!;
}

export function markStaffLeft(
  db: DatabaseSync,
  tenantId: number,
  id: number,
  input: {
    left_date?: string;
    leaving_reason: string;
    relieving_no?: string;
    deactivate_login?: boolean;
  }
): StaffProfile {
  const existing = getStaffProfileById(db, tenantId, id);
  if (!existing) throw new Error('Staff profile not found');
  const reason = (input.leaving_reason ?? '').trim();
  if (!reason) {
    throw new Error('Leaving / relieving reason is required');
  }

  const leftDate = (input.left_date ?? '').trim() || new Date().toISOString().slice(0, 10);
  const relievingNo =
    input.relieving_no?.trim().toUpperCase() ||
    existing.relieving_no ||
    nextHrCode(db, tenantId, 'relieving_no', 'REL');
  const noteLine = `[Relieved ${leftDate} (${relievingNo}): ${reason}]`;
  const nextNotes = existing.notes ? `${existing.notes}\n${noteLine}` : noteLine;

  db.prepare(
    `UPDATE staff_profiles
     SET status = 'left', left_date = ?, leaving_reason = ?, relieving_no = ?, notes = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  ).run(leftDate, reason, relievingNo, nextNotes, new Date().toISOString(), id, tenantId);

  if (input.deactivate_login !== false && existing.email) {
    db.prepare(
      `UPDATE users SET is_active = 0
       WHERE tenant_id = ? AND lower(email) = lower(?) AND role != 'super_admin'`
    ).run(tenantId, existing.email);
  }

  return getStaffProfileById(db, tenantId, id)!;
}

export function rejoinStaffProfile(
  db: DatabaseSync,
  tenantId: number,
  id: number
): StaffProfile {
  const existing = getStaffProfileById(db, tenantId, id);
  if (!existing) throw new Error('Staff profile not found');
  const today = new Date().toISOString().slice(0, 10);
  const nextNotes = existing.notes
    ? `${existing.notes}\n[Rejoined active staff on ${today}]`
    : `[Rejoined active staff on ${today}]`;

  db.prepare(
    `UPDATE staff_profiles
     SET status = 'active', left_date = '', notes = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`
  ).run(nextNotes, new Date().toISOString(), id, tenantId);

  return getStaffProfileById(db, tenantId, id)!;
}

export function deleteStaffProfile(db: DatabaseSync, tenantId: number, id: number): boolean {
  const info = db
    .prepare('DELETE FROM staff_profiles WHERE id = ? AND tenant_id = ?')
    .run(id, tenantId);
  return info.changes > 0;
}

/* ================= STUDENT & STAFF ATTENDANCE ================= */
export function getStudentAttendanceSheet(
  db: DatabaseSync,
  tenantId: number,
  filters: { date: string; grade: string; academic_batch?: string }
) {
  const date = (filters.date ?? '').trim() || new Date().toISOString().slice(0, 10);
  const grade = (filters.grade ?? '').trim();
  if (!grade || !(SCHOOL_GRADES as readonly string[]).includes(grade)) {
    throw new Error('Please select a valid grade from the dropdown');
  }

  const clauses = ['tenant_id = ?', 'grade = ?', "status = 'enrolled'"];
  const params: Array<string | number> = [tenantId, grade];
  if (filters.academic_batch?.trim()) {
    clauses.push('academic_batch = ?');
    params.push(filters.academic_batch.trim());
  }

  const students = db
    .prepare(`SELECT * FROM admissions WHERE ${clauses.join(' AND ')} ORDER BY student_name ASC`)
    .all(...params) as unknown as Admission[];

  const existing = db
    .prepare(
      'SELECT * FROM student_attendance WHERE tenant_id = ? AND attendance_date = ? AND grade = ?'
    )
    .all(tenantId, date, grade) as unknown as StudentAttendance[];

  const map = new Map<number, StudentAttendance>();
  for (const r of existing) map.set(r.admission_id, r);

  const rows = students.map((s) => {
    const rec = map.get(s.id);
    return {
      admission_id: s.id,
      application_no: s.application_no,
      student_name: s.student_name,
      grade: s.grade,
      academic_batch: s.academic_batch,
      parent_name: s.parent_name,
      whatsapp_number: s.whatsapp_number,
      parent_email: s.parent_email,
      status: (rec?.status ?? 'present') as AttendanceStatus,
      remarks: rec?.remarks ?? '',
      marked: Boolean(rec),
    };
  });

  return { date, grade, records: rows };
}

export async function saveStudentAttendance(
  db: DatabaseSync,
  tenantId: number,
  input: {
    date: string;
    grade: string;
    academic_batch?: string;
    entries: Array<{ admission_id: number; status: AttendanceStatus; remarks?: string }>;
    markedBy: string;
    sendAbsentAlerts?: boolean;
  }
) {
  const date = (input.date ?? '').trim() || new Date().toISOString().slice(0, 10);
  const grade = (input.grade ?? '').trim();
  if (!grade || !(SCHOOL_GRADES as readonly string[]).includes(grade)) {
    throw new Error('Please select a valid grade from the dropdown');
  }
  if (!Array.isArray(input.entries) || input.entries.length === 0) {
    throw new Error('Attendance entries cannot be empty');
  }

  const validStatuses = new Set<string>(['present', 'absent', 'late', 'leave']);
  const settings = getSettings(db, tenantId);
  const now = new Date().toISOString();

  const upsert = db.prepare(`
    INSERT INTO student_attendance (
      tenant_id, admission_id, attendance_date, grade, academic_batch, status, remarks, marked_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, admission_id, attendance_date) DO UPDATE SET
      grade = excluded.grade,
      academic_batch = excluded.academic_batch,
      status = excluded.status,
      remarks = excluded.remarks,
      marked_by = excluded.marked_by
  `);

  const absentAdmissions: Admission[] = [];
  let presentCount = 0;
  let absentCount = 0;

  db.exec('BEGIN;');
  try {
    for (const entry of input.entries) {
      const st = String(entry.status ?? 'present').toLowerCase();
      if (!validStatuses.has(st)) {
        throw new Error(`Invalid attendance status "${st}"`);
      }
      const adm = db
        .prepare('SELECT * FROM admissions WHERE id = ? AND tenant_id = ?')
        .get(Number(entry.admission_id), tenantId) as Admission | undefined;
      if (!adm) continue;

      upsert.run(
        tenantId,
        adm.id,
        date,
        grade,
        input.academic_batch?.trim() || adm.academic_batch || settings.academic_year,
        st,
        (entry.remarks ?? '').trim(),
        input.markedBy,
        now
      );
      if (st === 'present' || st === 'late') presentCount++;
      if (st === 'absent') {
        absentCount++;
        absentAdmissions.push(adm);
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  let alertsSent = 0;
  if (input.sendAbsentAlerts && absentAdmissions.length > 0) {
    const sig = formatSchoolSignature(settings);
    for (const adm of absentAdmissions) {
      const msgBody = `Dear ${adm.parent_name}, please note that ${adm.student_name} (${adm.application_no}, ${grade}) was marked Absent on ${date}. Kindly inform the school office if on planned leave.\n\n${sig}`;
      if (adm.whatsapp_number) {
        await sendWhatsAppMessage(db, tenantId, {
          admission_id: adm.id,
          recipient_name: adm.parent_name,
          recipient_phone: adm.whatsapp_number,
          category: 'announcement',
          template_name: 'absent_alert',
          message_body: msgBody,
        });
        alertsSent++;
      }
      if (isValidEmail(adm.parent_email)) {
        await sendEmailMessage(db, tenantId, {
          admission_id: adm.id,
          recipient_name: adm.parent_name,
          recipient_email: adm.parent_email,
          category: 'announcement',
          subject: `Attendance Alert (${date}): ${adm.student_name} — ${settings.school_name}`,
          message_body: msgBody,
        });
      }
    }
  }

  return {
    date,
    grade,
    saved_count: input.entries.length,
    present_count: presentCount,
    absent_count: absentCount,
    alerts_sent: alertsSent,
  };
}

export function getStudentAttendanceSummary(
  db: DatabaseSync,
  tenantId: number,
  filters: { from?: string; to?: string; grade?: string } = {}
) {
  const clauses = ['sa.tenant_id = ?'];
  const params: Array<string | number> = [tenantId];
  if (filters.from) {
    clauses.push('sa.attendance_date >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push('sa.attendance_date <= ?');
    params.push(filters.to);
  }
  if (filters.grade) {
    clauses.push('sa.grade = ?');
    params.push(filters.grade);
  }

  const rows = db
    .prepare(
      `SELECT sa.admission_id, a.application_no, a.student_name, sa.grade,
              COUNT(*) AS total_days,
              SUM(CASE WHEN sa.status = 'present' THEN 1 ELSE 0 END) AS present_days,
              SUM(CASE WHEN sa.status = 'absent' THEN 1 ELSE 0 END) AS absent_days,
              SUM(CASE WHEN sa.status = 'late' THEN 1 ELSE 0 END) AS late_days,
              SUM(CASE WHEN sa.status = 'leave' THEN 1 ELSE 0 END) AS leave_days
       FROM student_attendance sa
       JOIN admissions a ON a.id = sa.admission_id AND a.tenant_id = sa.tenant_id
       WHERE ${clauses.join(' AND ')}
       GROUP BY sa.admission_id
       ORDER BY sa.grade ASC, a.student_name ASC`
    )
    .all(...params) as Array<{
    admission_id: number;
    application_no: string;
    student_name: string;
    grade: string;
    total_days: number;
    present_days: number;
    absent_days: number;
    late_days: number;
    leave_days: number;
  }>;

  return rows.map((r) => ({
    ...r,
    attendance_pct:
      r.total_days > 0
        ? Number((((r.present_days + r.late_days) / r.total_days) * 100).toFixed(1))
        : 0,
  }));
}

export function getStaffAttendanceSheet(
  db: DatabaseSync,
  tenantId: number,
  dateInput?: string
) {
  const date = (dateInput ?? '').trim() || new Date().toISOString().slice(0, 10);
  const staffList = db
    .prepare("SELECT * FROM staff_profiles WHERE tenant_id = ? AND status = 'active' ORDER BY id ASC")
    .all(tenantId) as unknown as StaffProfile[];

  const existing = db
    .prepare('SELECT * FROM staff_attendance WHERE tenant_id = ? AND attendance_date = ?')
    .all(tenantId, date) as unknown as StaffAttendance[];
  const map = new Map<number, StaffAttendance>();
  for (const r of existing) map.set(r.staff_id, r);

  return {
    date,
    records: staffList.map((s) => {
      const rec = map.get(s.id);
      return {
        staff_id: s.id,
        emp_code: s.emp_code,
        full_name: s.full_name,
        designation: s.designation,
        department: s.department,
        status: (rec?.status ?? 'present') as AttendanceStatus,
        remarks: rec?.remarks ?? '',
        marked: Boolean(rec),
      };
    }),
  };
}

export function saveStaffAttendance(
  db: DatabaseSync,
  tenantId: number,
  input: {
    date: string;
    entries: Array<{ staff_id: number; status: AttendanceStatus; remarks?: string }>;
    markedBy: string;
  }
) {
  const date = (input.date ?? '').trim() || new Date().toISOString().slice(0, 10);
  if (!Array.isArray(input.entries) || input.entries.length === 0) {
    throw new Error('Staff attendance entries cannot be empty');
  }
  const validStatuses = new Set<string>(['present', 'absent', 'late', 'leave']);
  const now = new Date().toISOString();

  const upsert = db.prepare(`
    INSERT INTO staff_attendance (
      tenant_id, staff_id, attendance_date, status, remarks, marked_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, staff_id, attendance_date) DO UPDATE SET
      status = excluded.status,
      remarks = excluded.remarks,
      marked_by = excluded.marked_by
  `);

  db.exec('BEGIN;');
  try {
    for (const entry of input.entries) {
      const st = String(entry.status ?? 'present').toLowerCase();
      if (!validStatuses.has(st)) {
        throw new Error(`Invalid attendance status "${st}"`);
      }
      const staff = getStaffProfileById(db, tenantId, Number(entry.staff_id));
      if (!staff) continue;
      upsert.run(tenantId, staff.id, date, st, (entry.remarks ?? '').trim(), input.markedBy, now);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
  return { date, saved_count: input.entries.length };
}

/* ================= EXAMS & REPORT CARDS ================= */
export function computeLetterGrade(marks: number, maxMarks: number, passMarks: number): {
  grade_letter: string;
  passed: boolean;
  percentage: number;
} {
  const pct = maxMarks > 0 ? Number(((marks / maxMarks) * 100).toFixed(1)) : 0;
  const passed = marks >= passMarks;
  let letter = 'F';
  if (!passed) letter = 'F';
  else if (pct >= 90) letter = 'A+';
  else if (pct >= 80) letter = 'A';
  else if (pct >= 70) letter = 'B+';
  else if (pct >= 60) letter = 'B';
  else if (pct >= 50) letter = 'C';
  else letter = 'D';
  return { grade_letter: letter, passed, percentage: pct };
}

export function listExams(
  db: DatabaseSync,
  tenantId: number,
  filters: { grade?: string; academic_batch?: string } = {}
): Exam[] {
  const clauses = ['tenant_id = ?'];
  const params: Array<string | number> = [tenantId];
  if (filters.grade) {
    clauses.push('grade = ?');
    params.push(filters.grade);
  }
  if (filters.academic_batch) {
    clauses.push('academic_batch = ?');
    params.push(filters.academic_batch);
  }
  return db
    .prepare(`SELECT * FROM exams WHERE ${clauses.join(' AND ')} ORDER BY exam_date DESC, id DESC`)
    .all(...params) as unknown as Exam[];
}

export function createExam(
  db: DatabaseSync,
  tenantId: number,
  input: {
    name: string;
    grade: string;
    academic_batch?: string;
    subject: string;
    exam_date?: string;
    max_marks?: number;
    pass_marks?: number;
  }
): Exam {
  const name = (input.name ?? '').trim();
  const grade = (input.grade ?? '').trim();
  const subject = (input.subject ?? '').trim();
  if (!name || !grade || !subject) {
    throw new Error('Exam name, grade, and subject are required');
  }
  if (!(SCHOOL_GRADES as readonly string[]).includes(grade)) {
    throw new Error(`Invalid class/grade "${grade}". Please select from the dropdown list`);
  }
  const maxMarks = Number(input.max_marks ?? 100);
  const passMarks = Number(input.pass_marks ?? 35);
  if (!Number.isFinite(maxMarks) || maxMarks <= 0) {
    throw new Error('Maximum marks must be greater than 0');
  }
  if (!Number.isFinite(passMarks) || passMarks < 0 || passMarks > maxMarks) {
    throw new Error('Pass marks must be between 0 and maximum marks');
  }

  const settings = getSettings(db, tenantId);
  const batch = (input.academic_batch ?? '').trim() || settings.academic_year;
  const examDate = (input.exam_date ?? '').trim() || new Date().toISOString().slice(0, 10);
  const info = db
    .prepare(
      `INSERT INTO exams (tenant_id, name, grade, academic_batch, subject, exam_date, max_marks, pass_marks, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(tenantId, name, grade, batch, subject, examDate, maxMarks, passMarks, new Date().toISOString());

  return db
    .prepare('SELECT * FROM exams WHERE id = ? AND tenant_id = ?')
    .get(Number(info.lastInsertRowid), tenantId) as unknown as Exam;
}

export function deleteExam(db: DatabaseSync, tenantId: number, id: number): boolean {
  const info = db.prepare('DELETE FROM exams WHERE id = ? AND tenant_id = ?').run(id, tenantId);
  return info.changes > 0;
}

export function getExamMarksSheet(db: DatabaseSync, tenantId: number, examId: number) {
  const exam = db
    .prepare('SELECT * FROM exams WHERE id = ? AND tenant_id = ?')
    .get(examId, tenantId) as Exam | undefined;
  if (!exam) throw new Error('Exam not found');

  const students = db
    .prepare(
      `SELECT * FROM admissions
       WHERE tenant_id = ? AND grade = ? AND status IN ('enrolled', 'graduated')
       ORDER BY student_name ASC`
    )
    .all(tenantId, exam.grade) as unknown as Admission[];

  const marksRows = db
    .prepare('SELECT * FROM exam_marks WHERE tenant_id = ? AND exam_id = ?')
    .all(tenantId, examId) as unknown as ExamMark[];
  const markMap = new Map<number, ExamMark>();
  for (const m of marksRows) markMap.set(m.admission_id, m);

  const records = students.map((s) => {
    const rec = markMap.get(s.id);
    const marksObtained = rec ? rec.marks_obtained : null;
    const grading =
      marksObtained !== null
        ? computeLetterGrade(marksObtained, exam.max_marks, exam.pass_marks)
        : null;
    return {
      admission_id: s.id,
      application_no: s.application_no,
      student_name: s.student_name,
      grade: s.grade,
      academic_batch: s.academic_batch,
      marks_obtained: marksObtained,
      remarks: rec?.remarks ?? '',
      percentage: grading?.percentage ?? null,
      grade_letter: grading?.grade_letter ?? '—',
      passed: grading?.passed ?? null,
    };
  });

  return { exam, records };
}

export function saveExamMarks(
  db: DatabaseSync,
  tenantId: number,
  examId: number,
  entries: Array<{ admission_id: number; marks_obtained: number; remarks?: string }>
) {
  const exam = db
    .prepare('SELECT * FROM exams WHERE id = ? AND tenant_id = ?')
    .get(examId, tenantId) as Exam | undefined;
  if (!exam) throw new Error('Exam not found');
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('Marks entries cannot be empty');
  }

  const now = new Date().toISOString();
  const upsert = db.prepare(`
    INSERT INTO exam_marks (tenant_id, exam_id, admission_id, marks_obtained, remarks, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, exam_id, admission_id) DO UPDATE SET
      marks_obtained = excluded.marks_obtained,
      remarks = excluded.remarks,
      updated_at = excluded.updated_at
  `);

  let saved = 0;
  db.exec('BEGIN;');
  try {
    for (const entry of entries) {
      const val = Number(entry.marks_obtained);
      if (!Number.isFinite(val) || val < 0 || val > exam.max_marks) {
        throw new Error(`Marks must be between 0 and ${exam.max_marks}`);
      }
      const adm = db
        .prepare('SELECT id FROM admissions WHERE id = ? AND tenant_id = ?')
        .get(Number(entry.admission_id), tenantId);
      if (!adm) continue;
      upsert.run(tenantId, examId, Number(entry.admission_id), val, (entry.remarks ?? '').trim(), now);
      saved++;
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getExamMarksSheet(db, tenantId, examId);
}

export function getStudentReportCard(db: DatabaseSync, tenantId: number, admissionId: number) {
  const student = db
    .prepare('SELECT * FROM admissions WHERE id = ? AND tenant_id = ?')
    .get(admissionId, tenantId) as Admission | undefined;
  if (!student) throw new Error('Student not found');

  const marks = db
    .prepare(
      `SELECT em.marks_obtained, em.remarks, e.id AS exam_id, e.name AS exam_name,
              e.subject, e.exam_date, e.max_marks, e.pass_marks, e.academic_batch
       FROM exam_marks em
       JOIN exams e ON e.id = em.exam_id AND e.tenant_id = em.tenant_id
       WHERE em.tenant_id = ? AND em.admission_id = ?
       ORDER BY e.exam_date ASC, e.id ASC`
    )
    .all(tenantId, admissionId) as Array<{
    marks_obtained: number;
    remarks: string;
    exam_id: number;
    exam_name: string;
    subject: string;
    exam_date: string;
    max_marks: number;
    pass_marks: number;
    academic_batch: string;
  }>;

  let totalMax = 0;
  let totalObtained = 0;
  const subjects = marks.map((m) => {
    totalMax += m.max_marks;
    totalObtained += m.marks_obtained;
    return {
      ...m,
      ...computeLetterGrade(m.marks_obtained, m.max_marks, m.pass_marks),
    };
  });

  const att = db
    .prepare(
      `SELECT COUNT(*) AS total_days,
              SUM(CASE WHEN status IN ('present', 'late') THEN 1 ELSE 0 END) AS attended_days
       FROM student_attendance
       WHERE tenant_id = ? AND admission_id = ?`
    )
    .get(tenantId, admissionId) as { total_days: number; attended_days: number };

  const overallPct = totalMax > 0 ? Number(((totalObtained / totalMax) * 100).toFixed(1)) : 0;
  return {
    student,
    subjects,
    totals: {
      total_obtained: totalObtained,
      total_max: totalMax,
      overall_percentage: overallPct,
      overall_grade:
        totalMax > 0 ? computeLetterGrade(totalObtained, totalMax, totalMax * 0.35).grade_letter : '—',
    },
    attendance: {
      total_days: att.total_days || 0,
      attended_days: att.attended_days || 0,
      attendance_pct:
        att.total_days > 0 ? Number(((att.attended_days / att.total_days) * 100).toFixed(1)) : null,
    },
  };
}

/* ================= CLASS TIMETABLE, HOMEWORK & NOTICES ================= */
const VALID_DAYS = new Set(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);

export function listTimetable(
  db: DatabaseSync,
  tenantId: number,
  grade?: string
): TimetableSlot[] {
  if (grade) {
    return db
      .prepare(
        `SELECT * FROM class_timetable
         WHERE tenant_id = ? AND grade = ?
         ORDER BY CASE day_of_week
           WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3
           WHEN 'Thursday' THEN 4 WHEN 'Friday' THEN 5 WHEN 'Saturday' THEN 6 ELSE 7 END,
           period_no ASC`
      )
      .all(tenantId, grade) as unknown as TimetableSlot[];
  }
  return db
    .prepare(
      `SELECT * FROM class_timetable
       WHERE tenant_id = ?
       ORDER BY grade ASC, period_no ASC`
    )
    .all(tenantId) as unknown as TimetableSlot[];
}

export function upsertTimetableSlot(
  db: DatabaseSync,
  tenantId: number,
  input: {
    grade: string;
    day_of_week: string;
    period_no: number;
    start_time?: string;
    end_time?: string;
    subject: string;
    teacher_name?: string;
    room_no?: string;
  }
): TimetableSlot {
  const grade = (input.grade ?? '').trim();
  const day = (input.day_of_week ?? '').trim();
  const subject = (input.subject ?? '').trim();
  const periodNo = Number(input.period_no);
  if (!grade || !(SCHOOL_GRADES as readonly string[]).includes(grade)) {
    throw new Error('Please select a valid grade from the dropdown');
  }
  if (!VALID_DAYS.has(day)) {
    throw new Error('Day must be Monday through Saturday');
  }
  if (!Number.isInteger(periodNo) || periodNo < 1 || periodNo > 10) {
    throw new Error('Period number must be between 1 and 10');
  }
  if (!subject) {
    throw new Error('Subject is required');
  }

  db.prepare(
    `INSERT INTO class_timetable (
      tenant_id, grade, day_of_week, period_no, start_time, end_time, subject, teacher_name, room_no
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, grade, day_of_week, period_no) DO UPDATE SET
      start_time = excluded.start_time,
      end_time = excluded.end_time,
      subject = excluded.subject,
      teacher_name = excluded.teacher_name,
      room_no = excluded.room_no`
  ).run(
    tenantId,
    grade,
    day,
    periodNo,
    (input.start_time ?? '').trim(),
    (input.end_time ?? '').trim(),
    subject,
    (input.teacher_name ?? '').trim(),
    (input.room_no ?? '').trim()
  );

  return db
    .prepare(
      'SELECT * FROM class_timetable WHERE tenant_id = ? AND grade = ? AND day_of_week = ? AND period_no = ?'
    )
    .get(tenantId, grade, day, periodNo) as unknown as TimetableSlot;
}

export function deleteTimetableSlot(db: DatabaseSync, tenantId: number, id: number): boolean {
  const info = db
    .prepare('DELETE FROM class_timetable WHERE id = ? AND tenant_id = ?')
    .run(id, tenantId);
  return info.changes > 0;
}

export function listHomework(
  db: DatabaseSync,
  tenantId: number,
  grade?: string
): HomeworkItem[] {
  if (grade) {
    return db
      .prepare('SELECT * FROM homework WHERE tenant_id = ? AND grade = ? ORDER BY due_date ASC, id DESC')
      .all(tenantId, grade) as unknown as HomeworkItem[];
  }
  return db
    .prepare('SELECT * FROM homework WHERE tenant_id = ? ORDER BY due_date ASC, id DESC')
    .all(tenantId) as unknown as HomeworkItem[];
}

export function createHomework(
  db: DatabaseSync,
  tenantId: number,
  input: {
    grade: string;
    subject: string;
    title: string;
    description?: string;
    due_date?: string;
    assigned_by?: string;
  }
): HomeworkItem {
  const grade = (input.grade ?? '').trim();
  const subject = (input.subject ?? '').trim();
  const title = (input.title ?? '').trim();
  if (!grade || !(SCHOOL_GRADES as readonly string[]).includes(grade)) {
    throw new Error('Please select a valid grade');
  }
  if (!subject || !title) {
    throw new Error('Subject and homework title are required');
  }
  const dueDate = (input.due_date ?? '').trim() || new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO homework (tenant_id, grade, subject, title, description, due_date, assigned_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(tenantId, grade, subject, title, (input.description ?? '').trim(), dueDate, input.assigned_by ?? '', now);

  return db
    .prepare('SELECT * FROM homework WHERE id = ? AND tenant_id = ?')
    .get(Number(info.lastInsertRowid), tenantId) as unknown as HomeworkItem;
}

export function deleteHomework(db: DatabaseSync, tenantId: number, id: number): boolean {
  const info = db.prepare('DELETE FROM homework WHERE id = ? AND tenant_id = ?').run(id, tenantId);
  return info.changes > 0;
}

export function listNotices(
  db: DatabaseSync,
  tenantId: number,
  category?: string
): SchoolNotice[] {
  if (category) {
    return db
      .prepare('SELECT * FROM school_notices WHERE tenant_id = ? AND category = ? ORDER BY is_pinned DESC, id DESC')
      .all(tenantId, category) as unknown as SchoolNotice[];
  }
  return db
    .prepare('SELECT * FROM school_notices WHERE tenant_id = ? ORDER BY is_pinned DESC, id DESC')
    .all(tenantId) as unknown as SchoolNotice[];
}

export function createNotice(
  db: DatabaseSync,
  tenantId: number,
  input: {
    title: string;
    category?: 'general' | 'holiday' | 'exam' | 'ptm' | 'event';
    target_grade?: string;
    event_date?: string;
    body: string;
    is_pinned?: boolean;
    created_by?: string;
  }
): SchoolNotice {
  const title = (input.title ?? '').trim();
  const body = (input.body ?? '').trim();
  if (!title || !body) {
    throw new Error('Notice title and message body are required');
  }
  const validCategories = new Set(['general', 'holiday', 'exam', 'ptm', 'event']);
  const category = validCategories.has(input.category ?? 'general') ? input.category! : 'general';
  const targetGrade = (input.target_grade ?? '').trim();
  if (targetGrade && !(SCHOOL_GRADES as readonly string[]).includes(targetGrade)) {
    throw new Error(`Invalid target grade "${targetGrade}"`);
  }

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO school_notices (
        tenant_id, title, category, target_grade, event_date, body, is_pinned, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      tenantId,
      title,
      category,
      targetGrade,
      (input.event_date ?? '').trim(),
      body,
      input.is_pinned === false ? 0 : 1,
      input.created_by ?? '',
      now
    );

  return db
    .prepare('SELECT * FROM school_notices WHERE id = ? AND tenant_id = ?')
    .get(Number(info.lastInsertRowid), tenantId) as unknown as SchoolNotice;
}

export function deleteNotice(db: DatabaseSync, tenantId: number, id: number): boolean {
  const info = db.prepare('DELETE FROM school_notices WHERE id = ? AND tenant_id = ?').run(id, tenantId);
  return info.changes > 0;
}

export function getStudentProfile360(
  db: DatabaseSync,
  tenantId: number,
  admissionId: number,
  includeFees: boolean
) {
  const reportCard = getStudentReportCard(db, tenantId, admissionId);
  const invoices = includeFees
    ? db
        .prepare(
          `SELECT *, MAX(0, total_amount - discount_amount - paid_amount) AS balance_amount
           FROM fee_invoices WHERE tenant_id = ? AND admission_id = ? ORDER BY id DESC`
        )
        .all(tenantId, admissionId)
    : [];
  const payments = includeFees
    ? db
        .prepare(
          'SELECT * FROM fee_payments WHERE tenant_id = ? AND admission_id = ? ORDER BY paid_at DESC LIMIT 10'
        )
        .all(tenantId, admissionId)
    : [];
  const messages = db
    .prepare(
      'SELECT * FROM whatsapp_messages WHERE tenant_id = ? AND admission_id = ? ORDER BY sent_at DESC LIMIT 8'
    )
    .all(tenantId, admissionId);
  const emails = db
    .prepare(
      'SELECT * FROM email_messages WHERE tenant_id = ? AND admission_id = ? ORDER BY sent_at DESC LIMIT 8'
    )
    .all(tenantId, admissionId);

  return {
    ...reportCard,
    invoices,
    payments,
    messages,
    emails,
    fees_redacted: !includeFees,
  };
}
