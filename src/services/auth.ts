import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from '../db.ts';
import {
  STAFF_ROLES,
  type CreateUserInput,
  type PublicUser,
  type StaffRole,
  type UpdateUserInput,
  type User,
} from '../types.ts';

export const SESSION_COOKIE_NAME = 'schooldesk_session';

export type Permission =
  | 'tenant:manage'
  | 'settings:manage'
  | 'users:manage'
  | 'staff:read'
  | 'staff:write'
  | 'audit:read'
  | 'admissions:read'
  | 'admissions:write'
  | 'attendance:read'
  | 'attendance:write'
  | 'exams:read'
  | 'exams:write'
  | 'fees:read'
  | 'fees:collect'
  | 'fees:structure'
  | 'comm:read'
  | 'comm:send'
  | 'reports:read'
  | 'reports:financial';

const ROLE_PERMISSIONS: Record<StaffRole, ReadonlySet<Permission>> = {
  super_admin: new Set<Permission>([
    'tenant:manage',
    'settings:manage',
    'users:manage',
    'staff:read',
    'staff:write',
    'audit:read',
    'admissions:read',
    'admissions:write',
    'attendance:read',
    'attendance:write',
    'exams:read',
    'exams:write',
    'fees:read',
    'fees:collect',
    'fees:structure',
    'comm:read',
    'comm:send',
    'reports:read',
    'reports:financial',
  ]),
  admin: new Set<Permission>([
    'settings:manage',
    'users:manage',
    'staff:read',
    'staff:write',
    'audit:read',
    'admissions:read',
    'admissions:write',
    'attendance:read',
    'attendance:write',
    'exams:read',
    'exams:write',
    'fees:read',
    'fees:collect',
    'fees:structure',
    'comm:read',
    'comm:send',
    'reports:read',
    'reports:financial',
  ]),
  chairman: new Set<Permission>([
    'staff:read',
    'audit:read',
    'admissions:read',
    'admissions:write',
    'attendance:read',
    'exams:read',
    'fees:read',
    'comm:read',
    'comm:send',
    'reports:read',
    'reports:financial',
  ]),
  principal: new Set<Permission>([
    'staff:read',
    'staff:write',
    'audit:read',
    'admissions:read',
    'admissions:write',
    'attendance:read',
    'attendance:write',
    'exams:read',
    'exams:write',
    'fees:read',
    'comm:read',
    'comm:send',
    'reports:read',
    'reports:financial',
  ]),
  staff: new Set<Permission>([
    'staff:read',
    'admissions:read',
    'admissions:write',
    'attendance:read',
    'attendance:write',
    'exams:read',
    'fees:read',
    'fees:collect',
    'comm:read',
    'comm:send',
    'reports:read',
    'reports:financial',
  ]),
  teacher: new Set<Permission>([
    'admissions:read',
    'attendance:read',
    'attendance:write',
    'exams:read',
    'exams:write',
    'comm:read',
    'comm:send',
    'reports:read',
  ]),
};

export function hasPermission(role: StaffRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function getPermissionsForRole(role: StaffRole): Permission[] {
  return Array.from(ROLE_PERMISSIONS[role] ?? []);
}

export function requirePermission(user: PublicUser, permission: Permission): void {
  if (!hasPermission(user.role, permission)) {
    throw new Error(
      `Forbidden: Role "${user.role}" does not have permission "${permission}"`
    );
  }
}

export function toPublicUser(db: DatabaseSync, user: User): PublicUser {
  let tenantName = 'All Schools (Platform)';
  if (user.tenant_id) {
    const t = db
      .prepare('SELECT name FROM tenants WHERE id = ?')
      .get(user.tenant_id) as { name: string } | undefined;
    tenantName = t?.name ?? `Tenant #${user.tenant_id}`;
  }
  return {
    id: user.id,
    tenant_id: user.tenant_id,
    username: user.username,
    full_name: user.full_name,
    email: user.email,
    role: user.role,
    is_active: user.is_active,
    created_at: user.created_at,
    tenant_name: tenantName,
  };
}

const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_LOGIN_FAILURES = 10;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

function getRateKey(ip: string, username: string): string {
  return `${ip || 'local'}::${username.toLowerCase()}`;
}

export function clearLoginRateLimit(ip: string, username: string): void {
  loginFailures.delete(getRateKey(ip, username));
}

function checkLoginRateLimit(ip: string, username: string): void {
  const key = getRateKey(ip, username);
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry) return;
  if (now >= entry.resetAt) {
    loginFailures.delete(key);
    return;
  }
  if (entry.count >= MAX_LOGIN_FAILURES) {
    const mins = Math.max(1, Math.ceil((entry.resetAt - now) / 60_000));
    throw new Error(`Too many failed login attempts. Try again in ${mins} minute(s).`);
  }
}

