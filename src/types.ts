export const SCHOOL_GRADES = [
  'Nursery',
  'KG',
  'Grade 1',
  'Grade 2',
  'Grade 3',
  'Grade 4',
  'Grade 5',
  'Grade 6',
  'Grade 7',
  'Grade 8',
  'Grade 9',
  'Grade 10',
  'Grade 11',
  'Grade 12',
] as const;

export const STAFF_ROLES = [
  'super_admin',
  'admin',
  'chairman',
  'principal',
  'teacher',
  'staff',
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

export interface User {
  id: number;
  tenant_id: number | null;
  username: string;
  full_name: string;
  email: string;
  role: StaffRole;
  password_hash: string;
  is_active: number;
  created_at: string;
}

export interface PublicUser {
  id: number;
  tenant_id: number | null;
  username: string;
  full_name: string;
  email: string;
  role: StaffRole;
  is_active: number;
  created_at: string;
  tenant_name?: string;
}

export interface CreateUserInput {
  tenant_id?: number | null;
  username: string;
  full_name: string;
  email?: string;
  role: StaffRole;
  password: string;
}

export interface UpdateUserInput {
  full_name?: string;
  email?: string;
  role?: StaffRole;
  password?: string;
  is_active?: boolean;
}

export type AdmissionStatus =
  | 'applied'
  | 'under_review'
  | 'approved'
  | 'enrolled'
  | 'graduated'
  | 'left'
  | 'rejected';

export type StaffHrStatus = 'active' | 'left';
export type AttendanceStatus = 'present' | 'absent' | 'late' | 'leave';

export type FeeFrequency = 'one_time' | 'monthly' | 'quarterly' | 'annual';

export type InvoiceStatus = 'unpaid' | 'partial' | 'paid' | 'overdue';

export type PaymentMethod = 'cash' | 'upi' | 'bank_transfer' | 'card' | 'cheque';

export type WhatsAppCategory =
  | 'admission'
  | 'fee_reminder'
  | 'fee_receipt'
  | 'announcement'
  | 'custom';

export type WhatsAppProvider = 'mock' | 'cloud_api' | 'wa_me';

export type WhatsAppMessageStatus =
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed';

export type EmailProvider = 'mock' | 'smtp';

export type EmailMessageStatus = 'queued' | 'sent' | 'delivered' | 'failed';

export interface Tenant {
  id: number;
  slug: string;
  name: string;
  tagline: string;
  academic_year: string;
  currency_symbol: string;
  logo_url: string;
  emblem_url: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  primary_color: string;
  created_at: string;
}

export interface CreateTenantInput {
  slug?: string;
  name: string;
  tagline?: string;
  academic_year?: string;
  currency_symbol?: string;
  logo_url?: string;
  emblem_url?: string;
  address?: string;
  phone?: string;
  email?: string;
  website?: string;
  primary_color?: string;
  seedDefaultFeeStructures?: boolean;
}

export interface UpdateTenantInput {
  name?: string;
  tagline?: string;
  academic_year?: string;
  currency_symbol?: string;
  logo_url?: string;
  emblem_url?: string;
  address?: string;
  phone?: string;
  email?: string;
  website?: string;
  primary_color?: string;
}

export interface SchoolSettings {
  school_name: string;
  academic_year: string;
  currency_symbol: string;
  logo_url: string;
  emblem_url: string;
  school_address: string;
  school_phone: string;
  school_email: string;
  school_website: string;
  primary_color: string;
  whatsapp_mode: 'mock' | 'cloud_api';
  whatsapp_phone_number_id: string;
  whatsapp_access_token: string;
  whatsapp_api_version: string;
  whatsapp_default_country_code: string;
  email_mode: 'mock' | 'smtp';
  smtp_host: string;
  smtp_port: string;
  smtp_secure: 'true' | 'false';
  smtp_user: string;
  smtp_pass: string;
  smtp_from: string;
}

export interface Admission {
  id: number;
  tenant_id: number;
  application_no: string;
  student_name: string;
  dob: string;
  gender: string;
  grade: string;
  academic_batch: string;
  parent_name: string;
  parent_phone: string;
  whatsapp_number: string;
  parent_email: string;
  address: string;
  previous_school: string;
  status: AdmissionStatus;
  notes: string;
  tc_number?: string;
  left_date?: string;
  leaving_reason?: string;
  conduct_remark?: string;
  applied_at: string;
  enrolled_at: string | null;
  updated_at: string;
}

export interface CreateAdmissionInput {
  application_no?: string;
  student_name: string;
  dob?: string;
  gender?: string;
  grade: string;
  academic_batch?: string;
  parent_name: string;
  parent_phone: string;
  whatsapp_number?: string;
  parent_email?: string;
  address?: string;
  previous_school?: string;
  status?: AdmissionStatus;
  notes?: string;
  sendWhatsAppWelcome?: boolean;
  sendEmailWelcome?: boolean;
  autoGenerateFees?: boolean;
}

export interface UpdateAdmissionInput {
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
  status?: AdmissionStatus;
  notes?: string;
  sendWhatsAppStatusUpdate?: boolean;
  sendEmailStatusUpdate?: boolean;
  autoGenerateFees?: boolean;
}

export interface FeeStructure {
  id: number;
  tenant_id: number;
  grade: string;
  title: string;
  amount: number;
  frequency: FeeFrequency;
  is_mandatory: number;
}

export interface FeeInvoice {
  id: number;
  tenant_id: number;
  invoice_no: string;
  admission_id: number;
  title: string;
  total_amount: number;
  discount_amount: number;
  paid_amount: number;
  due_date: string;
  status: InvoiceStatus;
  created_at: string;
  student_name?: string;
  application_no?: string;
  grade?: string;
  parent_name?: string;
  whatsapp_number?: string;
  parent_email?: string;
  balance_amount?: number;
}

export interface FeePayment {
  id: number;
  tenant_id: number;
  receipt_no: string;
  invoice_id: number;
  admission_id: number;
  amount: number;
  payment_method: PaymentMethod;
  reference_no: string;
  notes: string;
  paid_at: string;
  student_name?: string;
  grade?: string;
  invoice_no?: string;
  invoice_title?: string;
}

export interface WhatsAppMessage {
  id: number;
  tenant_id: number;
  admission_id: number | null;
  recipient_name: string;
  recipient_phone: string;
  category: WhatsAppCategory;
  template_name: string;
  message_body: string;
  provider: WhatsAppProvider;
  status: WhatsAppMessageStatus;
  external_message_id: string;
  error_message: string;
  wa_me_link: string;
  sent_at: string;
  student_name?: string;
  grade?: string;
}

export interface SendWhatsAppInput {
  admission_id?: number | null;
  recipient_name: string;
  recipient_phone: string;
  category?: WhatsAppCategory;
  template_name?: string;
  message_body: string;
}

export interface EmailMessage {
  id: number;
  tenant_id: number;
  admission_id: number | null;
  recipient_name: string;
  recipient_email: string;
  category: WhatsAppCategory;
  subject: string;
  message_body: string;
  provider: EmailProvider;
  status: EmailMessageStatus;
  external_message_id: string;
  error_message: string;
  mailto_link: string;
  sent_at: string;
  student_name?: string;
  grade?: string;
}

export interface SendEmailInput {
  admission_id?: number | null;
  recipient_name: string;
  recipient_email: string;
  category?: WhatsAppCategory;
  subject: string;
  message_body: string;
}

export interface StaffProfile {
  id: number;
  tenant_id: number;
  emp_code: string;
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
  status: StaffHrStatus;
  left_date: string;
  leaving_reason: string;
  relieving_no: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface StudentAttendance {
  id: number;
  tenant_id: number;
  admission_id: number;
  attendance_date: string;
  grade: string;
  academic_batch: string;
  status: AttendanceStatus;
  remarks: string;
  marked_by: string;
  created_at: string;
  student_name?: string;
  application_no?: string;
}

export interface StaffAttendance {
  id: number;
  tenant_id: number;
  staff_id: number;
  attendance_date: string;
  status: AttendanceStatus;
  remarks: string;
  marked_by: string;
  created_at: string;
  full_name?: string;
  emp_code?: string;
  designation?: string;
}

export interface Exam {
  id: number;
  tenant_id: number;
  name: string;
  grade: string;
  academic_batch: string;
  subject: string;
  exam_date: string;
  max_marks: number;
  pass_marks: number;
  created_at: string;
}

export interface ExamMark {
  id: number;
  tenant_id: number;
  exam_id: number;
  admission_id: number;
  marks_obtained: number;
  remarks: string;
  updated_at: string;
  student_name?: string;
  application_no?: string;
}

export interface TimetableSlot {
  id: number;
  tenant_id: number;
  grade: string;
  day_of_week: string;
  period_no: number;
  start_time: string;
  end_time: string;
  subject: string;
  teacher_name: string;
  room_no: string;
}

export interface HomeworkItem {
  id: number;
  tenant_id: number;
  grade: string;
  subject: string;
  title: string;
  description: string;
  due_date: string;
  assigned_by: string;
  created_at: string;
}

export interface SchoolNotice {
  id: number;
  tenant_id: number;
  title: string;
  category: 'general' | 'holiday' | 'exam' | 'ptm' | 'event';
  target_grade: string;
  event_date: string;
  body: string;
  is_pinned: number;
  created_by: string;
  created_at: string;
}

export interface ReportFilter {
  from?: string;
  to?: string;
  grade?: string;
  status?: string;
}
