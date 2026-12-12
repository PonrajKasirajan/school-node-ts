import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import type { PublicUser, Tenant } from './types.ts';

export interface HttpContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  body: Record<string, unknown>;
  tenant: Tenant;
  user: PublicUser | null;
  sessionToken: string;
}

export type RouteHandler = (ctx: HttpContext) => Promise<void> | void;

interface RouteEntry {
  method: string;
  segments: string[];
  handler: RouteHandler;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export class Router {
  private routes: RouteEntry[] = [];

  add(method: string, path: string, handler: RouteHandler): void {
    const segments = path.split('/').filter(Boolean);
    this.routes.push({ method: method.toUpperCase(), segments, handler });
  }

  match(
    method: string,
    pathname: string
  ): { handler: RouteHandler; params: Record<string, string> } | null {
    const targetSegments = pathname.split('/').filter(Boolean);
    const upper = method.toUpperCase();

    for (const route of this.routes) {
      if (route.method !== upper) continue;
      if (route.segments.length !== targetSegments.length) continue;

      const params: Record<string, string> = {};
      let matched = true;

      for (let i = 0; i < route.segments.length; i++) {
        const pattern = route.segments[i];
        const actual = targetSegments[i];
        if (pattern.startsWith(':')) {
          params[pattern.slice(1)] = decodeURIComponent(actual);
        } else if (pattern !== actual) {
          matched = false;
          break;
        }
      }

      if (matched) {
        return { handler: route.handler, params };
      }
    }
    return null;
  }
}

export async function readJsonBody(
  req: IncomingMessage
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  const maxBytes = 1024 * 1024; // 1 MB limit

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    throw new Error('Invalid JSON body');
  }
}

export function sendJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown
): void {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

export function sendCsv(
  res: ServerResponse,
  filename: string,
  csv: string
): void {
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
  });
  res.end(csv);
}

export async function serveStatic(
  publicDir: string,
  pathname: string,
  res: ServerResponse
): Promise<boolean> {
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const safePath = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = join(publicDir, safePath);

  if (!fullPath.startsWith(publicDir)) {
    return false;
  }

  try {
    const content = await readFile(fullPath);
    const ext = extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}
