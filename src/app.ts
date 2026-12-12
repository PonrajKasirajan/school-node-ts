import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { resolveTenant } from './db.ts';
import { Router, readJsonBody, sendJson, serveStatic } from './http.ts';
import { registerApiRoutes } from './routes/api.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');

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

    try {
      if (url.pathname.startsWith('/api/')) {
        const matched = router.match(method, url.pathname);
        if (!matched) {
          sendJson(res, 404, { error: `Route not found: ${method} ${url.pathname}` });
          return;
        }

        const tenant = resolveTenant(db, {
          tenantIdHeader: req.headers['x-tenant-id']
            ? String(req.headers['x-tenant-id'])
            : undefined,
          tenantSlugHeader: req.headers['x-tenant-slug']
            ? String(req.headers['x-tenant-slug'])
            : undefined,
          queryTenant: url.searchParams.get('tenant') || undefined,
          hostHeader: host,
        });

        const needsBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
        const body = needsBody ? await readJsonBody(req) : {};

        await matched.handler({
          req,
          res,
          url,
          params: matched.params,
          body,
          tenant,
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
        message.includes('not found')
          ? 404
          : message.includes('already exists')
            ? 409
            : message.includes('Invalid') ||
                message.includes('required') ||
                message.includes('exceeds') ||
                message.includes('must be') ||
                message.includes('already') ||
                message.includes('empty') ||
                message.includes('Unsupported') ||
                message.includes('cannot') ||
                message.includes('Cannot')
              ? 400
              : 500;
      sendJson(res, status, { error: message });
    }
  };

  const server = createServer((req, res) => {
    void handler(req, res);
  });

  return { server, handler };
}
