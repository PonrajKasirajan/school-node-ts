import { DatabaseSync } from 'node:sqlite';
import { getTenantById, sanitizeSafeUrl, seedTenantDefaultSettings } from '../db.ts';
import type { CreateTenantInput, Tenant, UpdateTenantInput } from '../types.ts';

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function listTenants(db: DatabaseSync): Tenant[] {
  return db.prepare('SELECT * FROM tenants ORDER BY id ASC').all() as unknown as Tenant[];
}

export function createTenant(db: DatabaseSync, input: CreateTenantInput): Tenant {
  const name = input.name?.trim();
  if (!name) {
    throw new Error('School name is required');
  }
  const rawSlug = input.slug?.trim() || name;
  const slug = slugify(rawSlug);
  if (!slug) {
    throw new Error('Valid tenant slug is required');
  }

  const existing = db
    .prepare('SELECT id FROM tenants WHERE lower(slug) = lower(?)')
    .get(slug) as { id: number } | undefined;
  if (existing) {
    throw new Error(`Tenant slug "${slug}" already exists`);
  }

  const safeLogo = sanitizeSafeUrl(input.logo_url, { allowDataImage: true });
  const safeEmblem = sanitizeSafeUrl(input.emblem_url, { allowDataImage: true });
  const safeWebsite = sanitizeSafeUrl(input.website);

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO tenants (
        slug, name, tagline, academic_year, currency_symbol, logo_url, emblem_url,
        address, phone, email, website, primary_color, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      slug,
      name,
      input.tagline?.trim() ?? '',
      input.academic_year?.trim() || '2026-2027',
      input.currency_symbol?.trim() || '₹',
      safeLogo,
      safeEmblem,
      input.address?.trim() ?? '',
      input.phone?.trim() ?? '',
      input.email?.trim() ?? '',
      safeWebsite,
      input.primary_color?.trim() || '#2563eb',
      now
    );

  const tenant = getTenantById(db, Number(info.lastInsertRowid))!;
  seedTenantDefaultSettings(db, tenant);

  if (input.seedDefaultFeeStructures !== false) {
    const insertFs = db.prepare(
      'INSERT OR IGNORE INTO fee_structures (tenant_id, grade, title, amount, frequency, is_mandatory) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const starter: Array<[string, string, number, string, number]> = [
      ['Nursery', 'Admission Fee', 5000, 'one_time', 1],
      ['Nursery', 'Tuition Fee - Term 1', 12000, 'quarterly', 1],
      ['KG', 'Admission Fee', 5000, 'one_time', 1],
      ['KG', 'Tuition Fee - Term 1', 13000, 'quarterly', 1],
      ['Grade 1', 'Admission Fee', 7500, 'one_time', 1],
      ['Grade 1', 'Tuition Fee - Term 1', 15000, 'quarterly', 1],
    ];
    for (const row of starter) {
      insertFs.run(tenant.id, ...row);
    }
  }

  return tenant;
}

export function updateTenant(
  db: DatabaseSync,
  id: number,
  input: UpdateTenantInput
): Tenant {
  const existing = getTenantById(db, id);
  if (!existing) {
    throw new Error('Tenant not found');
  }

  const nextName = input.name?.trim() || existing.name;
  const nextAcademicYear = input.academic_year?.trim() || existing.academic_year;
  const nextCurrency = input.currency_symbol?.trim() || existing.currency_symbol;
  const nextLogo =
    input.logo_url !== undefined
      ? sanitizeSafeUrl(input.logo_url, { allowDataImage: true })
      : existing.logo_url;
  const nextEmblem =
    input.emblem_url !== undefined
      ? sanitizeSafeUrl(input.emblem_url, { allowDataImage: true })
      : (existing.emblem_url ?? '');
  const nextAddress = input.address !== undefined ? input.address.trim() : existing.address;
  const nextPhone = input.phone !== undefined ? input.phone.trim() : existing.phone;
  const nextEmail = input.email !== undefined ? input.email.trim() : existing.email;
  const nextWebsite =
    input.website !== undefined ? sanitizeSafeUrl(input.website) : existing.website;
  const nextColor = input.primary_color?.trim() || existing.primary_color;
  const nextTagline = input.tagline !== undefined ? input.tagline.trim() : existing.tagline;

  db.prepare(
    `UPDATE tenants
     SET name = ?, tagline = ?, academic_year = ?, currency_symbol = ?, logo_url = ?, emblem_url = ?,
         address = ?, phone = ?, email = ?, website = ?, primary_color = ?
     WHERE id = ?`
  ).run(
    nextName,
    nextTagline,
    nextAcademicYear,
    nextCurrency,
    nextLogo,
    nextEmblem,
    nextAddress,
    nextPhone,
    nextEmail,
    nextWebsite,
    nextColor,
    id
  );

  // Sync mirrored keys in settings
  const upsert = db.prepare(
    'INSERT INTO settings (tenant_id, key, value) VALUES (?, ?, ?) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value'
  );
  const syncPairs: Array<[string, string]> = [
    ['school_name', nextName],
    ['academic_year', nextAcademicYear],
    ['currency_symbol', nextCurrency],
    ['logo_url', nextLogo],
    ['emblem_url', nextEmblem],
    ['school_address', nextAddress],
    ['school_phone', nextPhone],
    ['school_email', nextEmail],
    ['school_website', nextWebsite],
    ['primary_color', nextColor],
  ];
  for (const [k, v] of syncPairs) {
    upsert.run(id, k, v);
  }

  return getTenantById(db, id)!;
}