function recordLoginFailure(ip: string, username: string): void {
  const key = getRateKey(ip, username);
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now >= entry.resetAt) {
    loginFailures.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function assertStrongPassword(password: string): void {
  if (!password || password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new Error('Password must contain at least one letter and one number');
  }
}

export function authenticateUser(
  db: DatabaseSync,
  usernameOrEmail: string,
  password: string,
  clientIp = 'local'
): { token: string; user: PublicUser } {
  const login = (usernameOrEmail ?? '').trim();
  if (!login || !password) {
    throw new Error('Username and password are required');
  }

  checkLoginRateLimit(clientIp, login);

  // Purge expired sessions opportunistically
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());

  const user = db
    .prepare(
      `SELECT * FROM users
       WHERE lower(username) = lower(?)
          OR (email != '' AND lower(email) = lower(?))
       LIMIT 1`
    )
    .get(login, login) as User | undefined;

  if (!user || !verifyPassword(password, user.password_hash)) {
    recordLoginFailure(clientIp, login);
    throw new Error('Invalid username or password');
  }
  if (!user.is_active) {
    throw new Error('This account is deactivated. Contact your school Admin.');
  }

  clearLoginRateLimit(clientIp, login);

  const token = randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 86400_000).toISOString();

  db.prepare(
    'INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)'
  ).run(token, user.id, expiresAt, now.toISOString());

  return {
    token,
    user: toPublicUser(db, user),
  };
}

export function getSessionUser(db: DatabaseSync, token: string): PublicUser | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(token) as (User & { expires_at: string }) | undefined;

  if (!row) return null;
  if (!row.is_active || row.expires_at <= new Date().toISOString()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return toPublicUser(db, row);
}

