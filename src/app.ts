import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { getTenantById, getTenantBySlug, resolveTenant } from './db.ts';
import {
  Router,
  applySecurityHeaders,
  readJsonBody,
  sendJson,
  serveStatic,
} from './http.ts';
import { registerApiRoutes } from './routes/api.ts';
import { extractSessionToken, getSessionUser } from './services/auth.ts';

function extractClientIp(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress ?? 'unknown';
}

function isSecureRequest(req: IncomingMessage): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');

const PUBLIC_API_ROUTES = new Set([
  'GET /api/health',
  'GET /api/auth/context',
  'GET /api/auth/me',
  'POST /api/auth/login',
  'POST /api/auth/demo',
  'POST /api/auth/logout',
]);

export function createApp(db: DatabaseSync): {
  server: Server;
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} {
  const router = new Router();
  registerApiRoutes(router, db);

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const host = req.headers.host ?? 'localhost';
    const url = new URL(req.url ?? '/', `http://${host}`);
    const clientIp = extractClientIp(req);
    const isSecure = isSecureRequest(req);
    applySecurityHeaders(res, isSecure);

    try {
      if (url.pathname.startsWith('/api/')) {
        const matched = router.match(method, url.pathname);
        if (!matched) {
          sendJson(res, 404, { error: `Route not found: ${method} ${url.pathname}` });
          return;
        }

        const sessionToken = extractSessionToken(
          req.headers.cookie,
          req.headers.authorization
        );
        const user = getSessionUser(db, sessionToken);
        const routeKey = `${method.toUpperCase()} ${url.pathname}`;

        if (!PUBLIC_API_ROUTES.has(routeKey) && !user) {
          sendJson(res, 401, { error: 'Authentication required. Please sign in.' });
          return;
        }

        const tenantIdHeader = req.headers['x-tenant-id']
          ? String(req.headers['x-tenant-id'])
          : undefined;
        const tenantSlugHeader = req.headers['x-tenant-slug']
          ? String(req.headers['x-tenant-slug'])
          : undefined;
        const queryTenant = url.searchParams.get('tenant') || undefined;

        let tenant = resolveTenant(db, {
          tenantIdHeader,
          tenantSlugHeader,
          queryTenant,
          hostHeader: host,
        });

        // Non-super-admin users are strictly locked to their assigned tenant
        if (user && user.role !== 'super_admin' && user.tenant_id) {
          if (tenantIdHeader && Number(tenantIdHeader) !== user.tenant_id) {
            sendJson(res, 403, {
              error: 'Forbidden: Only Super Admin can switch or access other school tenants',
            });
            return;
          }
          if (queryTenant || tenantSlugHeader) {
            const requested = getTenantBySlug(db, (queryTenant || tenantSlugHeader)!);
            if (requested && requested.id !== user.tenant_id) {
              sendJson(res, 403, {
                error: 'Forbidden: Only Super Admin can switch or access other school tenants',
              });
              return;
            }
          }
          tenant = getTenantById(db, user.tenant_id) ?? tenant;
        }

        const needsBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
        const body = needsBody ? await readJsonBody(req) : {};

        await matched.handler({
          req,
          res,
          url,
          params: matched.params,
          body,
          tenant,
          user,
          sessionToken,
          clientIp,
          isSecure,
        });
        return;
      }

      if (method === 'GET') {
        const served = await serveStatic(PUBLIC_DIR, url.pathname, res);
        if (served) return;

        // SPA fallback
        const fallback = await serveStatic(PUBLIC_DIR, '/index.html', res);
        if (fallback) return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal server error';
      const status =
        message.startsWith('Too many')
          ? 429
          : message.startsWith('Forbidden')
            ? 403
            : message.includes('Invalid username') ||
                message.includes('deactivated') ||
                message.includes('Authentication required') ||
                message.includes('Current password is incorrect')
              ? 401
              : message.includes('not found')
                ? 404
                : message.includes('already exists')
                  ? 409
                  : message.includes('Invalid') ||
                      message.includes('Unsafe') ||
                      message.includes('required') ||
                      message.includes('exceeds') ||
                      message.includes('must be') ||
                      message.includes('must contain') ||
                      message.includes('already') ||
                      message.includes('empty') ||
                      message.includes('Unsupported') ||
                      message.includes('cannot') ||
                      message.includes('Cannot') ||
                      message.includes('too large')
                    ? 400
                    : 500;
      if (status === 500) {
        console.error('[SchoolDesk Error]', err);
      }
      const safeMessage =
        status === 500 && process.env.NODE_ENV === 'production'
          ? 'Internal server error'
          : message;
      sendJson(res, status, { error: safeMessage });
    }
  };

  const server = createServer((req, res) => {
    void handler(req, res);
  });

  return { server, handler };
}
