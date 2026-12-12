import { DatabaseSync } from 'node:sqlite';
import type { PublicUser } from '../types.ts';

export interface AuditLogEntry {
  id: number;
  tenant_id: number | null;
  user_id: number | null;
  username: string;
  role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  summary: string;
  ip_address: string;
  created_at: string;
}

export interface RecordAuditInput {
  tenantId?: number | null;
  user?: PublicUser | null;
  username?: string;
  role?: string;
  action: string;
  entityType?: string;
  entityId?: string | number | null;
  summary?: string;
  ipAddress?: string;
}

export function recordAudit(db: DatabaseSync, input: RecordAuditInput): void {
  try {
    db.prepare(
      `INSERT INTO audit_logs (
        tenant_id, user_id, username, role, action, entity_type, entity_id, summary, ip_address, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.tenantId ?? input.user?.tenant_id ?? null,
      input.user?.id ?? null,
      input.user?.username ?? input.username ?? '',
      input.user?.role ?? input.role ?? '',
      input.action,
      input.entityType ?? '',
      input.entityId !== undefined && input.entityId !== null ? String(input.entityId) : '',
      (input.summary ?? '').slice(0, 500),
      (input.ipAddress ?? '').slice(0, 100),
      new Date().toISOString()
    );
  } catch {
    // Audit logging must not crash business transactions
  }
}

export function listAuditLogs(
  db: DatabaseSync,
  actor: PublicUser,
  tenantId: number,
  filters: { action?: string; search?: string; limit?: number } = {}
): AuditLogEntry[] {
  const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500);
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (actor.role === 'super_admin') {
    clauses.push('(tenant_id = ? OR tenant_id IS NULL)');
    params.push(tenantId);
  } else {
    clauses.push('tenant_id = ?');
    params.push(tenantId);
  }

  if (filters.action) {
    clauses.push('action = ?');
    params.push(filters.action);
  }

  if (filters.search) {
    const q = `%${filters.search}%`;
    clauses.push(
      '(lower(username) LIKE lower(?) OR lower(action) LIKE lower(?) OR lower(summary) LIKE lower(?) OR lower(entity_type) LIKE lower(?))'
    );
    params.push(q, q, q, q);
  }

  return db
    .prepare(
      `SELECT * FROM audit_logs
       WHERE ${clauses.join(' AND ')}
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(...params, limit) as unknown as AuditLogEntry[];
}