export function revokeSession(db: DatabaseSync, token: string): void {
  if (token) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function extractSessionToken(
  cookieHeader: string | undefined,
  authHeader: string | undefined
): string {
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(cookieHeader);
  return cookies[SESSION_COOKIE_NAME] ?? '';
}

export function listUsers(
  db: DatabaseSync,
  actor: PublicUser,
  activeTenantId: number
): PublicUser[] {
  requirePermission(actor, 'users:manage');

  const rows =
    actor.role === 'super_admin'
      ? (db
          .prepare(
            `SELECT * FROM users
             WHERE tenant_id = ? OR tenant_id IS NULL
             ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id ASC`
          )
          .all(activeTenantId) as unknown as User[])
      : (db
          .prepare(
            `SELECT * FROM users
             WHERE tenant_id = ?
             ORDER BY id ASC`
          )
          .all(actor.tenant_id!) as unknown as User[]);

  return rows.map((u) => toPublicUser(db, u));
}

export function createUser(
  db: DatabaseSync,
  actor: PublicUser,
  activeTenantId: number,
  input: CreateUserInput
): PublicUser {
  requirePermission(actor, 'users:manage');

  const username = (input.username ?? '').trim();
  const fullName = (input.full_name ?? '').trim();
  const password = input.password ?? '';
  const role = input.role;

  if (!username || !fullName || !password) {
    throw new Error('Username, full name, and password are required');
  }
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
    throw new Error('Username must be 3-40 characters (letters, numbers, dot, underscore, hyphen)');
  }
  assertStrongPassword(password);
  if (!(STAFF_ROLES as readonly string[]).includes(role)) {
    throw new Error(`Invalid role "${role}"`);
  }
  if (role === 'super_admin' && actor.role !== 'super_admin') {
    throw new Error('Forbidden: Only Super Admin can create Super Admin accounts');
  }

  let targetTenantId: number | null =
    role === 'super_admin'
      ? null
      : actor.role === 'super_admin'
        ? input.tenant_id ?? activeTenantId
        : actor.tenant_id;

  if (actor.role !== 'super_admin' && input.tenant_id && input.tenant_id !== actor.tenant_id) {
    throw new Error('Forbidden: Cannot create staff in another school tenant');
  }

  const existing = db
    .prepare('SELECT id FROM users WHERE lower(username) = lower(?)')
    .get(username) as { id: number } | undefined;
  if (existing) {
    throw new Error(`Username "${username}" already exists`);
  }

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO users (
        tenant_id, username, full_name, email, role, password_hash, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(
      targetTenantId,
      username,
      fullName,
      (input.email ?? '').trim(),
      role,
      hashPassword(password),
      now
    );

  const created = db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as unknown as User;
  return toPublicUser(db, created);
}

export function updateUser(
  db: DatabaseSync,
  actor: PublicUser,
  id: number,
  input: UpdateUserInput
): PublicUser {
  requirePermission(actor, 'users:manage');

  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as User | undefined;
  if (!existing) {
    throw new Error('User not found');
  }
  if (actor.role !== 'super_admin') {
    if (existing.role === 'super_admin' || existing.tenant_id !== actor.tenant_id) {
      throw new Error('Forbidden: Cannot modify this user');
    }
    if (input.role === 'super_admin') {
      throw new Error('Forbidden: Only Super Admin can assign Super Admin role');
    }
  }
  if (input.role !== undefined && !(STAFF_ROLES as readonly string[]).includes(input.role)) {
    throw new Error(`Invalid role "${input.role}"`);
  }
  if (input.password !== undefined && input.password.length > 0) {
    assertStrongPassword(input.password);
  }

  const nextFullName = input.full_name?.trim() || existing.full_name;
  const nextEmail = input.email !== undefined ? input.email.trim() : existing.email;
  const nextRole = input.role ?? existing.role;
  const passwordChanged = Boolean(input.password && input.password.length > 0);
  const nextHash = passwordChanged ? hashPassword(input.password!) : existing.password_hash;
  const nextActive =
    input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active;

  db.prepare(
    `UPDATE users
     SET full_name = ?, email = ?, role = ?, password_hash = ?, is_active = ?
     WHERE id = ?`
  ).run(nextFullName, nextEmail, nextRole, nextHash, nextActive, id);

  // Revoke existing sessions on password change, role change, or deactivation
  if (passwordChanged || nextActive === 0 || nextRole !== existing.role) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as User;
  return toPublicUser(db, updated);
}

export function changeOwnPassword(
  db: DatabaseSync,
  actor: PublicUser,
  currentPassword: string,
  newPassword: string,
  keepSessionToken?: string
): void {
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(actor.id) as User | undefined;
  if (!existing || !verifyPassword(currentPassword, existing.password_hash)) {
    throw new Error('Current password is incorrect');
  }
  assertStrongPassword(newPassword);
  if (currentPassword === newPassword) {
    throw new Error('New password must be different from your current password');
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    hashPassword(newPassword),
    actor.id
  );
  if (keepSessionToken) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(
      actor.id,
      keepSessionToken
    );
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(actor.id);
  }
}

export function deleteUser(
  db: DatabaseSync,
  actor: PublicUser,
  id: number
): boolean {
  requirePermission(actor, 'users:manage');
  if (actor.id === id) {
    throw new Error('Cannot delete your own currently logged-in account');
  }
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as User | undefined;
  if (!existing) return false;
  if (actor.role !== 'super_admin') {
    if (existing.role === 'super_admin' || existing.tenant_id !== actor.tenant_id) {
      throw new Error('Forbidden: Cannot delete this user');
    }
  }
  const info = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return info.changes > 0;
}
