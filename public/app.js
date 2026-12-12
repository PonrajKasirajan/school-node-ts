const ROLE_LABELS = {
  super_admin: 'Super Admin',
  admin: 'School Admin',
  chairman: 'Chairman',
  principal: 'Principal',
  teacher: 'Teacher',
  staff: 'Office Staff',
};

const state = {
  user: null,
  permissions: [],
  authContext: null,
  tenants: [],
  activeTenantId: null,
  activeTenantSlug: '',
  settings: {
    school_name: 'Greenfield Public School',
    academic_year: '2026-2027',
    currency_symbol: '₹',
    logo_url: '',
    school_address: '',
    school_phone: '',
    school_email: '',
    school_website: '',
    primary_color: '#2563eb',
    whatsapp_mode: 'mock',
    email_mode: 'mock',
  },
  admissions: [],
  batches: [],
  hrStaff: [],
  exams: [],
  activeExamId: null,
  invoices: [],
  payments: [],
  structures: [],
  staffUsers: [],
  whatsappMessages: [],
  activeView: 'dashboard',
  activeAdmTab: 'active',
  activeAttTab: 'daily',
  activeAcadTab: 'timetable',
  activeStaffTab: 'directory',
  activeFeeTab: 'invoices',
  activeReportTab: 'summary',
  lookupApplicationNo: '',
  lookupResult: null,
};

function hasPerm(perm) {
  return Array.isArray(state.permissions) && state.permissions.includes(perm);
}

const GRADES = [
  'Nursery', 'KG', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4',
  'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9', 'Grade 10',
  'Grade 11', 'Grade 12',
];

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtMoney(amount) {
  const num = Number(amount || 0);
  return `${state.settings.currency_symbol}${num.toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  })}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  return String(iso).slice(0, 10);
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function safeHref(url) {
  const s = String(url ?? '').trim();
  if (!s) return '';
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  try {
    const parsed = new URL(s, window.location.origin);
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
      return s;
    }
  } catch {
    return '';
  }
  return '';
}

function toast(msg, type = 'info', actionLink = '', actionLabel = 'Open in WhatsApp →') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);

  const safeLink = safeHref(actionLink);
  if (safeLink) {
    const link = document.createElement('a');
    link.href = safeLink;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = ` ${actionLabel}`;
    link.style.color = '#ffffff';
    link.style.fontWeight = '700';
    link.style.marginLeft = '8px';
    link.style.textDecoration = 'underline';
    el.appendChild(link);
  }

  container.appendChild(el);
  setTimeout(() => el.remove(), safeLink ? 7500 : 3600);
}

async function api(path, options = {}) {
  const sendTenantHeader =
    state.activeTenantId && (!state.user || state.user.role === 'super_admin' || Number(state.activeTenantId) === Number(state.user.tenant_id));
  const tenantHeaders = sendTenantHeader
    ? { 'X-Tenant-ID': String(state.activeTenantId) }
    : {};
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...tenantHeaders,
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    state.user = null;
    state.permissions = [];
    showLoginScreen();
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showLoginScreen() {
  const loginEl = document.getElementById('login-screen');
  const shellEl = document.getElementById('app-shell');
  if (loginEl) loginEl.style.display = 'grid';
  if (shellEl) shellEl.style.display = 'none';
}

function showAppShell() {
  const loginEl = document.getElementById('login-screen');
  const shellEl = document.getElementById('app-shell');
  if (loginEl) loginEl.style.display = 'none';
  if (shellEl) shellEl.style.display = 'flex';
}

function applyLoginBrand(tenant) {
  if (!tenant) return;
  const nameEl = document.getElementById('login-school-name');
  const tagEl = document.getElementById('login-school-tagline');
  const addrEl = document.getElementById('login-school-address');
  const imgEl = document.getElementById('login-logo-img');
  const fbEl = document.getElementById('login-logo-fallback');
  const embEl = document.getElementById('login-emblem-img');
  if (nameEl) nameEl.textContent = tenant.name || 'SchoolDesk';
  if (tagEl) tagEl.textContent = `School Management Portal · AY ${tenant.academic_year || '2026-2027'}`;
  if (addrEl) addrEl.textContent = tenant.address || '';
  if (tenant.logo_url && imgEl && fbEl) {
    imgEl.src = tenant.logo_url;
    imgEl.style.display = 'block';
    fbEl.style.display = 'none';
  } else if (imgEl && fbEl) {
    imgEl.style.display = 'none';
    fbEl.style.display = 'grid';
    fbEl.textContent = (tenant.name || 'SD')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || 'SD';
  }
  if (embEl) {
    if (tenant.emblem_url) {
      embEl.src = tenant.emblem_url;
      embEl.style.display = 'block';
    } else {
      embEl.style.display = 'none';
    }
  }
}

async function loadAuthContext() {
  const urlParams = new URLSearchParams(window.location.search);
  const urlTenant = urlParams.get('tenant');
  const query = urlTenant ? `?tenant=${encodeURIComponent(urlTenant)}` : '';
  const ctx = await api(`/api/auth/context${query}`);
  state.authContext = ctx;
  applyLoginBrand(ctx.tenant);

  const addrEl = document.getElementById('login-school-address');
  if (addrEl && ctx.tenant) {
    const details = [ctx.tenant.address, ctx.tenant.phone ? `Tel: ${ctx.tenant.phone}` : '']
      .filter(Boolean)
      .join(' · ');
    addrEl.textContent = details;
  }

  const sandboxBox = document.getElementById('demo-sandbox-box');
  if (sandboxBox) {
    sandboxBox.style.display = ctx.demo_sandbox_enabled !== false ? 'block' : 'none';
  }

  const demoBox = document.getElementById('login-demo-box');
  const demoWrap = document.getElementById('demo-role-buttons');
  if (demoBox && demoWrap) {
    if (ctx.demo_login_enabled && Array.isArray(ctx.demo_usernames)) {
      demoBox.style.display = 'block';
      demoWrap.innerHTML = ctx.demo_usernames
        .map(
          (acc) => `
          <button type="button" class="demo-role-btn" data-demo-user="${esc(acc.username)}">
            <span>${esc(ROLE_LABELS[acc.role] || acc.role)}</span>
            <code>${esc(acc.username)}</code>
          </button>`
        )
        .join('');
      demoWrap.querySelectorAll('.demo-role-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.getElementById('login-username').value = btn.dataset.demoUser;
          document.getElementById('login-password').focus();
        });
      });
    } else {
      demoBox.style.display = 'none';
      demoWrap.innerHTML = '';
    }
  }
}

async function launchDemoSandbox(role) {
  const errEl = document.getElementById('login-error');
  if (errEl) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  }
  try {
    const res = await api('/api/auth/demo', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
    await handleAuthSuccess(res);
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    } else {
      toast(err.message, 'error');
    }
  }
}

function applyRoleUI() {
  const user = state.user;
  if (!user) return;
  const isSuperAdmin = user.role === 'super_admin';

  const nameEl = document.getElementById('sidebar-user-name');
  const roleEl = document.getElementById('sidebar-user-role');
  if (nameEl) nameEl.textContent = user.full_name;
  if (roleEl) roleEl.textContent = ROLE_LABELS[user.role] || user.role;

  const tenantBox = document.getElementById('tenant-box');
  if (tenantBox) {
    tenantBox.style.display = isSuperAdmin ? 'block' : 'none';
  }

  const toggleEl = (selector, visible) => {
    document.querySelectorAll(selector).forEach((el) => {
      el.style.display = visible ? '' : 'none';
    });
  };

  toggleEl('.nav-item[data-view="attendance"]', hasPerm('attendance:read'));
  toggleEl('.nav-item[data-view="exams"]', hasPerm('exams:read'));
  toggleEl('.nav-item[data-view="academics"]', hasPerm('exams:read'));
  toggleEl('#new-tt-slot-btn, #new-hw-btn', hasPerm('exams:write'));
  toggleEl('#new-notice-btn', hasPerm('admissions:write') || hasPerm('exams:write'));
  toggleEl('.nav-item[data-view="fees"]', hasPerm('fees:read'));
  toggleEl('.nav-item[data-view="staff"]', hasPerm('staff:read') || hasPerm('users:manage'));
  toggleEl('.nav-item[data-view="settings"]', hasPerm('settings:manage'));

  toggleEl('#quick-admission-btn, #adm-new-btn, #adm-import-btn, #adm-promote-btn', hasPerm('admissions:write'));
  toggleEl('#att-save-btn, #att-mark-all-btn', hasPerm('attendance:write'));
  toggleEl('#new-exam-btn, #save-marks-btn', hasPerm('exams:write'));
  toggleEl('[data-staff-tab="accounts"]', hasPerm('users:manage'));
  toggleEl('[data-staff-tab="directory"], [data-staff-tab="left"], [data-staff-tab="attendance"]', hasPerm('staff:read'));
  toggleEl('#new-hr-staff-btn, #staff-att-save-btn', hasPerm('staff:write'));
  toggleEl('[data-fee-tab="structures"]', hasPerm('fees:structure'));
  toggleEl('#new-invoice-btn', hasPerm('fees:collect'));
  toggleEl('#remind-all-btn, #remind-all-email-btn', hasPerm('comm:send') && hasPerm('fees:read'));
  toggleEl('[data-rep-tab="fees"], [data-rep-tab="defaulters"]', hasPerm('reports:financial'));
  toggleEl('[data-rep-tab="audit"]', hasPerm('audit:read'));

  if (!hasPerm('staff:read') && hasPerm('users:manage')) {
    state.activeStaffTab = 'accounts';
  }

  if (!hasPerm('reports:financial') && (state.activeReportTab === 'fees' || state.activeReportTab === 'defaulters')) {
    state.activeReportTab = 'summary';
  }
  if (!hasPerm('audit:read') && state.activeReportTab === 'audit') {
    state.activeReportTab = 'summary';
  }
  if (!hasPerm('fees:structure') && state.activeFeeTab === 'structures') {
    state.activeFeeTab = 'invoices';
  }
}

async function handleAuthSuccess(authData) {
  state.user = authData.user;
  state.permissions = authData.permissions || [];
  if (authData.user.role !== 'super_admin') {
    state.activeTenantId = authData.user.tenant_id;
    state.activeTenantSlug = authData.tenant?.slug || '';
    localStorage.removeItem(`schooldesk_tenant_${window.location.host}`);
  } else if (authData.tenant) {
    state.activeTenantId = authData.tenant.id;
    state.activeTenantSlug = authData.tenant.slug;
  }

  showAppShell();
  applyRoleUI();
  await loadTenants();
  await loadSettings();

  const allowedViews = ['dashboard', 'admissions', 'whatsapp', 'email', 'reports'];
  if (hasPerm('attendance:read')) allowedViews.push('attendance');
  if (hasPerm('exams:read')) {
    allowedViews.push('exams');
    allowedViews.push('academics');
  }
  if (hasPerm('fees:read')) allowedViews.push('fees');
  if (hasPerm('staff:read') || hasPerm('users:manage')) allowedViews.push('staff');
  if (hasPerm('settings:manage')) allowedViews.push('settings');

  const targetView = allowedViews.includes(state.activeView) ? state.activeView : 'dashboard';
  await switchView(targetView);
}

async function performLogout() {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    // Ignore logout network error
  }
  state.user = null;
  state.permissions = [];
  state.activeView = 'dashboard';
  closeModal();
  const errEl = document.getElementById('login-error');
  if (errEl) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  }
  showLoginScreen();
  await loadAuthContext();
}

function openChangePasswordModal() {
  openModal(
    'Change My Password',
    `<form id="change-pw-form" class="stack-form">
      <p class="muted" style="margin:0;">Signed in as <strong>${esc(state.user?.username || '')}</strong>. Changing your password will sign out any other active browser sessions.</p>
      <div class="form-row">
        <label>Current Password *</label>
        <input type="password" name="current_password" class="input" required autocomplete="current-password" />
      </div>
      <div class="form-row">
        <label>New Password * (min 8 chars, include letters &amp; numbers)</label>
        <input type="password" name="new_password" class="input" minlength="8" required autocomplete="new-password" />
      </div>
      <div class="form-row">
        <label>Confirm New Password *</label>
        <input type="password" name="confirm_password" class="input" minlength="8" required autocomplete="new-password" />
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Update Password</button>
      </div>
    </form>`
  );

  document.getElementById('change-pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const currentPassword = String(fd.get('current_password') || '');
    const newPassword = String(fd.get('new_password') || '');
    const confirmPassword = String(fd.get('confirm_password') || '');
    if (newPassword !== confirmPassword) {
      toast('New password and confirmation do not match', 'error');
      return;
    }
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
      });
      closeModal();
      toast('Password updated and other sessions revoked', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function readImageAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve('');
    if (file.size > 512 * 1024) {
      return reject(new Error('Image file must be under 500 KB'));
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });
}

function getSchoolInitials(name) {
  return (
    String(name || 'SD')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || 'SD'
  );
}

function makePresetBrandSvg(kind, color, initials) {
  const c = /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#2563eb';
  const txt = esc(initials || 'SD');
  let svg = '';
  if (kind === 'logo-badge') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${c}"/><circle cx="32" cy="22" r="10" fill="#ffffff" opacity="0.22"/><text x="32" y="40" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" font-weight="700" fill="#ffffff">${txt}</text></svg>`;
  } else if (kind === 'logo-circle') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="${c}"/><circle cx="32" cy="32" r="24" fill="none" stroke="#ffffff" stroke-opacity="0.45" stroke-width="2"/><text x="32" y="39" text-anchor="middle" font-family="Georgia,serif" font-size="20" font-weight="700" fill="#ffffff">${txt}</text></svg>`;
  } else if (kind === 'logo-book') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${c}"/><path d="M16 20c6-2 12-1 16 3 4-4 10-5 16-3v24c-6-2-12-1-16 3-4-4-10-5-16-3V20z" fill="none" stroke="#ffffff" stroke-width="2.8" stroke-linejoin="round"/><line x1="32" y1="23" x2="32" y2="47" stroke="#ffffff" stroke-width="2.4"/></svg>`;
  } else if (kind === 'emblem-shield') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 4L56 13v17c0 15.5-10.2 26.8-24 30C18.2 56.8 8 45.5 8 30V13L32 4z" fill="${c}" stroke="#f8fafc" stroke-width="2"/><path d="M32 10l18 7v12.5c0 11.8-7.6 20.5-18 23.2-10.4-2.7-18-11.4-18-23.2V17l18-7z" fill="none" stroke="#ffffff" stroke-opacity="0.45" stroke-width="1.5"/><text x="32" y="39" text-anchor="middle" font-family="Georgia,serif" font-size="16" font-weight="700" fill="#ffffff">${txt}</text></svg>`;
  } else if (kind === 'emblem-crest') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#ffffff" stroke="${c}" stroke-width="4"/><circle cx="32" cy="32" r="21" fill="${c}"/><path d="M21 26l11-6 11 6v10c0 7-4.5 12.2-11 14-6.5-1.8-11-7-11-14V26z" fill="none" stroke="#ffffff" stroke-width="1.8"/><text x="32" y="38" text-anchor="middle" font-family="Georgia,serif" font-size="13" font-weight="700" fill="#ffffff">${txt}</text></svg>`;
  } else if (kind === 'emblem-torch') {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 5l22 8v16c0 14-9.5 24.5-22 28C19.5 53.5 10 43 10 29V13l22-8z" fill="${c}"/><path d="M32 14c3.5 3.5 3.5 8 0 11-3.5-3-3.5-7.5 0-11z" fill="#fde047"/><rect x="29.5" y="26" width="5" height="15" rx="2" fill="#ffffff"/><path d="M21 43c3.5-2 7.5-2 11 0 3.5-2 7.5-2 11 0" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/></svg>`;
  } else {
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="27" fill="${c}"/><circle cx="32" cy="32" r="22" fill="none" stroke="#fde68a" stroke-width="2" stroke-dasharray="3 2"/><polygon points="32,14 36,24 47,24 38,31 41,42 32,35 23,42 26,31 17,24 28,24" fill="#ffffff"/></svg>`;
  }
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function updateBrandPreview(previewId, emptyId, url) {
  const img = document.getElementById(previewId);
  const empty = document.getElementById(emptyId);
  const val = (url || '').trim();
  if (img) {
    if (val) {
      img.src = val;
      img.style.display = 'block';
    } else {
      img.removeAttribute('src');
      img.style.display = 'none';
    }
  }
  if (empty) {
    empty.style.display = val ? 'none' : 'block';
  }
}

function renderSettingsBrandPresets() {
  const name = document.getElementById('set-school-name')?.value || state.settings.school_name || 'SD';
  const color = document.getElementById('set-primary-color')?.value || state.settings.primary_color || '#2563eb';
  const initials = getSchoolInitials(name);

  const logoWrap = document.getElementById('logo-preset-wrap');
  if (logoWrap) {
    const logos = [
      ['logo-badge', 'Rounded Badge'],
      ['logo-circle', 'Classic Circle'],
      ['logo-book', 'Open Book'],
    ];
    logoWrap.innerHTML = logos
      .map(([kind, label]) => {
        const uri = makePresetBrandSvg(kind, color, initials);
        return `<button type="button" class="preset-chip" data-preset-target="logo" data-preset-kind="${kind}"><img src="${esc(uri)}" alt="" /><span>${esc(label)}</span></button>`;
      })
      .join('');
    logoWrap.querySelectorAll('[data-preset-target="logo"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uri = makePresetBrandSvg(btn.dataset.presetKind, color, initials);
        document.getElementById('set-logo-url').value = uri;
        updateBrandPreview('set-logo-preview', 'set-logo-empty', uri);
      });
    });
  }

  const embWrap = document.getElementById('emblem-preset-wrap');
  if (embWrap) {
    const emblems = [
      ['emblem-shield', 'Royal Shield'],
      ['emblem-crest', 'Seal Crest'],
      ['emblem-torch', 'Torch & Book'],
      ['emblem-star', 'Merit Star'],
    ];
    embWrap.innerHTML = emblems
      .map(([kind, label]) => {
        const uri = makePresetBrandSvg(kind, color, initials);
        return `<button type="button" class="preset-chip" data-preset-target="emblem" data-preset-kind="${kind}"><img src="${esc(uri)}" alt="" /><span>${esc(label)}</span></button>`;
      })
      .join('');
    embWrap.querySelectorAll('[data-preset-target="emblem"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uri = makePresetBrandSvg(btn.dataset.presetKind, color, initials);
        document.getElementById('set-emblem-url').value = uri;
        updateBrandPreview('set-emblem-preview', 'set-emblem-empty', uri);
      });
    });
  }
}

function schoolSignatureText() {
  const s = state.settings;
  const lines = [s.school_name];
  if (s.school_address) lines.push(s.school_address);
  const parts = [];
  if (s.school_phone) parts.push(`Tel: ${s.school_phone}`);
  if (s.school_email) parts.push(s.school_email);
  if (s.school_website) parts.push(s.school_website);
  if (parts.length) lines.push(parts.join(' | '));
  return lines.join('\n');
}

function openModal(title, htmlContent) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = htmlContent;
  document.getElementById('modal-backdrop').classList.add('open');
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.remove('open');
}

function populateGradeSelects() {
  const ids = [
    'adm-filter-grade',
    'inv-filter-grade',
    'rep-grade',
    'wa-bc-grade',
    'email-bc-grade',
    'fs-grade',
    'att-grade',
    'att-sum-grade',
    'exam-filter-grade',
    'tt-grade-select',
    'hw-grade-filter',
  ];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (!el) continue;
    const current = el.value;
    if (id === 'fs-grade') {
      el.innerHTML = '<option value="">Select Class / Grade</option>';
    } else if (id === 'wa-bc-grade' || id === 'email-bc-grade' || id === 'att-grade' || id === 'tt-grade-select') {
      el.innerHTML = '';
    } else {
      el.innerHTML = '<option value="">All Grades</option>';
    }
    for (const g of GRADES) {
      el.innerHTML += `<option value="${esc(g)}">${esc(g)}</option>`;
    }
    if (current) el.value = current;
  }
}

const VIEW_META = {
  dashboard: ['Dashboard', 'Executive overview of admissions, attendance, fees, notices, and communication'],
  admissions: ['Students & TC', 'Manage active admissions, academic batches, promotions, and left students / TC register'],
  attendance: ['Student Attendance', 'Daily class roll call, absentee WhatsApp/Email alerts, and attendance reports'],
  exams: ['Exams & Results', 'Schedule exams, enter marks, and print student progress report cards'],
  academics: ['Timetable, Homework & Notices', 'Weekly class timetable, daily student homework, and campus circular board'],
  fees: ['Fees & Payments', 'Manage grade fee structures, invoices, receipts, and reminders'],
  whatsapp: ['WhatsApp Hub', 'Send individual messages, broadcasts, and view WhatsApp logs'],
  email: ['Email Hub', 'Send individual emails, broadcasts, and view email communication logs'],
  staff: ['Staff & HR', 'Active staff directory, Left staff relieving register, staff attendance, and login roles'],
  reports: ['All Reports', 'Admissions, attendance, fees, defaulters, WhatsApp, email, and security audit reports'],
  settings: ['Settings', 'Configure school details, WhatsApp delivery, SMTP email, and backups'],
};

async function switchView(view) {
  state.activeView = view;
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === view);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${view}`);
  });
  const [title, subtitle] = VIEW_META[view] || ['SchoolDesk', ''];
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-subtitle').textContent = subtitle;
  document.getElementById('sidebar').classList.remove('open');

  if (view === 'dashboard') await loadDashboard();
  else if (view === 'admissions') await loadAdmissions();
  else if (view === 'attendance') await loadAttendanceView();
  else if (view === 'exams') await loadExamsView();
  else if (view === 'academics') await loadAcademicsView();
  else if (view === 'fees') await loadFeesView();
  else if (view === 'whatsapp') await loadWhatsAppView();
  else if (view === 'email') await loadEmailView();
  else if (view === 'reports') await loadReportsView();
  else if (view === 'staff') await loadStaffView();
  else if (view === 'settings') await loadSettingsView();
}

function applyBrandUI(settings) {
  document.getElementById('sidebar-school-name').textContent = settings.school_name;
  document.getElementById('sidebar-academic-year').textContent = `AY ${settings.academic_year}`;
  const addrEl = document.getElementById('sidebar-school-address');
  if (addrEl) {
    addrEl.textContent = settings.school_address || '';
  }

  const logoImg = document.getElementById('sidebar-logo-img');
  const logoFallback = document.getElementById('sidebar-logo-fallback');
  const sideEmblem = document.getElementById('sidebar-emblem-img');
  if (settings.logo_url) {
    logoImg.src = settings.logo_url;
    logoImg.style.display = 'block';
    logoFallback.style.display = 'none';
  } else {
    logoImg.style.display = 'none';
    logoFallback.style.display = 'grid';
    logoFallback.textContent = getSchoolInitials(settings.school_name);
  }
  if (sideEmblem) {
    if (settings.emblem_url) {
      sideEmblem.src = settings.emblem_url;
      sideEmblem.style.display = 'block';
    } else {
      sideEmblem.style.display = 'none';
    }
  }

  if (settings.primary_color) {
    document.documentElement.style.setProperty('--primary', settings.primary_color);
    document.documentElement.style.setProperty('--sidebar-active', settings.primary_color);
  }

  const letterhead = document.getElementById('report-letterhead');
  if (letterhead) {
    const contactLine = [
      settings.school_phone ? `Tel: ${esc(settings.school_phone)}` : '',
      settings.school_email ? esc(settings.school_email) : '',
      settings.school_website ? esc(settings.school_website) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    letterhead.innerHTML = `
      ${
        settings.logo_url
          ? `<img src="${esc(settings.logo_url)}" alt="${esc(settings.school_name)}" />`
          : ''
      }
      <div style="flex:1; min-width:0;">
        <strong style="font-size:17px;">${esc(settings.school_name)}</strong>
        <span class="muted" style="margin-left:8px;">AY ${esc(settings.academic_year)}</span>
        ${settings.school_address ? `<div class="muted">${esc(settings.school_address)}</div>` : ''}
        ${contactLine ? `<div class="muted">${contactLine}</div>` : ''}
      </div>
      ${
        settings.emblem_url
          ? `<img src="${esc(settings.emblem_url)}" alt="School Emblem" style="width:48px;height:48px;object-fit:contain;border:none;border-radius:8px;margin-left:auto;" />`
          : ''
      }
    `;
  }

  document.getElementById('wa-mode-pill').textContent =
    settings.whatsapp_mode === 'cloud_api'
      ? 'WhatsApp: Meta Cloud API'
      : 'WhatsApp: Mock Sandbox';
  const emailPill = document.getElementById('email-mode-pill');
  if (emailPill) {
    emailPill.textContent =
      settings.email_mode === 'smtp' ? 'Email: SMTP Live' : 'Email: Mock Sandbox';
  }
}

async function loadTenants() {
  const isSuperAdmin = state.user?.role === 'super_admin';
  const urlParams = new URLSearchParams(window.location.search);
  const urlTenant = isSuperAdmin ? urlParams.get('tenant') : null;
  const savedKey = `schooldesk_tenant_${window.location.host}`;
  const savedTenantId = isSuperAdmin && !urlTenant ? localStorage.getItem(savedKey) : null;

  const query = urlTenant ? `?tenant=${encodeURIComponent(urlTenant)}` : '';
  const data = await api(`/api/tenants${query}`, {
    headers: savedTenantId ? { 'X-Tenant-ID': savedTenantId } : {},
  });

  state.tenants = data.tenants;
  const active = data.active_tenant || data.tenants[0];
  if (active) {
    state.activeTenantId = active.id;
    state.activeTenantSlug = active.slug;
    if (isSuperAdmin) {
      localStorage.setItem(savedKey, String(active.id));
    }
  }

  const sel = document.getElementById('tenant-switcher');
  if (sel) {
    sel.innerHTML = state.tenants
      .map(
        (t) =>
          `<option value="${t.id}" ${t.id === state.activeTenantId ? 'selected' : ''}>${esc(t.name)}</option>`
      )
      .join('');
  }
}

async function loadSettings() {
  const { settings, tenant } = await api('/api/settings');
  state.settings = settings;
  if (tenant) {
    state.activeTenantId = tenant.id;
    state.activeTenantSlug = tenant.slug;
  }
  applyBrandUI(settings);
}

function openNewTenantModal() {
  openModal(
    'Add New School Tenant',
    `<form id="new-tenant-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>School Name *</label>
          <input type="text" name="name" class="input" placeholder="e.g. Little Angels Academy" required />
        </div>
        <div class="form-row">
          <label>URL Slug (optional)</label>
          <input type="text" name="slug" class="input" placeholder="e.g. little-angels" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Academic Year</label>
          <input type="text" name="academic_year" class="input" value="2026-2027" />
        </div>
        <div class="form-row">
          <label>Currency Symbol</label>
          <input type="text" name="currency_symbol" class="input" value="₹" maxlength="4" />
        </div>
      </div>
      <div class="form-row">
        <label>School Address</label>
        <textarea name="address" class="input" rows="2" placeholder="Full campus address"></textarea>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Phone</label>
          <input type="text" name="phone" class="input" placeholder="+91 ..." />
        </div>
        <div class="form-row">
          <label>Email</label>
          <input type="email" name="email" class="input" placeholder="office@school.edu" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Tagline / Motto</label>
          <input type="text" name="tagline" class="input" placeholder="e.g. Excellence in Education" />
        </div>
        <div class="form-row">
          <label>Brand Color</label>
          <input type="color" name="primary_color" class="input" value="#2563eb" style="height:36px; padding:2px 6px;" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>School Logo URL</label>
          <input type="text" name="logo_url" id="nt-logo-url" class="input" placeholder="https://... or upload below" />
          <input type="file" id="nt-logo-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" class="input" />
        </div>
        <div class="form-row">
          <label>School Emblem / Crest URL</label>
          <input type="text" name="emblem_url" id="nt-emblem-url" class="input" placeholder="https://... or upload below" />
          <input type="file" id="nt-emblem-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" class="input" />
        </div>
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Create School Tenant</button>
      </div>
    </form>`
  );

  document.getElementById('nt-logo-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      document.getElementById('nt-logo-url').value = await readImageAsDataUrl(file);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('nt-emblem-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      document.getElementById('nt-emblem-url').value = await readImageAsDataUrl(file);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('new-tenant-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/tenants', {
        method: 'POST',
        body: JSON.stringify({
          name: fd.get('name'),
          slug: fd.get('slug'),
          tagline: fd.get('tagline'),
          academic_year: fd.get('academic_year'),
          currency_symbol: fd.get('currency_symbol'),
          address: fd.get('address'),
          phone: fd.get('phone'),
          email: fd.get('email'),
          logo_url: fd.get('logo_url'),
          emblem_url: fd.get('emblem_url'),
          primary_color: fd.get('primary_color'),
        }),
      });
      closeModal();
      state.activeTenantId = res.tenant.id;
      state.activeTenantSlug = res.tenant.slug;
      localStorage.setItem(`schooldesk_tenant_${window.location.host}`, String(res.tenant.id));
      clearFeeLookup();
      await loadTenants();
      await loadSettings();
      await switchView(state.activeView);
      toast(`Switched to new tenant: ${res.tenant.name}`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function openEditTenantModal() {
  const t = state.tenants.find((x) => Number(x.id) === Number(state.activeTenantId));
  if (!t) {
    toast('Select an active tenant first', 'error');
    return;
  }
  openModal(
    `Edit School Branding & Tenant — ${t.name}`,
    `<form id="edit-tenant-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>School Name *</label>
          <input type="text" name="name" class="input" value="${esc(t.name)}" required />
        </div>
        <div class="form-row">
          <label>Tagline / Motto</label>
          <input type="text" name="tagline" class="input" value="${esc(t.tagline || '')}" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Academic Year</label>
          <input type="text" name="academic_year" class="input" value="${esc(t.academic_year || '2026-2027')}" />
        </div>
        <div class="form-row">
          <label>Brand Color</label>
          <input type="color" name="primary_color" class="input" value="${esc(t.primary_color || '#2563eb')}" style="height:36px; padding:2px 6px;" />
        </div>
      </div>
      <div class="form-row">
        <label>School Address</label>
        <textarea name="address" class="input" rows="2">${esc(t.address || '')}</textarea>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Phone</label>
          <input type="text" name="phone" class="input" value="${esc(t.phone || '')}" />
        </div>
        <div class="form-row">
          <label>Email</label>
          <input type="email" name="email" class="input" value="${esc(t.email || '')}" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <label>School Logo</label>
            <button type="button" class="btn btn-sm btn-secondary" id="et-logo-clear">Clear</button>
          </div>
          <div style="display:flex; gap:8px; align-items:center;">
            <img id="et-logo-preview" src="${esc(t.logo_url || '')}" alt="" style="width:40px;height:40px;border-radius:8px;object-fit:cover;border:1px solid var(--border);display:${t.logo_url ? 'block' : 'none'};" />
            <input type="text" name="logo_url" id="et-logo-url" class="input" value="${esc(t.logo_url || '')}" placeholder="Logo URL or upload" />
          </div>
          <input type="file" id="et-logo-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" class="input" />
        </div>
        <div class="form-row">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <label>School Emblem / Crest</label>
            <button type="button" class="btn btn-sm btn-secondary" id="et-emblem-clear">Clear</button>
          </div>
          <div style="display:flex; gap:8px; align-items:center;">
            <img id="et-emblem-preview" src="${esc(t.emblem_url || '')}" alt="" style="width:40px;height:40px;border-radius:8px;object-fit:contain;border:1px solid var(--border);display:${t.emblem_url ? 'block' : 'none'};" />
            <input type="text" name="emblem_url" id="et-emblem-url" class="input" value="${esc(t.emblem_url || '')}" placeholder="Emblem URL or upload" />
          </div>
          <input type="file" id="et-emblem-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" class="input" />
        </div>
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Tenant Branding</button>
      </div>
    </form>`
  );

  const wirePair = (urlId, fileId, previewId, clearId) => {
    const urlEl = document.getElementById(urlId);
    const prevEl = document.getElementById(previewId);
    urlEl.addEventListener('input', () => {
      const v = urlEl.value.trim();
      prevEl.src = v;
      prevEl.style.display = v ? 'block' : 'none';
    });
    document.getElementById(fileId).addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await readImageAsDataUrl(file);
        urlEl.value = dataUrl;
        prevEl.src = dataUrl;
        prevEl.style.display = 'block';
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    document.getElementById(clearId).addEventListener('click', () => {
      urlEl.value = '';
      prevEl.removeAttribute('src');
      prevEl.style.display = 'none';
    });
  };
  wirePair('et-logo-url', 'et-logo-file', 'et-logo-preview', 'et-logo-clear');
  wirePair('et-emblem-url', 'et-emblem-file', 'et-emblem-preview', 'et-emblem-clear');

  document.getElementById('edit-tenant-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api(`/api/tenants/${t.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: fd.get('name'),
          tagline: fd.get('tagline'),
          academic_year: fd.get('academic_year'),
          address: fd.get('address'),
          phone: fd.get('phone'),
          email: fd.get('email'),
          logo_url: fd.get('logo_url'),
          emblem_url: fd.get('emblem_url'),
          primary_color: fd.get('primary_color'),
        }),
      });
      closeModal();
      await loadTenants();
      await loadSettings();
      if (state.activeView === 'settings') await loadSettingsView();
      toast('School tenant logo & emblem updated', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

/* ================= DASHBOARD ================= */
async function loadDashboard() {
  const canFees = hasPerm('fees:read');
  const [summary, payData, waData, noticesData] = await Promise.all([
    api('/api/reports/summary'),
    canFees ? api('/api/fees/payments') : Promise.resolve({ payments: [] }),
    api('/api/whatsapp/messages'),
    api('/api/notices').catch(() => ({ notices: [] })),
  ]);

  const welcomeEl = document.getElementById('dashboard-welcome');
  if (welcomeEl) {
    welcomeEl.innerHTML = `
      <div>
        <div style="font-size:12px; color:#93c5fd; font-weight:600; text-transform:uppercase; letter-spacing:0.05em;">${esc(state.settings.school_name)} · AY ${esc(state.settings.academic_year)}</div>
        <h2 style="margin:4px 0 2px; font-size:20px;">Welcome back, ${esc(state.user?.full_name || 'User')}</h2>
        <div style="font-size:13px; color:#cbd5e1;">Signed in as <strong>${esc(ROLE_LABELS[state.user?.role] || state.user?.role || '')}</strong> · Quick campus operations below</div>
      </div>
      <div class="welcome-actions">
        ${hasPerm('attendance:write') ? `<button type="button" class="btn btn-sm btn-secondary" onclick="switchView('attendance')">Mark Today's Attendance</button>` : ''}
        ${canFees ? `<button type="button" class="btn btn-sm btn-secondary" onclick="switchView('fees')">Collect / Lookup Fees</button>` : ''}
        ${hasPerm('admissions:write') ? `<button type="button" class="btn btn-sm btn-primary" onclick="openNewAdmissionModal()">+ New Admission</button>` : ''}
        <button type="button" class="btn btn-sm btn-secondary" onclick="switchView('academics')">Timetable &amp; Notices</button>
      </div>`;
  }

  const noticeBox = document.getElementById('dashboard-notices');
  if (noticeBox) {
    const notices = noticesData.notices || [];
    noticeBox.innerHTML =
      notices
        .slice(0, 4)
        .map(
          (n) => `
          <div class="notice-card">
            <div class="notice-card-head">
              <strong>${esc(n.title)}</strong>
              <span class="badge badge-${n.category === 'holiday' ? 'overdue' : n.category === 'exam' ? 'approved' : 'applied'}">${esc(n.category.toUpperCase())}</span>
            </div>
            <div style="font-size:12.5px; color:#334155;">${esc(n.body)}</div>
            <div class="muted" style="margin-top:4px;">${n.event_date ? `Event: ${esc(n.event_date)} · ` : ''}${n.target_grade ? `${esc(n.target_grade)} · ` : 'All Grades · '}Posted by ${esc(n.created_by || 'Admin')}</div>
          </div>`
        )
        .join('') || '<div class="muted">No notices posted yet. Open Timetable & Notices to post an announcement.</div>';
  }

  const kpis = [
    {
      label: 'Total Applications',
      value: summary.admissions.total,
      sub: `${summary.admissions.enrolled} enrolled (${summary.admissions.conversion_rate}% conversion)`,
      color: '#2563eb',
      bg: '#eff6ff',
    },
    ...(canFees && summary.fees
      ? [
          {
            label: 'Fees Collected',
            value: fmtMoney(summary.fees.total_collected),
            sub: `${summary.fees.collection_rate}% of ${fmtMoney(summary.fees.net_billed)} net billed`,
            color: '#15803d',
            bg: '#dcfce7',
          },
          {
            label: 'Pending Dues',
            value: fmtMoney(summary.fees.total_pending),
            sub: `${summary.fees.overdue_count} overdue (${fmtMoney(summary.fees.overdue_amount)})`,
            color: '#b45309',
            bg: '#fef3c7',
          },
        ]
      : []),
    {
      label: 'WhatsApp Sent',
      value: summary.whatsapp.total,
      sub: `${summary.whatsapp.delivered_or_sent} delivered, ${summary.whatsapp.failed} failed`,
      color: '#16a34a',
      bg: '#f0fdf4',
    },
    {
      label: 'Emails Sent',
      value: summary.email.total,
      sub: `${summary.email.delivered_or_sent} delivered, ${summary.email.failed} failed`,
      color: '#7c3aed',
      bg: '#ede9fe',
    },
  ];

  const gradeCard = document.getElementById('dashboard-grade-table')?.closest('.card');
  const paymentsCard = document.getElementById('dashboard-payments-table')?.closest('.card');
  if (gradeCard) gradeCard.style.display = canFees ? '' : 'none';
  if (paymentsCard) paymentsCard.style.display = canFees ? '' : 'none';

  document.getElementById('dashboard-kpis').innerHTML = kpis
    .map(
      (k) => `
      <div class="kpi-card">
        <div class="kpi-head">
          <div class="kpi-label">${esc(k.label)}</div>
          <div class="kpi-icon-badge" style="background:${k.bg}; color:${k.color};">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20V10M18 20V4M6 20v-4"/></svg>
          </div>
        </div>
        <div class="kpi-value">${esc(k.value)}</div>
        <div class="kpi-sub">${esc(k.sub)}</div>
      </div>`
    )
    .join('');

  const statuses = [
    ['applied', 'Applied', '#0284c7'],
    ['under_review', 'Under Review', '#d97706'],
    ['approved', 'Approved', '#7c3aed'],
    ['enrolled', 'Enrolled', '#16a34a'],
    ['graduated', 'Graduated', '#0f766e'],
    ['left', 'Left / TC Issued', '#64748b'],
    ['rejected', 'Rejected', '#dc2626'],
  ];
  const totalAdm = Math.max(1, summary.admissions.total);
  document.getElementById('dashboard-pipeline').innerHTML = statuses
    .map(([key, label, color]) => {
      const count = summary.admissions[key] || 0;
      const pct = Math.round((count / totalAdm) * 100);
      return `
        <div class="pipeline-row">
          <div class="pipeline-meta">
            <span>${esc(label)}</span>
            <strong>${count} (${pct}%)</strong>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${pct}%; background:${color};"></div>
          </div>
        </div>`;
    })
    .join('');

  const gradeTbody = document.querySelector('#dashboard-grade-table tbody');
  gradeTbody.innerHTML =
    summary.grade_breakdown
      .map(
        (g) => `
      <tr>
        <td><strong>${esc(g.grade)}</strong></td>
        <td>${g.enrolled_students}/${g.total_students}</td>
        <td class="num">${fmtMoney(g.net_billed)}</td>
        <td class="num">${fmtMoney(g.total_collected)}</td>
        <td class="num">${fmtMoney(g.total_pending)}</td>
      </tr>`
      )
      .join('') || '<tr><td colspan="5" class="muted">No data yet</td></tr>';

  const payTbody = document.querySelector('#dashboard-payments-table tbody');
  payTbody.innerHTML =
    payData.payments
      .slice(0, 6)
      .map(
        (p) => `
      <tr>
        <td><code>${esc(p.receipt_no)}</code></td>
        <td>${esc(p.student_name)} <span class="muted">(${esc(p.grade)})</span></td>
        <td>${esc(p.payment_method.toUpperCase())}</td>
        <td class="num"><strong>${fmtMoney(p.amount)}</strong></td>
      </tr>`
      )
      .join('') || '<tr><td colspan="4" class="muted">No payments yet</td></tr>';

  const waTbody = document.querySelector('#dashboard-wa-table tbody');
  waTbody.innerHTML =
    waData.messages
      .slice(0, 6)
      .map(
        (m) => `
      <tr>
        <td>${esc(m.recipient_name)}<div class="muted">${esc(m.recipient_phone)}</div></td>
        <td>${esc(m.category.replace('_', ' '))}</td>
        <td><span class="badge badge-${esc(m.status)}">${esc(m.status)}</span></td>
        <td>${
          m.wa_me_link
            ? `<a class="btn btn-sm btn-secondary" href="${esc(m.wa_me_link)}" target="_blank" rel="noopener">wa.me</a>`
            : '—'
        }</td>
      </tr>`
      )
      .join('') || '<tr><td colspan="4" class="muted">No messages yet</td></tr>';
}

/* ================= ADMISSIONS & LEFT STUDENTS ================= */
async function loadAdmissions() {
  const q = new URLSearchParams();
  const search = document.getElementById('adm-search').value.trim();
  const batchEl = document.getElementById('adm-filter-batch');
  const batch = batchEl ? batchEl.value : '';
  const grade = document.getElementById('adm-filter-grade').value;
  const statusEl = document.getElementById('adm-filter-status');
  const status = state.activeAdmTab === 'left' ? 'left' : statusEl.value;
  if (statusEl) {
    statusEl.disabled = state.activeAdmTab === 'left';
  }
  if (search) q.set('search', search);
  if (batch) q.set('academic_batch', batch);
  if (grade) q.set('grade', grade);
  if (status) q.set('status', status);

  const { admissions, batches } = await api(`/api/admissions?${q.toString()}`);
  state.admissions = admissions;
  if (Array.isArray(batches)) {
    state.batches = batches;
    if (batchEl) {
      const currentVal = batchEl.value;
      batchEl.innerHTML =
        '<option value="">All Batches</option>' +
        batches
          .map(
            (b) =>
              `<option value="${esc(b)}" ${b === currentVal ? 'selected' : ''}>Batch ${esc(b)}</option>`
          )
          .join('');
    }
  }

  const canWrite = hasPerm('admissions:write');
  const tbody = document.querySelector('#admissions-table tbody');
  tbody.innerHTML =
    admissions
      .map(
        (a) => `
      <tr>
        <td><code>${esc(a.application_no)}</code></td>
        <td><span class="badge badge-applied">${esc(a.academic_batch || state.settings.academic_year)}</span></td>
        <td><strong>${esc(a.student_name)}</strong><div class="muted">${esc(a.gender || '')}</div></td>
        <td>${esc(a.grade)}</td>
        <td>${esc(a.parent_name)}<div class="muted">${esc(a.parent_phone)}</div></td>
        <td>${esc(a.whatsapp_number)}</td>
        <td><span class="badge badge-${esc(a.status)}">${esc(a.status.replace('_', ' '))}</span></td>
        <td>${
          a.status === 'left'
            ? `<div><code>${esc(a.tc_number || 'TC')}</code></div><div class="muted">${esc(a.left_date || '')}</div>`
            : fmtDate(a.applied_at)
        }</td>
        <td>
          <div class="btn-group">
            <button class="btn btn-sm btn-secondary" onclick="openStudent360Modal(${a.id})" title="Student 360 Profile">Profile</button>
            <button class="btn btn-sm btn-secondary" onclick="openAdmissionDetail(${a.id})">Edit</button>
            ${
              a.status === 'left'
                ? `<button class="btn btn-sm btn-secondary" onclick="openTransferCertificateModal(${a.id})" title="Print TC">TC</button>` +
                  (canWrite ? `<button class="btn btn-sm btn-primary" onclick="rejoinStudent(${a.id})" title="Restore">Rejoin</button>` : '')
                : `<button class="btn btn-sm btn-whatsapp" onclick="openQuickWhatsAppForStudent(${a.id})" title="Send WhatsApp">WA</button>` +
                  `<button class="btn btn-sm btn-secondary" onclick="openQuickEmailForStudent(${a.id})" title="Send Email">Mail</button>`
            }
          </div>
        </td>
      </tr>`
      )
      .join('') || `<tr><td colspan="9" class="muted">${state.activeAdmTab === 'left' ? 'No left students / TC records found' : 'No admissions found'}</td></tr>`;
}

function openNewAdmissionModal() {
  const gradeOptions = GRADES.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  openModal(
    'New Student Admission',
    `<form id="new-adm-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Student Name *</label>
          <input type="text" name="student_name" class="input" required />
        </div>
        <div class="form-row">
          <label>Grade *</label>
          <select name="grade" class="input" required>${gradeOptions}</select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Date of Birth</label>
          <input type="date" name="dob" class="input" />
        </div>
        <div class="form-row">
          <label>Gender</label>
          <select name="gender" class="input">
            <option value="">Select</option>
            <option value="Female">Female</option>
            <option value="Male">Male</option>
            <option value="Other">Other</option>
          </select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Parent / Guardian Name *</label>
          <input type="text" name="parent_name" class="input" required />
        </div>
        <div class="form-row">
          <label>Parent Phone *</label>
          <input type="text" name="parent_phone" class="input" required placeholder="10-digit mobile" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>WhatsApp Number (defaults to phone)</label>
          <input type="text" name="whatsapp_number" class="input" placeholder="e.g. 919876543210" />
        </div>
        <div class="form-row">
          <label>Parent Email</label>
          <input type="email" name="parent_email" class="input" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Academic Batch *</label>
          <input type="text" name="academic_batch" class="input" value="${esc(state.settings.academic_year || '2026-2027')}" placeholder="e.g. 2026-2027" required />
        </div>
        <div class="form-row">
          <label>Initial Status</label>
          <select name="status" class="input">
            <option value="applied">Applied</option>
            <option value="under_review">Under Review</option>
            <option value="approved">Approved</option>
            <option value="enrolled">Enrolled</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <label>Previous School</label>
        <input type="text" name="previous_school" class="input" />
      </div>
      <div class="form-row">
        <label>Address / Notes</label>
        <textarea name="notes" class="input" rows="2"></textarea>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="sendWhatsAppWelcome" checked />
        Send WhatsApp admission confirmation to parent
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="sendEmailWelcome" checked />
        Send Email admission confirmation (if parent email provided)
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="autoGenerateFees" checked />
        Auto-generate grade fee invoices (if Approved or Enrolled)
      </label>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Admission</button>
      </div>
    </form>`
  );

  document.getElementById('new-adm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      student_name: fd.get('student_name'),
      grade: fd.get('grade'),
      academic_batch: fd.get('academic_batch'),
      dob: fd.get('dob'),
      gender: fd.get('gender'),
      parent_name: fd.get('parent_name'),
      parent_phone: fd.get('parent_phone'),
      whatsapp_number: fd.get('whatsapp_number'),
      parent_email: fd.get('parent_email'),
      status: fd.get('status'),
      previous_school: fd.get('previous_school'),
      notes: fd.get('notes'),
      sendWhatsAppWelcome: fd.get('sendWhatsAppWelcome') === 'on',
      sendEmailWelcome: fd.get('sendEmailWelcome') === 'on',
      autoGenerateFees: fd.get('autoGenerateFees') === 'on',
    };
    try {
      const res = await api('/api/admissions', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeModal();
      const actionUrl =
        (state.settings.whatsapp_mode === 'mock' ? res.whatsapp_message?.wa_me_link : '') ||
        (state.settings.email_mode === 'mock' ? res.email_message?.mailto_link : '') ||
        '';
      const actionText =
        res.whatsapp_message?.wa_me_link && state.settings.whatsapp_mode === 'mock'
          ? 'Open in WhatsApp →'
          : 'Open in Email →';
      toast(
        `Admission ${res.admission.application_no} created` +
          (res.generated_invoices.length ? ` (${res.generated_invoices.length} fee invoices generated)` : ''),
        'success',
        actionUrl,
        actionText
      );
      await switchView('admissions');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.openAdmissionDetail = async function (id) {
  const data = await api(`/api/admissions/${id}`);
  const a = data.admission;
  const statuses = ['applied', 'under_review', 'approved', 'enrolled', 'graduated', 'left', 'rejected'];
  const statusOptions = statuses
    .map(
      (s) =>
        `<option value="${s}" ${a.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`
    )
    .join('');

  const invHtml =
    data.invoices.length > 0
      ? data.invoices
          .map(
            (i) =>
              `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid #f1f5f9;">
                <span>${esc(i.invoice_no)} — ${esc(i.title)}</span>
                <span><strong>${fmtMoney(i.balance_amount)}</strong> due <span class="badge badge-${esc(i.status)}">${esc(i.status)}</span></span>
              </div>`
          )
          .join('')
      : '<div class="muted">No invoices generated yet.</div>';

  const pendingDue = data.invoices.reduce((sum, i) => sum + Number(i.balance_amount || 0), 0);

  openModal(
    `${a.student_name} (${a.application_no})`,
    `<form id="edit-adm-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Grade</label>
          <select name="grade" class="input">${GRADES.map((g) => `<option value="${esc(g)}" ${a.grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
        </div>
        <div class="form-row">
          <label>Academic Batch</label>
          <input type="text" name="academic_batch" class="input" value="${esc(a.academic_batch || state.settings.academic_year)}" required />
        </div>
      </div>
      <div class="form-row">
        <label>Admission Status</label>
        <select name="status" class="input">${statusOptions}</select>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Parent Name</label>
          <input type="text" name="parent_name" class="input" value="${esc(a.parent_name)}" required />
        </div>
        <div class="form-row">
          <label>WhatsApp Number</label>
          <input type="text" name="whatsapp_number" class="input" value="${esc(a.whatsapp_number)}" required />
        </div>
      </div>
      <div class="form-row">
        <label>Notes</label>
        <textarea name="notes" class="input" rows="2">${esc(a.notes)}</textarea>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="sendWhatsAppStatusUpdate" checked />
        Notify parent on WhatsApp about status update
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="sendEmailStatusUpdate" ${a.parent_email ? 'checked' : ''} />
        Notify parent via Email about status update (${esc(a.parent_email || 'no email')})
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="autoGenerateFees" checked />
        Auto-generate grade fee invoices when Approved/Enrolled
      </label>
      <div class="form-actions" style="flex-wrap:wrap;">
        <button type="button" class="btn btn-secondary" onclick="openReportCardModal(${a.id})">📄 Report Card</button>
        ${
          a.status === 'left'
            ? `<button type="button" class="btn btn-secondary" onclick="openTransferCertificateModal(${a.id})">📜 Print TC</button>` +
              `<button type="button" class="btn btn-primary" onclick="rejoinStudent(${a.id})">↩ Rejoin School</button>`
            : `<button type="button" class="btn btn-danger" onclick="openMarkStudentLeftModal(${a.id}, ${pendingDue})">📜 Issue TC / Mark Left</button>`
        }
        <button type="button" class="btn btn-secondary" onclick="generateFeesForStudent(${a.id})">Generate Grade Fees</button>
        <button type="button" class="btn btn-secondary" onclick="openAddSpecialFeeModal(${a.id})">+ Add Special Fee</button>
        <button type="submit" class="btn btn-primary">Update Admission</button>
      </div>
    </form>
    <hr class="divider" />
    <div>
      <strong>Student Fee Ledger (${data.invoices.length} invoices · Pending: ${fmtMoney(pendingDue)})</strong>
      <div style="margin-top:8px;">${invHtml}</div>
    </div>`
  );

  document.getElementById('edit-adm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api(`/api/admissions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          grade: fd.get('grade'),
          academic_batch: fd.get('academic_batch'),
          status: fd.get('status'),
          parent_name: fd.get('parent_name'),
          whatsapp_number: fd.get('whatsapp_number'),
          notes: fd.get('notes'),
          sendWhatsAppStatusUpdate: fd.get('sendWhatsAppStatusUpdate') === 'on',
          sendEmailStatusUpdate: fd.get('sendEmailStatusUpdate') === 'on',
          autoGenerateFees: fd.get('autoGenerateFees') === 'on',
        }),
      });
      closeModal();
      toast(
        `Updated ${res.admission.student_name}` +
          (res.generated_invoices.length ? ` (+${res.generated_invoices.length} invoices)` : ''),
        'success',
        state.settings.whatsapp_mode === 'mock' ? res.whatsapp_message?.wa_me_link || '' : ''
      );
      await loadAdmissions();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.generateFeesForStudent = async function (admissionId) {
  try {
    const res = await api(`/api/fees/invoices/generate/${admissionId}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    toast(`Generated ${res.count} fee invoice(s)`, 'success');
    await openAdmissionDetail(admissionId);
  } catch (err) {
    toast(err.message, 'error');
  }
};

function nextGradeLabel(grade) {
  const idx = GRADES.indexOf(grade);
  if (idx === -1 || idx >= GRADES.length - 1) return 'Graduated';
  return GRADES[idx + 1];
}

async function openPromoteBatchModal() {
  const [batchInfo, enrolledRes] = await Promise.all([
    api('/api/admissions/batches'),
    api('/api/admissions?status=enrolled'),
  ]);
  const allEnrolled = enrolledRes.admissions || [];
  const batchOptions = (batchInfo.batches || [state.settings.academic_year])
    .map(
      (b) =>
        `<option value="${esc(b)}" ${b === batchInfo.current_academic_year ? 'selected' : ''}>${esc(b)}</option>`
    )
    .join('');

  openModal(
    'Promote Students to Next Academic Year',
    `<form id="promote-batch-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>From Academic Batch</label>
          <select name="from_batch" id="promo-from-batch" class="input">${batchOptions}<option value="">All Batches</option></select>
        </div>
        <div class="form-row">
          <label>Promote To Batch *</label>
          <input type="text" name="to_batch" id="promo-to-batch" class="input" value="${esc(batchInfo.next_academic_year)}" required />
        </div>
      </div>
      <div class="form-row">
        <label>Filter by Current Grade (optional)</label>
        <select name="from_grade" id="promo-from-grade" class="input">
          <option value="">All Enrolled Grades (auto-advance every class)</option>
          ${GRADES.map((g) => `<option value="${esc(g)}">${esc(g)} → ${esc(nextGradeLabel(g))}</option>`).join('')}
        </select>
      </div>
      <div class="form-row">
        <label style="display:flex; justify-content:space-between; align-items:center;">
          <span>Students to Promote (<span id="promo-match-count">0</span> enrolled matched)</span>
          <button type="button" class="btn btn-sm btn-ghost" id="promo-toggle-all">Toggle All</button>
        </label>
        <div class="promo-preview-list" id="promo-preview-list"></div>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="autoGenerateFees" checked />
        Generate next year's recurring grade fee invoices (skips one-time Admission Fee)
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="updateSchoolAcademicYear" checked />
        Update school's active Academic Year setting to target batch
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="sendNotifications" />
        Send WhatsApp &amp; Email promotion notice to parents
      </label>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary" id="promo-submit-btn">🎓 Promote Selected Students</button>
      </div>
    </form>`
  );

  const renderPreview = () => {
    const fromBatch = document.getElementById('promo-from-batch').value;
    const fromGrade = document.getElementById('promo-from-grade').value;
    const filtered = allEnrolled.filter(
      (a) =>
        (!fromBatch || (a.academic_batch || state.settings.academic_year) === fromBatch) &&
        (!fromGrade || a.grade === fromGrade)
    );
    document.getElementById('promo-match-count').textContent = String(filtered.length);
    const listEl = document.getElementById('promo-preview-list');
    listEl.innerHTML =
      filtered
        .map(
          (a) => `
          <label class="promo-preview-row">
            <span style="display:flex; align-items:center; gap:8px;">
              <input type="checkbox" class="promo-stu-chk" value="${a.id}" checked />
              <strong>${esc(a.student_name)}</strong>
              <code>${esc(a.application_no)}</code>
            </span>
            <span>${esc(a.grade)} → <strong>${esc(nextGradeLabel(a.grade))}</strong></span>
          </label>`
        )
        .join('') || '<div class="muted" style="padding:8px 0;">No enrolled students match this batch &amp; grade.</div>';
  };

  renderPreview();
  document.getElementById('promo-from-batch').addEventListener('change', renderPreview);
  document.getElementById('promo-from-grade').addEventListener('change', renderPreview);
  document.getElementById('promo-toggle-all').addEventListener('click', () => {
    const boxes = Array.from(document.querySelectorAll('.promo-stu-chk'));
    const allChecked = boxes.every((c) => c.checked);
    boxes.forEach((c) => {
      c.checked = !allChecked;
    });
  });

  document.getElementById('promote-batch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const selectedIds = Array.from(document.querySelectorAll('.promo-stu-chk:checked')).map((c) =>
      Number(c.value)
    );
    if (selectedIds.length === 0) {
      toast('Select at least one enrolled student to promote', 'error');
      return;
    }
    const submitBtn = document.getElementById('promo-submit-btn');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await api('/api/admissions/promote', {
        method: 'POST',
        body: JSON.stringify({
          from_batch: fd.get('from_batch') || undefined,
          to_batch: fd.get('to_batch'),
          admission_ids: selectedIds,
          autoGenerateFees: fd.get('autoGenerateFees') === 'on',
          updateSchoolAcademicYear: fd.get('updateSchoolAcademicYear') === 'on',
          sendNotifications: fd.get('sendNotifications') === 'on',
        }),
      });
      closeModal();
      toast(
        `Promoted ${res.promoted_count}, graduated ${res.graduated_count} student(s) to ${res.to_batch}` +
          (res.generated_invoices_count ? ` (${res.generated_invoices_count} new invoices)` : ''),
        'success'
      );
      await loadSettings();
      await loadAdmissions();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

async function openImportStudentsModal() {
  const batchInfo = await api('/api/admissions/batches');
  const prevSuggested =
    (batchInfo.batches || []).find((b) => b !== batchInfo.current_academic_year && b < batchInfo.current_academic_year) ||
    '2025-2026';

  openModal(
    'Import Previous Students (CSV)',
    `<form id="import-students-form" class="stack-form">
      <p class="muted" style="margin:0;">Upload a CSV file or paste previous student rows. Supports columns: <code>student_name, grade, parent_name, parent_phone, academic_batch, application_no, parent_email, gender, dob, previous_school, status, opening_due</code>.</p>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Default Academic Batch *</label>
          <input type="text" name="default_batch" class="input" value="${esc(prevSuggested)}" required placeholder="e.g. 2025-2026" />
        </div>
        <div class="form-row">
          <label>Default Student Status</label>
          <select name="default_status" class="input">
            <option value="enrolled" selected>Enrolled (Active)</option>
            <option value="graduated">Graduated / Alumni</option>
            <option value="approved">Approved</option>
            <option value="applied">Applied</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <label style="display:flex; justify-content:space-between; align-items:center;">
          <span>Upload CSV File</span>
          <button type="button" class="btn btn-sm btn-secondary" id="download-sample-csv-btn">⬇ Download Sample CSV</button>
        </label>
        <input type="file" id="import-csv-file" accept=".csv,text/csv" class="input" />
      </div>
      <div class="form-row">
        <label>Or Paste CSV Rows Here *</label>
        <textarea name="csv_text" id="import-csv-text" class="input" rows="6" required placeholder="student_name,grade,parent_name,parent_phone,parent_email,academic_batch,opening_due&#10;Aarav Mehta,Grade 4,Sanjay Mehta,9876543210,sanjay@example.com,2025-2026,0"></textarea>
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="skip_duplicates" checked />
        Skip duplicate admission numbers or duplicate students in the same batch
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="autoGenerateFees" />
        Auto-generate current grade fee structures for imported students
      </label>
      <div id="import-result-box" style="display:none; font-size:12.5px; padding:10px; border-radius:8px; background:#f8fafc; border:1px solid var(--border);"></div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button>
        <button type="submit" class="btn btn-primary" id="import-submit-btn">📥 Import Students</button>
      </div>
    </form>`
  );

  document.getElementById('download-sample-csv-btn').addEventListener('click', () => {
    const sample =
      'student_name,grade,parent_name,parent_phone,parent_email,academic_batch,application_no,gender,previous_school,opening_due\r\n' +
      `Kavya Nair,Grade 4,Suresh Nair,9845011223,suresh.nair@example.com,${prevSuggested},ADM-2025-0091,Female,Bright Future School,0\r\n` +
      `Devansh Rao,Grade 7,Meena Rao,9845099887,meena.rao@example.com,${prevSuggested},ADM-2025-0092,Male,St. Xavier School,4500\r\n`;
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'previous-students-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('import-csv-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    document.getElementById('import-csv-text').value = text;
  });

  document.getElementById('import-students-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const submitBtn = document.getElementById('import-submit-btn');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await api('/api/admissions/import', {
        method: 'POST',
        body: JSON.stringify({
          csv_text: fd.get('csv_text'),
          default_batch: fd.get('default_batch'),
          default_status: fd.get('default_status'),
          skip_duplicates: fd.get('skip_duplicates') === 'on',
          autoGenerateFees: fd.get('autoGenerateFees') === 'on',
        }),
      });
      const box = document.getElementById('import-result-box');
      if (box) {
        box.style.display = 'block';
        box.innerHTML =
          `<strong>Import Summary (Batch ${esc(res.default_batch)}):</strong> ` +
          `<span style="color:#15803d;">${res.imported_count} imported</span>, ` +
          `<span style="color:#b45309;">${res.skipped_count} skipped</span>, ` +
          `<span style="color:#dc2626;">${res.failed_count} failed</span>` +
          (res.errors?.length
            ? `<div class="muted" style="margin-top:6px;">${res.errors
                .slice(0, 5)
                .map((er) => `Row ${er.row}: ${esc(er.error)}`)
                .join('<br/>')}</div>`
            : '');
      }
      toast(`Imported ${res.imported_count} student(s) into batch ${res.default_batch}`, 'success');
      await loadAdmissions();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

window.openMarkStudentLeftModal = function (admissionId, pendingDue = 0) {
  const today = new Date().toISOString().slice(0, 10);
  openModal(
    'Issue Transfer Certificate & Mark Student Left',
    `<form id="mark-student-left-form" class="stack-form">
      ${
        pendingDue > 0
          ? `<div style="background:#fef2f2; border:1px solid #fecaca; color:#991b1b; padding:10px; border-radius:8px; font-size:13px;">
              <strong>Pending Fee Warning:</strong> This student currently has <strong>${fmtMoney(pendingDue)}</strong> in unpaid fees (No-Dues check).
             </div>`
          : `<div style="background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; padding:10px; border-radius:8px; font-size:13px;">
              No-Dues Check Passed: Zero pending fee balance.
             </div>`
      }
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Date of Leaving *</label>
          <input type="date" name="left_date" class="input" value="${today}" required />
        </div>
        <div class="form-row">
          <label>Conduct &amp; Character</label>
          <select name="conduct_remark" class="input">
            <option value="Excellent">Excellent</option>
            <option value="Very Good">Very Good</option>
            <option value="Good" selected>Good</option>
            <option value="Satisfactory">Satisfactory</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <label>Reason for Leaving *</label>
        <input type="text" name="leaving_reason" class="input" placeholder="e.g. Parent job transfer / Completed studies" required />
      </div>
      ${
        pendingDue > 0
          ? `<label class="checkbox-row">
              <input type="checkbox" name="force_with_dues" />
              Admin Override: Issue TC despite pending dues (${fmtMoney(pendingDue)})
             </label>`
          : ''
      }
      <label class="checkbox-row">
        <input type="checkbox" name="sendNotification" checked />
        Notify parent via WhatsApp about Transfer Certificate
      </label>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-danger">Confirm &amp; Issue TC</button>
      </div>
    </form>`
  );

  document.getElementById('mark-student-left-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api(`/api/admissions/${admissionId}/leave`, {
        method: 'POST',
        body: JSON.stringify({
          left_date: fd.get('left_date'),
          leaving_reason: fd.get('leaving_reason'),
          conduct_remark: fd.get('conduct_remark'),
          force_with_dues: fd.get('force_with_dues') === 'on',
          sendNotification: fd.get('sendNotification') === 'on',
        }),
      });
      closeModal();
      toast(`Marked Left & issued TC ${res.tc_number}`, 'success');
      await loadAdmissions();
      await openTransferCertificateModal(admissionId);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.openTransferCertificateModal = async function (admissionId) {
  const data = await api(`/api/admissions/${admissionId}`);
  const a = data.admission;
  const s = state.settings;
  openModal(
    `Transfer Certificate — ${a.tc_number || a.application_no}`,
    `<div style="border:2px solid #0f172a; padding:20px; border-radius:10px; background:#fff;">
      <div style="display:flex; align-items:center; gap:14px; border-bottom:2px solid #e2e8f0; padding-bottom:12px; margin-bottom:16px;">
        ${s.logo_url ? `<img src="${esc(s.logo_url)}" style="width:54px;height:54px;object-fit:cover;border-radius:10px;" alt="Logo"/>` : ''}
        <div style="flex:1; min-width:0;">
          <h2 style="margin:0; font-size:20px;">${esc(s.school_name)}</h2>
          ${s.school_address ? `<div class="muted">${esc(s.school_address)}</div>` : ''}
          <div class="muted">${esc([s.school_phone, s.school_email].filter(Boolean).join(' · '))}</div>
        </div>
        ${s.emblem_url ? `<img src="${esc(s.emblem_url)}" style="width:58px;height:58px;object-fit:contain;margin-left:auto;" alt="School Emblem"/>` : ''}
      </div>
      <div style="text-align:center; font-weight:700; font-size:16px; letter-spacing:0.06em; margin-bottom:14px;">TRANSFER CERTIFICATE (TC)</div>
      <table class="table">
        <tbody>
          <tr><td><strong>TC Number</strong></td><td><code>${esc(a.tc_number || 'PENDING')}</code></td><td><strong>Admission No</strong></td><td><code>${esc(a.application_no)}</code></td></tr>
          <tr><td><strong>Student Name</strong></td><td>${esc(a.student_name)}</td><td><strong>Date of Birth</strong></td><td>${esc(a.dob || '—')}</td></tr>
          <tr><td><strong>Parent / Guardian</strong></td><td>${esc(a.parent_name)}</td><td><strong>Academic Batch</strong></td><td>${esc(a.academic_batch || s.academic_year)}</td></tr>
          <tr><td><strong>Last Class Studied</strong></td><td>${esc(a.grade)}</td><td><strong>Date of Leaving</strong></td><td>${esc(a.left_date || fmtDate(a.updated_at))}</td></tr>
          <tr><td><strong>Conduct &amp; Character</strong></td><td>${esc(a.conduct_remark || 'Good')}</td><td><strong>Reason for Leaving</strong></td><td>${esc(a.leaving_reason || '—')}</td></tr>
        </tbody>
      </table>
      <div style="display:flex; justify-content:space-between; margin-top:34px; font-size:12.5px;">
        <span>Date of Issue: ${new Date().toISOString().slice(0, 10)}</span>
        <strong>Principal / Authorized Signatory</strong>
      </div>
    </div>
    <div class="form-actions no-print" style="margin-top:14px;">
      <button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button>
      <button type="button" class="btn btn-primary" onclick="printCurrentModal()">🖨 Print Transfer Certificate</button>
    </div>`
  );
};

window.printCurrentModal = function () {
  document.body.classList.add('printing-modal');
  window.print();
  setTimeout(() => document.body.classList.remove('printing-modal'), 300);
};

window.rejoinStudent = async function (admissionId) {
  if (!confirm('Restore this student from Left back to Enrolled status?')) return;
  try {
    await api(`/api/admissions/${admissionId}/rejoin`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    closeModal();
    toast('Student restored to Enrolled status', 'success');
    await loadAdmissions();
  } catch (err) {
    toast(err.message, 'error');
  }
};

/* ================= ATTENDANCE MODULE ================= */
async function loadAttendanceView() {
  const dateEl = document.getElementById('att-date');
  if (dateEl && !dateEl.value) {
    dateEl.value = new Date().toISOString().slice(0, 10);
  }
  if (state.activeAttTab === 'daily') {
    await loadDailyAttendance();
  } else {
    await loadAttendanceSummary();
  }
}

async function loadDailyAttendance() {
  const date = document.getElementById('att-date').value || new Date().toISOString().slice(0, 10);
  const grade = document.getElementById('att-grade').value || GRADES[0];
  const data = await api(
    `/api/attendance/students?date=${encodeURIComponent(date)}&grade=${encodeURIComponent(grade)}`
  );
  const tbody = document.querySelector('#att-daily-table tbody');
  const canWrite = hasPerm('attendance:write');
  tbody.innerHTML =
    data.records
      .map(
        (r) => `
      <tr data-att-adm="${r.admission_id}">
        <td><code>${esc(r.application_no)}</code></td>
        <td><strong>${esc(r.student_name)}</strong></td>
        <td>${esc(r.academic_batch || state.settings.academic_year)}</td>
        <td>${esc(r.parent_name)}<div class="muted">${esc(r.whatsapp_number)}</div></td>
        <td>
          <div class="att-pill-group">
            ${['present', 'absent', 'late', 'leave']
              .map(
                (st) =>
                  `<button type="button" class="att-pill ${r.status === st ? `active-${st}` : ''}" data-att-set="${st}" ${!canWrite ? 'disabled' : ''}>${st === 'present' ? 'P' : st === 'absent' ? 'A' : st === 'late' ? 'L' : 'LV'}</button>`
              )
              .join('')}
          </div>
          <input type="hidden" class="att-status-val" value="${esc(r.status)}" />
        </td>
        <td><input type="text" class="input att-remark-val" value="${esc(r.remarks)}" placeholder="Optional note" ${!canWrite ? 'disabled' : ''} /></td>
      </tr>`
      )
      .join('') || `<tr><td colspan="6" class="muted">No enrolled students in ${esc(grade)}</td></tr>`;

  tbody.querySelectorAll('[data-att-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.closest('tr');
      const nextSt = btn.dataset.attSet;
      row.querySelector('.att-status-val').value = nextSt;
      row.querySelectorAll('[data-att-set]').forEach((b) => {
        b.className = `att-pill ${b.dataset.attSet === nextSt ? `active-${nextSt}` : ''}`;
      });
    });
  });
}

async function saveDailyAttendance() {
  const date = document.getElementById('att-date').value || new Date().toISOString().slice(0, 10);
  const grade = document.getElementById('att-grade').value;
  const rows = Array.from(document.querySelectorAll('#att-daily-table tbody tr[data-att-adm]'));
  if (rows.length === 0) {
    toast('No students loaded for this grade', 'error');
    return;
  }
  const entries = rows.map((tr) => ({
    admission_id: Number(tr.dataset.attAdm),
    status: tr.querySelector('.att-status-val').value,
    remarks: tr.querySelector('.att-remark-val').value,
  }));
  const sendAbsentAlerts = document.getElementById('att-send-alerts').checked;
  const res = await api('/api/attendance/students', {
    method: 'POST',
    body: JSON.stringify({ date, grade, entries, sendAbsentAlerts }),
  });
  toast(
    `Saved attendance (${res.present_count} P, ${res.absent_count} A)` +
      (res.alerts_sent ? ` · ${res.alerts_sent} parent alert(s) queued` : ''),
    'success'
  );
  await loadDailyAttendance();
}

async function loadAttendanceSummary() {
  const q = new URLSearchParams();
  const grade = document.getElementById('att-sum-grade').value;
  const from = document.getElementById('att-sum-from').value;
  const to = document.getElementById('att-sum-to').value;
  if (grade) q.set('grade', grade);
  if (from) q.set('from', from);
  if (to) q.set('to', to);

  const { summary } = await api(`/api/attendance/students/summary?${q.toString()}`);
  const tbody = document.querySelector('#att-summary-table tbody');
  tbody.innerHTML =
    summary
      .map(
        (s) => `
      <tr>
        <td><code>${esc(s.application_no)}</code></td>
        <td><strong>${esc(s.student_name)}</strong></td>
        <td>${esc(s.grade)}</td>
        <td class="num">${s.total_days}</td>
        <td class="num">${s.present_days}</td>
        <td class="num">${s.absent_days}</td>
        <td class="num">${s.late_days + s.leave_days}</td>
        <td class="num"><strong>${s.attendance_pct}%</strong></td>
      </tr>`
      )
      .join('') || '<tr><td colspan="8" class="muted">No attendance records yet</td></tr>';
}

/* ================= EXAMS & REPORT CARDS ================= */
async function loadExamsView() {
  const grade = document.getElementById('exam-filter-grade').value;
  const q = grade ? `?grade=${encodeURIComponent(grade)}` : '';
  const { exams } = await api(`/api/exams${q}`);
  state.exams = exams;
  const canWrite = hasPerm('exams:write');

  const tbody = document.querySelector('#exams-list-table tbody');
  tbody.innerHTML =
    exams
      .map(
        (ex) => `
      <tr>
        <td><strong>${esc(ex.name)}</strong><div class="muted">${esc(ex.academic_batch)}</div></td>
        <td>${esc(ex.grade)}</td>
        <td>${esc(ex.subject)}</td>
        <td>${fmtDate(ex.exam_date)}</td>
        <td class="num">${ex.max_marks}/${ex.pass_marks}</td>
        <td>
          <div class="btn-group">
            <button type="button" class="btn btn-sm btn-secondary" onclick="loadExamMarksSheet(${ex.id})">Marks</button>
            ${canWrite ? `<button type="button" class="btn btn-sm btn-danger" onclick="deleteExamRecord(${ex.id})">×</button>` : ''}
          </div>
        </td>
      </tr>`
      )
      .join('') || '<tr><td colspan="6" class="muted">No exams scheduled</td></tr>';

  if (state.activeExamId && exams.some((e) => e.id === state.activeExamId)) {
    await window.loadExamMarksSheet(state.activeExamId);
  }
}

function openNewExamModal() {
  const gradeOpts = GRADES.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  openModal(
    'Schedule Exam / Assessment',
    `<form id="new-exam-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Exam Name *</label>
          <input type="text" name="name" class="input" placeholder="e.g. Unit Test 1 / Final Exam" required />
        </div>
        <div class="form-row">
          <label>Grade *</label>
          <select name="grade" class="input" required>${gradeOpts}</select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Subject *</label>
          <input type="text" name="subject" class="input" placeholder="e.g. Mathematics" required />
        </div>
        <div class="form-row">
          <label>Exam Date *</label>
          <input type="date" name="exam_date" class="input" value="${new Date().toISOString().slice(0, 10)}" required />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Maximum Marks</label>
          <input type="number" name="max_marks" class="input" value="100" min="1" required />
        </div>
        <div class="form-row">
          <label>Pass Marks</label>
          <input type="number" name="pass_marks" class="input" value="35" min="0" required />
        </div>
      </div>
      <div class="form-row">
        <label>Academic Batch</label>
        <input type="text" name="academic_batch" class="input" value="${esc(state.settings.academic_year || '2026-2027')}" required />
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Schedule Exam</button>
      </div>
    </form>`
  );

  document.getElementById('new-exam-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/exams', {
        method: 'POST',
        body: JSON.stringify({
          name: fd.get('name'),
          grade: fd.get('grade'),
          subject: fd.get('subject'),
          exam_date: fd.get('exam_date'),
          max_marks: Number(fd.get('max_marks')),
          pass_marks: Number(fd.get('pass_marks')),
          academic_batch: fd.get('academic_batch'),
        }),
      });
      closeModal();
      state.activeExamId = res.exam.id;
      toast('Exam scheduled', 'success');
      await loadExamsView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.loadExamMarksSheet = async function (examId) {
  state.activeExamId = examId;
  const data = await api(`/api/exams/${examId}/marks`);
  const ex = data.exam;
  const canWrite = hasPerm('exams:write');

  document.getElementById('marks-sheet-title').textContent =
    `${ex.name} · ${ex.grade} · ${ex.subject} (Max ${ex.max_marks})`;
  const saveBtn = document.getElementById('save-marks-btn');
  if (saveBtn) {
    saveBtn.style.display = canWrite && data.records.length > 0 ? '' : 'none';
  }

  document.getElementById('marks-sheet-wrap').innerHTML =
    data.records.length > 0
      ? `<div class="table-wrap">
          <table class="table" id="marks-entry-table">
            <thead>
              <tr><th>Adm No</th><th>Student</th><th>Marks (/${ex.max_marks})</th><th>Grade</th><th>Remarks</th><th>Card</th></tr>
            </thead>
            <tbody>
              ${data.records
                .map(
                  (r) => `
                <tr data-mark-adm="${r.admission_id}">
                  <td><code>${esc(r.application_no)}</code></td>
                  <td><strong>${esc(r.student_name)}</strong></td>
                  <td><input type="number" class="input mark-val" style="width:85px;" min="0" max="${ex.max_marks}" step="0.5" value="${r.marks_obtained !== null ? r.marks_obtained : ''}" ${!canWrite ? 'disabled' : ''} /></td>
                  <td><span class="badge badge-${r.passed === false ? 'overdue' : r.passed === true ? 'paid' : 'applied'}">${esc(r.grade_letter)}${r.percentage !== null ? ` (${r.percentage}%)` : ''}</span></td>
                  <td><input type="text" class="input mark-remark" value="${esc(r.remarks)}" placeholder="Optional" ${!canWrite ? 'disabled' : ''} /></td>
                  <td><button type="button" class="btn btn-sm btn-secondary" onclick="openReportCardModal(${r.admission_id})">📄 Card</button></td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>`
      : '<p class="muted">No enrolled students found in this class.</p>';
};

window.deleteExamRecord = async function (examId) {
  if (!confirm('Delete this exam and all entered marks?')) return;
  try {
    await api(`/api/exams/${examId}`, { method: 'DELETE' });
    if (state.activeExamId === examId) state.activeExamId = null;
    toast('Exam deleted', 'success');
    await loadExamsView();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.openReportCardModal = async function (admissionId) {
  const data = await api(`/api/students/${admissionId}/report-card`);
  const st = data.student;
  const s = state.settings;
  openModal(
    `Progress Report Card — ${st.student_name}`,
    `<div style="border:2px solid #1e293b; padding:18px; border-radius:10px; background:#fff;">
      <div style="display:flex; align-items:center; gap:14px; border-bottom:2px solid #e2e8f0; padding-bottom:12px; margin-bottom:14px;">
        ${s.logo_url ? `<img src="${esc(s.logo_url)}" style="width:50px;height:50px;object-fit:cover;border-radius:10px;" alt="Logo"/>` : ''}
        <div style="flex:1; min-width:0;">
          <h2 style="margin:0; font-size:19px;">${esc(s.school_name)}</h2>
          ${s.school_address ? `<div class="muted">${esc(s.school_address)}</div>` : ''}
        </div>
        ${s.emblem_url ? `<img src="${esc(s.emblem_url)}" style="width:50px;height:50px;object-fit:contain;margin-left:auto;" alt="School Emblem"/>` : ''}
      </div>
      <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:12px; font-size:13px;">
        <div><strong>Student:</strong> ${esc(st.student_name)} (<code>${esc(st.application_no)}</code>)</div>
        <div><strong>Class:</strong> ${esc(st.grade)} · <strong>Batch:</strong> ${esc(st.academic_batch || s.academic_year)}</div>
      </div>
      <table class="table">
        <thead><tr><th>Exam</th><th>Subject</th><th class="num">Marks</th><th class="num">Max</th><th class="num">%</th><th>Grade</th><th>Result</th></tr></thead>
        <tbody>
          ${
            data.subjects
              .map(
                (m) => `<tr><td>${esc(m.exam_name)}</td><td>${esc(m.subject)}</td><td class="num"><strong>${m.marks_obtained}</strong></td><td class="num">${m.max_marks}</td><td class="num">${m.percentage}%</td><td><strong>${esc(m.grade_letter)}</strong></td><td><span class="badge ${m.passed ? 'badge-paid' : 'badge-overdue'}">${m.passed ? 'PASS' : 'FAIL'}</span></td></tr>`
              )
              .join('') || '<tr><td colspan="7" class="muted">No exam marks recorded yet for this student.</td></tr>'
          }
        </tbody>
      </table>
      <div style="display:flex; justify-content:space-between; margin-top:14px; padding-top:10px; border-top:1px solid #e2e8f0; font-size:13px;">
        <div><strong>Total:</strong> ${data.totals.total_obtained}/${data.totals.total_max} (${data.totals.overall_percentage}% · Grade ${esc(data.totals.overall_grade)})</div>
        <div><strong>Attendance:</strong> ${data.attendance.attendance_pct !== null ? `${data.attendance.attendance_pct}% (${data.attendance.attended_days}/${data.attendance.total_days} days)` : 'No records'}</div>
      </div>
    </div>
    <div class="form-actions no-print" style="margin-top:14px;">
      <button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button>
      <button type="button" class="btn btn-primary" onclick="printCurrentModal()">Print Report Card</button>
    </div>`
  );
};

window.openStudent360Modal = async function (admissionId) {
  const data = await api(`/api/students/${admissionId}/profile360`);
  const st = data.student;
  const initials = (st.student_name || 'ST').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  const totalDue = (data.invoices || []).reduce((sum, i) => sum + Number(i.balance_amount || 0), 0);

  openModal(
    `Student 360° Profile — ${st.student_name}`,
    `<div style="display:flex; justify-content:space-between; align-items:center; gap:14px; padding-bottom:14px; border-bottom:1px solid var(--border); flex-wrap:wrap;">
      <div style="display:flex; align-items:center; gap:12px;">
        <div class="brand-mark" style="width:52px; height:52px; font-size:18px; color:#fff;">${esc(initials)}</div>
        <div>
          <h3 style="margin:0; font-size:17px;">${esc(st.student_name)}</h3>
          <div class="muted"><code>${esc(st.application_no)}</code> · ${esc(st.grade)} · Batch ${esc(st.academic_batch || state.settings.academic_year)}</div>
          <div class="muted">Parent: ${esc(st.parent_name)} (${esc(st.parent_phone)})</div>
        </div>
      </div>
      <div class="btn-group">
        <button type="button" class="btn btn-sm btn-secondary" onclick="openStudentIdCardModal(${st.id})">ID Card</button>
        <button type="button" class="btn btn-sm btn-secondary" onclick="openReportCardModal(${st.id})">Report Card</button>
        <button type="button" class="btn btn-sm btn-primary" onclick="openAdmissionDetail(${st.id})">Edit / Actions</button>
      </div>
    </div>
    <div class="grid-2" style="margin-top:14px;">
      <div style="padding:12px; border:1px solid var(--border); border-radius:8px; background:#f8fafc;">
        <div class="muted" style="font-weight:700;">ATTENDANCE</div>
        <div style="font-size:20px; font-weight:700; margin-top:4px;">${data.attendance.attendance_pct !== null ? `${data.attendance.attendance_pct}%` : 'N/A'}</div>
        <div class="muted">${data.attendance.attended_days}/${data.attendance.total_days} days attended</div>
      </div>
      <div style="padding:12px; border:1px solid var(--border); border-radius:8px; background:#f8fafc;">
        <div class="muted" style="font-weight:700;">ACADEMICS</div>
        <div style="font-size:20px; font-weight:700; margin-top:4px;">${data.totals.total_max > 0 ? `${data.totals.overall_percentage}% (${esc(data.totals.overall_grade)})` : 'No Exams Yet'}</div>
        <div class="muted">${data.subjects.length} graded assessment(s)</div>
      </div>
    </div>
    ${
      !data.fees_redacted
        ? `<div style="margin-top:14px; padding:12px; border:1px solid var(--border); border-radius:8px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <strong>Fee Summary (${data.invoices.length} invoices)</strong>
              <span class="badge badge-${totalDue > 0 ? 'overdue' : 'paid'}">${totalDue > 0 ? `Pending: ${fmtMoney(totalDue)}` : 'All Dues Cleared'}</span>
            </div>
            ${
              data.invoices.slice(0, 5).map((i) => `<div style="display:flex; justify-content:space-between; font-size:12.5px; padding:3px 0; border-bottom:1px solid #f1f5f9;"><span>${esc(i.title)}</span><span><strong>${fmtMoney(i.balance_amount)}</strong> due</span></div>`).join('') ||
              '<div class="muted">No invoices generated</div>'
            }
          </div>`
        : ''
    }`
  );
};

window.openStudentIdCardModal = async function (admissionId) {
  const data = await api(`/api/admissions/${admissionId}`);
  const a = data.admission;
  const s = state.settings;
  const accent = s.primary_color || '#2563eb';
  const initials = (a.student_name || 'ST').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  openModal(
    `Student ID Card — ${a.application_no}`,
    `<div style="max-width:360px; margin:0 auto; border:2px solid ${esc(accent)}; border-radius:14px; overflow:hidden; background:#fff; box-shadow:0 8px 24px rgba(0,0,0,0.12);">
      <div style="background:${esc(accent)}; color:#fff; padding:14px; display:flex; align-items:center; gap:10px;">
        ${s.logo_url ? `<img src="${esc(s.logo_url)}" style="width:40px;height:40px;object-fit:cover;border-radius:8px;background:#fff;flex-shrink:0;" alt="Logo"/>` : ''}
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:14px;">${esc(s.school_name)}</div>
          <div style="font-size:11px; opacity:0.9;">STUDENT IDENTITY CARD · AY ${esc(a.academic_batch || s.academic_year)}</div>
        </div>
        ${s.emblem_url ? `<img src="${esc(s.emblem_url)}" style="width:34px;height:34px;object-fit:contain;background:rgba(255,255,255,0.92);border-radius:6px;padding:2px;flex-shrink:0;" alt="Emblem"/>` : ''}
      </div>
      <div style="padding:16px; display:flex; gap:14px; align-items:center;">
        <div style="width:70px; height:84px; border-radius:10px; border:1px solid #cbd5e1; background:#f1f5f9; display:grid; place-items:center; font-size:22px; font-weight:700; color:#334155; flex-shrink:0;">${esc(initials)}</div>
        <div style="font-size:12.5px; line-height:1.55;">
          <div style="font-size:16px; font-weight:700; color:#0f172a;">${esc(a.student_name)}</div>
          <div><strong>ID:</strong> <code>${esc(a.application_no)}</code></div>
          <div><strong>Class:</strong> ${esc(a.grade)}</div>
          <div><strong>Parent:</strong> ${esc(a.parent_name)}</div>
          <div><strong>Phone:</strong> ${esc(a.parent_phone)}</div>
        </div>
      </div>
      <div style="padding:10px 14px; background:#f8fafc; border-top:1px solid #e2e8f0; font-size:11px; color:#475569; display:flex; justify-content:space-between;">
        <span>${esc(s.school_address || 'Campus Office')}</span>
        <strong>Principal</strong>
      </div>
    </div>
    <div class="form-actions no-print" style="margin-top:16px;">
      <button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button>
      <button type="button" class="btn btn-primary" onclick="printCurrentModal()">Print ID Card</button>
    </div>`
  );
};

window.openStaffIdCardModal = function (staffId) {
  const st = state.hrStaff.find((x) => Number(x.id) === Number(staffId));
  if (!st) return;
  const s = state.settings;
  const accent = s.primary_color || '#0f172a';
  const initials = (st.full_name || 'EM').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  openModal(
    `Staff ID Card — ${st.emp_code}`,
    `<div style="max-width:360px; margin:0 auto; border:2px solid ${esc(accent)}; border-radius:14px; overflow:hidden; background:#fff; box-shadow:0 8px 24px rgba(0,0,0,0.12);">
      <div style="background:${esc(accent)}; color:#fff; padding:14px; display:flex; align-items:center; gap:10px;">
        ${s.logo_url ? `<img src="${esc(s.logo_url)}" style="width:40px;height:40px;object-fit:cover;border-radius:8px;background:#fff;flex-shrink:0;" alt="Logo"/>` : ''}
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:14px;">${esc(s.school_name)}</div>
          <div style="font-size:11px; opacity:0.9;">FACULTY &amp; STAFF IDENTITY CARD</div>
        </div>
        ${s.emblem_url ? `<img src="${esc(s.emblem_url)}" style="width:34px;height:34px;object-fit:contain;background:rgba(255,255,255,0.92);border-radius:6px;padding:2px;flex-shrink:0;" alt="Emblem"/>` : ''}
      </div>
      <div style="padding:16px; display:flex; gap:14px; align-items:center;">
        <div style="width:70px; height:84px; border-radius:10px; border:1px solid #cbd5e1; background:#f1f5f9; display:grid; place-items:center; font-size:22px; font-weight:700; color:#334155; flex-shrink:0;">${esc(initials)}</div>
        <div style="font-size:12.5px; line-height:1.55;">
          <div style="font-size:16px; font-weight:700; color:#0f172a;">${esc(st.full_name)}</div>
          <div><strong>Emp ID:</strong> <code>${esc(st.emp_code)}</code></div>
          <div><strong>Role:</strong> ${esc(st.designation)}</div>
          <div><strong>Dept:</strong> ${esc(st.department)}</div>
          <div><strong>Phone:</strong> ${esc(st.phone || '—')}</div>
        </div>
      </div>
      <div style="padding:10px 14px; background:#f8fafc; border-top:1px solid #e2e8f0; font-size:11px; color:#475569; display:flex; justify-content:space-between;">
        <span>Joined: ${fmtDate(st.joining_date)}</span>
        <strong>Authorized</strong>
      </div>
    </div>
    <div class="form-actions no-print" style="margin-top:16px;">
      <button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button>
      <button type="button" class="btn btn-primary" onclick="printCurrentModal()">Print Staff ID</button>
    </div>`
  );
};

/* ================= TIMETABLE, HOMEWORK & NOTICES ================= */
async function loadAcademicsView() {
  document.querySelectorAll('[data-acad-tab]').forEach((t) => {
    t.classList.toggle('active', t.dataset.acadTab === state.activeAcadTab);
  });
  document.getElementById('acad-panel-timetable').style.display = state.activeAcadTab === 'timetable' ? '' : 'none';
  document.getElementById('acad-panel-homework').style.display = state.activeAcadTab === 'homework' ? '' : 'none';
  document.getElementById('acad-panel-notices').style.display = state.activeAcadTab === 'notices' ? '' : 'none';

  if (state.activeAcadTab === 'timetable') await loadTimetableGrid();
  else if (state.activeAcadTab === 'homework') await loadHomeworkList();
  else await loadNoticesList();
}

async function loadTimetableGrid() {
  const gradeEl = document.getElementById('tt-grade-select');
  const grade = gradeEl?.value || 'Grade 5';
  if (gradeEl && gradeEl.value !== grade) gradeEl.value = grade;
  const { slots } = await api(`/api/timetable?grade=${encodeURIComponent(grade)}`);
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const periods = [1, 2, 3, 4, 5, 6];
  const canWrite = hasPerm('exams:write');

  const slotMap = new Map();
  for (const sl of slots) {
    slotMap.set(`${sl.day_of_week}::${sl.period_no}`, sl);
  }

  document.getElementById('tt-grid-wrap').innerHTML = `
    <table class="table">
      <thead>
        <tr>
          <th>Period</th>
          ${days.map((d) => `<th>${d}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${periods
          .map(
            (p) => `
          <tr>
            <td><strong>P${p}</strong></td>
            ${days
              .map((d) => {
                const sl = slotMap.get(`${d}::${p}`);
                if (!sl) return '<td class="muted">—</td>';
                return `<td>
                  <div class="tt-cell">
                    <strong>${esc(sl.subject)}</strong>
                    ${sl.start_time ? `<div class="muted">${esc(sl.start_time)}${sl.end_time ? `-${esc(sl.end_time)}` : ''}</div>` : ''}
                    ${sl.teacher_name ? `<div class="muted">${esc(sl.teacher_name)}</div>` : ''}
                    ${sl.room_no ? `<div class="muted">${esc(sl.room_no)}</div>` : ''}
                    ${canWrite ? `<button type="button" class="btn btn-sm btn-ghost" style="padding:2px 4px; color:#dc2626;" onclick="deleteTimetableSlotRecord(${sl.id})">Remove</button>` : ''}
                  </div>
                </td>`;
              })
              .join('')}
          </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
}

function openNewTimetableSlotModal() {
  const defaultGrade = document.getElementById('tt-grade-select')?.value || 'Grade 5';
  const gradeOpts = GRADES.map((g) => `<option value="${esc(g)}" ${g === defaultGrade ? 'selected' : ''}>${esc(g)}</option>`).join('');
  openModal(
    'Add / Update Timetable Period',
    `<form id="new-tt-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row"><label>Class / Grade *</label><select name="grade" class="input" required>${gradeOpts}</select></div>
        <div class="form-row"><label>Day of Week *</label>
          <select name="day_of_week" class="input" required>
            <option>Monday</option><option>Tuesday</option><option>Wednesday</option><option>Thursday</option><option>Friday</option><option>Saturday</option>
          </select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row"><label>Period No (1-8) *</label><input type="number" name="period_no" class="input" min="1" max="8" value="1" required /></div>
        <div class="form-row"><label>Subject *</label><input type="text" name="subject" class="input" placeholder="e.g. Mathematics" required /></div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row"><label>Start Time</label><input type="text" name="start_time" class="input" placeholder="09:00" /></div>
        <div class="form-row"><label>End Time</label><input type="text" name="end_time" class="input" placeholder="09:45" /></div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row"><label>Teacher Name</label><input type="text" name="teacher_name" class="input" placeholder="e.g. Ms. Priya Menon" /></div>
        <div class="form-row"><label>Room No</label><input type="text" name="room_no" class="input" placeholder="e.g. Room 201" /></div>
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Period</button>
      </div>
    </form>`
  );

  document.getElementById('new-tt-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/timetable', {
        method: 'POST',
        body: JSON.stringify({
          grade: fd.get('grade'),
          day_of_week: fd.get('day_of_week'),
          period_no: Number(fd.get('period_no')),
          start_time: fd.get('start_time'),
          end_time: fd.get('end_time'),
          subject: fd.get('subject'),
          teacher_name: fd.get('teacher_name'),
          room_no: fd.get('room_no'),
        }),
      });
      closeModal();
      document.getElementById('tt-grade-select').value = String(fd.get('grade'));
      toast('Timetable slot saved', 'success');
      await loadTimetableGrid();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.deleteTimetableSlotRecord = async function (id) {
  await api(`/api/timetable/${id}`, { method: 'DELETE' });
  toast('Period removed', 'success');
  await loadTimetableGrid();
};

async function loadHomeworkList() {
  const grade = document.getElementById('hw-grade-filter')?.value || '';
  const q = grade ? `?grade=${encodeURIComponent(grade)}` : '';
  const { homework } = await api(`/api/homework${q}`);
  const canWrite = hasPerm('exams:write');
  const tbody = document.querySelector('#homework-table tbody');
  tbody.innerHTML =
    homework
      .map(
        (h) => `
      <tr>
        <td>${fmtDate(h.due_date)}</td>
        <td><strong>${esc(h.grade)}</strong></td>
        <td>${esc(h.subject)}</td>
        <td><strong>${esc(h.title)}</strong><div class="muted">${esc(h.description)}</div></td>
        <td>${esc(h.assigned_by || 'Teacher')}</td>
        <td>${canWrite ? `<button type="button" class="btn btn-sm btn-danger" onclick="deleteHomeworkRecord(${h.id})">Delete</button>` : ''}</td>
      </tr>`
      )
      .join('') || '<tr><td colspan="6" class="muted">No homework assignments posted</td></tr>';
}

function openNewHomeworkModal() {
  const gradeOpts = GRADES.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  openModal(
    'Post Class Homework / Assignment',
    `<form id="new-hw-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row"><label>Grade *</label><select name="grade" class="input" required>${gradeOpts}</select></div>
        <div class="form-row"><label>Subject *</label><input type="text" name="subject" class="input" required placeholder="e.g. Science" /></div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row"><label>Assignment Title *</label><input type="text" name="title" class="input" required placeholder="e.g. Chapter 3 Worksheet" /></div>
        <div class="form-row"><label>Due Date *</label><input type="date" name="due_date" class="input" value="${new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10)}" required /></div>
      </div>
      <div class="form-row"><label>Instructions / Details</label><textarea name="description" class="input" rows="3"></textarea></div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Post Homework</button>
      </div>
    </form>`
  );
  document.getElementById('new-hw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/homework', {
        method: 'POST',
        body: JSON.stringify({
          grade: fd.get('grade'),
          subject: fd.get('subject'),
          title: fd.get('title'),
          due_date: fd.get('due_date'),
          description: fd.get('description'),
        }),
      });
      closeModal();
      toast('Homework posted', 'success');
      await loadHomeworkList();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.deleteHomeworkRecord = async function (id) {
  await api(`/api/homework/${id}`, { method: 'DELETE' });
  toast('Homework deleted', 'success');
  await loadHomeworkList();
};

async function loadNoticesList() {
  const cat = document.getElementById('notice-cat-filter')?.value || '';
  const q = cat ? `?category=${encodeURIComponent(cat)}` : '';
  const { notices } = await api(`/api/notices${q}`);
  const canDel = hasPerm('admissions:write') || hasPerm('exams:write');
  document.getElementById('notices-list-wrap').innerHTML =
    notices
      .map(
        (n) => `
      <div class="notice-card">
        <div class="notice-card-head">
          <strong>${esc(n.title)}</strong>
          <div class="btn-group">
            <span class="badge badge-${n.category === 'holiday' ? 'overdue' : n.category === 'exam' ? 'approved' : 'applied'}">${esc(n.category.toUpperCase())}</span>
            ${canDel ? `<button type="button" class="btn btn-sm btn-danger" onclick="deleteNoticeRecord(${n.id})">Delete</button>` : ''}
          </div>
        </div>
        <div style="font-size:13px; color:#334155;">${esc(n.body)}</div>
        <div class="muted" style="margin-top:6px;">${n.event_date ? `Event Date: ${esc(n.event_date)} · ` : ''}${n.target_grade ? `Target: ${esc(n.target_grade)} · ` : 'All Grades · '}Posted by ${esc(n.created_by || 'Admin')} on ${fmtDate(n.created_at)}</div>
      </div>`
      )
      .join('') || '<div class="muted">No school notices found.</div>';
}

function openNewNoticeModal() {
  const gradeOpts = '<option value="">All Grades (Whole School)</option>' + GRADES.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  openModal(
    'Post School Notice / Event',
    `<form id="new-notice-form" class="stack-form">
      <div class="form-row"><label>Notice Title *</label><input type="text" name="title" class="input" required placeholder="e.g. Annual Sports Day 2026" /></div>
      <div class="grid-2-tight">
        <div class="form-row"><label>Category</label>
          <select name="category" class="input">
            <option value="general">General Circular</option>
            <option value="ptm">Parent-Teacher Meeting</option>
            <option value="exam">Exam Circular</option>
            <option value="holiday">Holiday Notice</option>
            <option value="event">School Event</option>
          </select>
        </div>
        <div class="form-row"><label>Target Audience</label><select name="target_grade" class="input">${gradeOpts}</select></div>
      </div>
      <div class="form-row"><label>Event / Effective Date (optional)</label><input type="date" name="event_date" class="input" /></div>
      <div class="form-row"><label>Message *</label><textarea name="body" class="input" rows="3" required></textarea></div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Publish Notice</button>
      </div>
    </form>`
  );
  document.getElementById('new-notice-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/notices', {
        method: 'POST',
        body: JSON.stringify({
          title: fd.get('title'),
          category: fd.get('category'),
          target_grade: fd.get('target_grade'),
          event_date: fd.get('event_date'),
          body: fd.get('body'),
        }),
      });
      closeModal();
      toast('Notice published to dashboard & board', 'success');
      await loadNoticesList();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.deleteNoticeRecord = async function (id) {
  await api(`/api/notices/${id}`, { method: 'DELETE' });
  toast('Notice deleted', 'success');
  await loadNoticesList();
};

async function fetchFeesByAdmissionNo(rawAppNo) {
  const appNo = String(rawAppNo || '').trim();
  if (!appNo) return;
  const result = await api(`/api/fees/by-admission/${encodeURIComponent(appNo)}`);
  state.lookupApplicationNo = result.admission.application_no;
  state.lookupResult = result;
  document.getElementById('fee-adm-no-input').value = result.admission.application_no;
  renderFeeLookupResult();
}

function clearFeeLookup() {
  state.lookupApplicationNo = '';
  state.lookupResult = null;
  document.getElementById('fee-adm-no-input').value = '';
  const box = document.getElementById('fee-lookup-result');
  box.style.display = 'none';
  box.innerHTML = '';
}

function renderFeeLookupResult() {
  const box = document.getElementById('fee-lookup-result');
  const data = state.lookupResult;
  if (!data) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }

  const a = data.admission;
  const t = data.totals;
  const invoicedTitles = new Set(data.invoices.map((i) => i.title.toLowerCase()));
  const missingStructures = data.grade_structures.filter(
    (s) => !invoicedTitles.has(s.title.toLowerCase())
  );

  box.style.display = 'block';
  box.innerHTML = `
    <div style="border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: #f8fafc;">
      <div class="toolbar" style="margin-bottom: 12px;">
        <div>
          <strong style="font-size: 15px;">${esc(a.student_name)}</strong>
          <code style="margin-left: 6px;">${esc(a.application_no)}</code>
          <span class="badge badge-${esc(a.status)}" style="margin-left: 6px;">${esc(a.status.replace('_', ' '))}</span>
          <div class="muted" style="margin-top: 2px;">
            Class: <strong>${esc(a.grade)}</strong> · Parent: ${esc(a.parent_name)} · WhatsApp: ${esc(a.whatsapp_number)}
          </div>
        </div>
        <div class="btn-group">
          <button type="button" class="btn btn-sm btn-primary" onclick="openAddSpecialFeeModal(${a.id})">+ Add Special Fee</button>
          ${
            missingStructures.length > 0
              ? `<button type="button" class="btn btn-sm btn-secondary" onclick="generateMissingFeesFromLookup(${a.id})">+ Generate Missing Class Fees (${missingStructures.length})</button>`
              : ''
          }
        </div>
      </div>

      <div class="kpi-grid" style="margin-bottom: 12px;">
        <div class="kpi-card"><div class="kpi-label">Net Billed</div><div class="kpi-value" style="font-size: 20px;">${fmtMoney(t.net_billed)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Paid</div><div class="kpi-value" style="font-size: 20px; color: #15803d;">${fmtMoney(t.total_paid)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Pending Balance</div><div class="kpi-value" style="font-size: 20px; color: ${t.total_balance > 0 ? '#dc2626' : '#15803d'};">${fmtMoney(t.total_balance)}</div></div>
      </div>

      <div style="margin-bottom: 12px;">
        <strong>Student Fee Invoices (${data.invoices.length})</strong>
        <div class="table-wrap" style="margin-top: 6px; background: #fff; border-radius: 8px; border: 1px solid var(--border);">
          <table class="table">
            <thead>
              <tr>
                <th>Invoice No</th>
                <th>Fee Title</th>
                <th class="num">Net</th>
                <th class="num">Paid</th>
                <th class="num">Balance</th>
                <th>Due Date</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                data.invoices
                  .map(
                    (inv) => `
                  <tr>
                    <td><code>${esc(inv.invoice_no)}</code></td>
                    <td>${esc(inv.title)}</td>
                    <td class="num">${fmtMoney(inv.total_amount - inv.discount_amount)}</td>
                    <td class="num">${fmtMoney(inv.paid_amount)}</td>
                    <td class="num"><strong>${fmtMoney(inv.balance_amount)}</strong></td>
                    <td>${fmtDate(inv.due_date)}</td>
                    <td><span class="badge badge-${esc(inv.status)}">${esc(inv.status)}</span></td>
                    <td>
                      <div class="btn-group">
                        ${
                          inv.balance_amount > 0
                            ? `<button type="button" class="btn btn-sm btn-primary" onclick="openCollectPaymentModal(${inv.id})">Collect</button>
                               <button type="button" class="btn btn-sm btn-whatsapp" onclick="sendInvoiceReminder(${inv.id})" title="Send WhatsApp Reminder">💬</button>
                               <button type="button" class="btn btn-sm btn-secondary" onclick="sendInvoiceEmailReminder(${inv.id})" title="Send Email Reminder">📧</button>`
                            : '<span class="muted">Settled</span>'
                        }
                        <button type="button" class="btn btn-sm btn-secondary" onclick="openEditInvoiceModal(${inv.id})">Edit</button>
                      </div>
                    </td>
                  </tr>`
                  )
                  .join('') || '<tr><td colspan="8" class="muted">No invoices generated yet for this student.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="grid-2" style="gap: 12px;">
        <div>
          <strong>${esc(a.grade)} Fee Structure (${data.grade_structures.length})</strong>
          <div class="table-wrap" style="margin-top: 6px; background: #fff; border-radius: 8px; border: 1px solid var(--border);">
            <table class="table">
              <thead><tr><th>Fee Item</th><th>Frequency</th><th class="num">Amount</th></tr></thead>
              <tbody>
                ${
                  data.grade_structures
                    .map(
                      (s) => `<tr><td>${esc(s.title)}</td><td>${esc(s.frequency.replace('_', ' '))}</td><td class="num">${fmtMoney(s.amount)}</td></tr>`
                    )
                    .join('') || '<tr><td colspan="3" class="muted">No fee structure configured for this class</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <strong>Payment Receipts (${data.payments.length})</strong>
          <div class="table-wrap" style="margin-top: 6px; background: #fff; border-radius: 8px; border: 1px solid var(--border);">
            <table class="table">
              <thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th class="num">Amount</th><th></th></tr></thead>
              <tbody>
                ${
                  data.payments
                    .map(
                      (p) => `<tr><td><code>${esc(p.receipt_no)}</code></td><td>${fmtDate(p.paid_at)}</td><td>${esc(p.payment_method.toUpperCase())}</td><td class="num"><strong>${fmtMoney(p.amount)}</strong></td><td><button type="button" class="btn btn-sm btn-secondary" onclick="openReceiptModal(${p.id})">Print</button></td></tr>`
                    )
                    .join('') || '<tr><td colspan="5" class="muted">No payments yet</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

window.generateMissingFeesFromLookup = async function (admissionId) {
  try {
    const res = await api(`/api/fees/invoices/generate/${admissionId}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    toast(`Generated ${res.count} fee invoice(s)`, 'success');
    if (state.lookupApplicationNo) {
      await fetchFeesByAdmissionNo(state.lookupApplicationNo);
    }
    await loadFeesView();
  } catch (err) {
    toast(err.message, 'error');
  }
};

/* ================= FEES & PAYMENTS ================= */
async function loadFeesView() {
  if (state.activeFeeTab === 'invoices') await loadInvoices();
  else if (state.activeFeeTab === 'payments') await loadPayments();
  else if (state.activeFeeTab === 'structures') await loadStructures();
}

async function loadInvoices() {
  const q = new URLSearchParams();
  const search = document.getElementById('inv-search').value.trim();
  const grade = document.getElementById('inv-filter-grade').value;
  const status = document.getElementById('inv-filter-status').value;
  if (search) q.set('search', search);
  if (grade) q.set('grade', grade);
  if (status) q.set('status', status);

  const { invoices } = await api(`/api/fees/invoices?${q.toString()}`);
  state.invoices = invoices;

  const tbody = document.querySelector('#invoices-table tbody');
  tbody.innerHTML =
    invoices
      .map(
        (inv) => `
      <tr>
        <td><code>${esc(inv.invoice_no)}</code></td>
        <td><strong>${esc(inv.student_name)}</strong><div class="muted">${esc(inv.application_no)}</div></td>
        <td>${esc(inv.grade)}</td>
        <td>${esc(inv.title)}</td>
        <td class="num">${fmtMoney(inv.total_amount - inv.discount_amount)}</td>
        <td class="num">${fmtMoney(inv.paid_amount)}</td>
        <td class="num"><strong>${fmtMoney(inv.balance_amount)}</strong></td>
        <td>${fmtDate(inv.due_date)}</td>
        <td><span class="badge badge-${esc(inv.status)}">${esc(inv.status)}</span></td>
        <td>
          <div class="btn-group">
            ${
              inv.balance_amount > 0
                ? `<button class="btn btn-sm btn-primary" onclick="openCollectPaymentModal(${inv.id})">Collect</button>
                   <button class="btn btn-sm btn-whatsapp" onclick="sendInvoiceReminder(${inv.id})" title="Send WhatsApp Fee Reminder">💬</button>
                   <button class="btn btn-sm btn-secondary" onclick="sendInvoiceEmailReminder(${inv.id})" title="Send Email Fee Reminder">📧</button>`
                : '<span class="muted">Settled</span>'
            }
            <button class="btn btn-sm btn-secondary" onclick="openEditInvoiceModal(${inv.id})">Edit</button>
          </div>
        </td>
      </tr>`
      )
      .join('') || '<tr><td colspan="10" class="muted">No invoices found</td></tr>';
}

async function loadPayments() {
  const q = new URLSearchParams();
  const method = document.getElementById('pay-filter-method').value;
  const search = document.getElementById('pay-search-adm').value.trim();
  if (method) q.set('payment_method', method);
  if (search) q.set('search', search);
  const qs = q.toString();
  const { payments } = await api(`/api/fees/payments${qs ? `?${qs}` : ''}`);
  state.payments = payments;

  const tbody = document.querySelector('#payments-table tbody');
  tbody.innerHTML =
    payments
      .map(
        (p) => `
      <tr>
        <td><code>${esc(p.receipt_no)}</code></td>
        <td>${fmtDate(p.paid_at)}</td>
        <td>${esc(p.student_name)}</td>
        <td>${esc(p.grade)}</td>
        <td><code>${esc(p.invoice_no)}</code> ${esc(p.invoice_title)}</td>
        <td>${esc(p.payment_method.toUpperCase())}</td>
        <td>${esc(p.reference_no || '—')}</td>
        <td class="num"><strong>${fmtMoney(p.amount)}</strong></td>
        <td><button class="btn btn-sm btn-secondary" onclick="openReceiptModal(${p.id})">🖨 Receipt</button></td>
      </tr>`
      )
      .join('') || '<tr><td colspan="9" class="muted">No payments recorded</td></tr>';
}

async function loadStructures() {
  const { structures } = await api('/api/fees/structures');
  state.structures = structures;

  const tbody = document.querySelector('#structures-table tbody');
  tbody.innerHTML =
    structures
      .map(
        (s) => `
      <tr>
        <td><strong>${esc(s.grade)}</strong></td>
        <td>${esc(s.title)}</td>
        <td>${esc(s.frequency.replace('_', ' '))}</td>
        <td class="num">${fmtMoney(s.amount)}</td>
        <td><button class="btn btn-sm btn-danger" onclick="removeStructure(${s.id})">Delete</button></td>
      </tr>`
      )
      .join('') || '<tr><td colspan="5" class="muted">No fee structures</td></tr>';
}

window.removeStructure = async function (id) {
  try {
    await api(`/api/fees/structures/${id}`, { method: 'DELETE' });
    toast('Fee structure removed', 'success');
    await loadStructures();
  } catch (err) {
    toast(err.message, 'error');
  }
};

async function openNewInvoiceModal() {
  const { admissions } = await api('/api/admissions');
  const options = admissions
    .map(
      (a) =>
        `<option value="${a.id}">${esc(a.student_name)} (${esc(a.grade)} — ${esc(a.application_no)})</option>`
    )
    .join('');

  const defaultDue = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  openModal(
    'Create Fee Invoice',
    `<form id="new-inv-form" class="stack-form">
      <div class="form-row">
        <label>Student *</label>
        <select name="admission_id" class="input" required>${options}</select>
      </div>
      <div class="form-row">
        <label>Fee Title *</label>
        <input type="text" name="title" class="input" placeholder="e.g. Tuition Fee - Term 2" required />
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Total Amount *</label>
          <input type="number" name="total_amount" class="input" min="1" step="0.01" required />
        </div>
        <div class="form-row">
          <label>Discount</label>
          <input type="number" name="discount_amount" class="input" min="0" step="0.01" value="0" />
        </div>
      </div>
      <div class="form-row">
        <label>Due Date *</label>
        <input type="date" name="due_date" class="input" value="${defaultDue}" required />
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Create Invoice</button>
      </div>
    </form>`
  );

  document.getElementById('new-inv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const { invoice } = await api('/api/fees/invoices', {
        method: 'POST',
        body: JSON.stringify({
          admission_id: Number(fd.get('admission_id')),
          title: fd.get('title'),
          total_amount: Number(fd.get('total_amount')),
          discount_amount: Number(fd.get('discount_amount') || 0),
          due_date: fd.get('due_date'),
        }),
      });
      closeModal();
      toast(`Created invoice ${invoice.invoice_no}`, 'success');
      if (state.lookupApplicationNo) {
        await fetchFeesByAdmissionNo(state.lookupApplicationNo);
      }
      await loadInvoices();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.openAddSpecialFeeModal = async function (admissionId) {
  let student =
    (state.lookupResult?.admission?.id === admissionId ? state.lookupResult.admission : null) ||
    state.admissions.find((a) => a.id === admissionId);
  if (!student) {
    const res = await api(`/api/admissions/${admissionId}`);
    student = res.admission;
  }

  const defaultDue = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  openModal(
    `Add Special Fee — ${student.student_name}`,
    `<form id="special-fee-form" class="stack-form">
      <div class="muted">
        Student: <strong>${esc(student.student_name)}</strong> (<code>${esc(student.application_no)}</code>) · Class: <strong>${esc(student.grade)}</strong>
      </div>
      <div class="form-row">
        <label>Special Fee Type (Preset)</label>
        <select id="sf-preset" class="input">
          <option value="Transport / Bus Fee">Transport / Bus Fee</option>
          <option value="Hostel Fee">Hostel Fee</option>
          <option value="Special Coaching Fee">Special Coaching Fee</option>
          <option value="Sports / Activity Fee">Sports / Activity Fee</option>
          <option value="Exam / Certification Fee">Exam / Certification Fee</option>
          <option value="Late Fee / Fine">Late Fee / Fine</option>
          <option value="Lab / Breakage Fee">Lab / Breakage Fee</option>
          <option value="">Custom Special Fee</option>
        </select>
      </div>
      <div class="form-row">
        <label>Fee Title *</label>
        <input type="text" name="title" id="sf-title" class="input" value="Transport / Bus Fee" required />
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Amount *</label>
          <input type="number" name="total_amount" class="input" min="1" step="0.01" required />
        </div>
        <div class="form-row">
          <label>Discount / Concession</label>
          <input type="number" name="discount_amount" class="input" min="0" step="0.01" value="0" />
        </div>
      </div>
      <div class="form-row">
        <label>Due Date *</label>
        <input type="date" name="due_date" class="input" value="${defaultDue}" required />
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="sendWhatsAppNotice" checked />
        Send WhatsApp fee notice to parent (${esc(student.whatsapp_number || student.parent_phone)})
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="sendEmailNotice" ${student.parent_email ? 'checked' : ''} />
        Send Email fee notice to parent (${esc(student.parent_email || 'no email on file')})
      </label>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Add Special Fee</button>
      </div>
    </form>`
  );

  document.getElementById('sf-preset').addEventListener('change', (e) => {
    const titleEl = document.getElementById('sf-title');
    titleEl.value = e.target.value;
    if (!e.target.value) titleEl.focus();
  });

  document.getElementById('special-fee-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/fees/invoices', {
        method: 'POST',
        body: JSON.stringify({
          admission_id: admissionId,
          title: fd.get('title'),
          total_amount: Number(fd.get('total_amount')),
          discount_amount: Number(fd.get('discount_amount') || 0),
          due_date: fd.get('due_date'),
          sendWhatsAppNotice: fd.get('sendWhatsAppNotice') === 'on',
          sendEmailNotice: fd.get('sendEmailNotice') === 'on',
        }),
      });
      closeModal();
      toast(
        `Special fee "${res.invoice.title}" added (${res.invoice.invoice_no})`,
        'success',
        state.settings.whatsapp_mode === 'mock' ? res.whatsapp_message?.wa_me_link || '' : ''
      );
      if (state.lookupApplicationNo) {
        await fetchFeesByAdmissionNo(state.lookupApplicationNo);
      }
      if (state.activeView === 'fees') {
        await loadFeesView();
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.openEditInvoiceModal = function (invoiceId) {
  const inv =
    state.invoices.find((i) => i.id === invoiceId) ||
    state.lookupResult?.invoices?.find((i) => i.id === invoiceId);
  if (!inv) return;

  openModal(
    `Edit Fee — ${inv.invoice_no}`,
    `<form id="edit-inv-form" class="stack-form">
      <div class="muted">
        Student: <strong>${esc(inv.student_name)}</strong> (${esc(inv.grade)}) · Already Paid: <strong>${fmtMoney(inv.paid_amount)}</strong>
      </div>
      <div class="form-row">
        <label>Fee Title *</label>
        <input type="text" name="title" class="input" value="${esc(inv.title)}" required />
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Total Amount *</label>
          <input type="number" name="total_amount" class="input" value="${inv.total_amount}" min="1" step="0.01" required />
        </div>
        <div class="form-row">
          <label>Discount / Concession</label>
          <input type="number" name="discount_amount" class="input" value="${inv.discount_amount}" min="0" step="0.01" />
        </div>
      </div>
      <div class="form-row">
        <label>Due Date *</label>
        <input type="date" name="due_date" class="input" value="${fmtDate(inv.due_date)}" required />
      </div>
      <div class="form-actions">
        ${
          inv.paid_amount === 0
            ? `<button type="button" class="btn btn-danger" onclick="deleteUnpaidInvoice(${inv.id})">Delete Invoice</button>`
            : ''
        }
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Changes</button>
      </div>
    </form>`
  );

  document.getElementById('edit-inv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api(`/api/fees/invoices/${inv.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: fd.get('title'),
          total_amount: Number(fd.get('total_amount')),
          discount_amount: Number(fd.get('discount_amount') || 0),
          due_date: fd.get('due_date'),
        }),
      });
      closeModal();
      toast(`Updated invoice ${inv.invoice_no}`, 'success');
      if (state.lookupApplicationNo) {
        await fetchFeesByAdmissionNo(state.lookupApplicationNo);
      }
      await loadFeesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.deleteUnpaidInvoice = async function (invoiceId) {
  try {
    await api(`/api/fees/invoices/${invoiceId}`, { method: 'DELETE' });
    closeModal();
    toast('Unpaid invoice deleted', 'success');
    if (state.lookupApplicationNo) {
      await fetchFeesByAdmissionNo(state.lookupApplicationNo);
    }
    await loadFeesView();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.openCollectPaymentModal = function (invoiceId) {
  const inv =
    state.invoices.find((i) => i.id === invoiceId) ||
    state.lookupResult?.invoices?.find((i) => i.id === invoiceId);
  if (!inv) return;
  openModal(
    `Collect Fee — ${inv.invoice_no}`,
    `<form id="collect-pay-form" class="stack-form">
      <div class="muted">Student: <strong>${esc(inv.student_name)}</strong> (${esc(inv.grade)}) · Pending: <strong>${fmtMoney(inv.balance_amount)}</strong></div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Amount *</label>
          <input type="number" name="amount" class="input" value="${inv.balance_amount}" min="1" max="${inv.balance_amount}" step="0.01" required />
        </div>
        <div class="form-row">
          <label>Payment Method *</label>
          <select name="payment_method" class="input">
            <option value="upi">UPI</option>
            <option value="cash">Cash</option>
            <option value="bank_transfer">Bank Transfer</option>
            <option value="card">Card</option>
            <option value="cheque">Cheque</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <label>Reference / Transaction No</label>
        <input type="text" name="reference_no" class="input" placeholder="e.g. UPI-9910293" />
      </div>
      <div class="form-row">
        <label>Notes</label>
        <input type="text" name="notes" class="input" />
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="sendWhatsAppReceipt" checked />
        Send official WhatsApp fee receipt to parent (${esc(inv.whatsapp_number)})
      </label>
      <label class="checkbox-row">
        <input type="checkbox" name="sendEmailReceipt" ${inv.parent_email ? 'checked' : ''} />
        Send official Email fee receipt to parent (${esc(inv.parent_email || 'no email on file')})
      </label>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Record Payment</button>
      </div>
    </form>`
  );

  document.getElementById('collect-pay-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/fees/payments', {
        method: 'POST',
        body: JSON.stringify({
          invoice_id: invoiceId,
          amount: Number(fd.get('amount')),
          payment_method: fd.get('payment_method'),
          reference_no: fd.get('reference_no'),
          notes: fd.get('notes'),
          sendWhatsAppReceipt: fd.get('sendWhatsAppReceipt') === 'on',
          sendEmailReceipt: fd.get('sendEmailReceipt') === 'on',
        }),
      });
      closeModal();
      toast(
        `Payment recorded (${res.payment.receipt_no})`,
        'success',
        state.settings.whatsapp_mode === 'mock' ? res.whatsapp_message?.wa_me_link || '' : ''
      );
      if (state.lookupApplicationNo) {
        await fetchFeesByAdmissionNo(state.lookupApplicationNo);
      }
      await loadFeesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.openReceiptModal = function (paymentId) {
  const p =
    state.payments.find((x) => x.id === paymentId) ||
    state.lookupResult?.payments?.find((x) => x.id === paymentId);
  if (!p) return;

  const s = state.settings;
  const receiptContact = [
    s.school_phone ? `Tel: ${esc(s.school_phone)}` : '',
    s.school_email ? esc(s.school_email) : '',
    s.school_website ? esc(s.school_website) : '',
  ]
    .filter(Boolean)
    .join(' · ');

  openModal(
    `Fee Receipt — ${p.receipt_no}`,
    `<div style="border:1px solid var(--border); border-radius:10px; padding:18px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:14px;">
        <div style="display:flex; align-items:flex-start; gap:12px;">
          ${
            s.logo_url
              ? `<img src="${esc(s.logo_url)}" alt="${esc(s.school_name)}" style="width:48px;height:48px;border-radius:10px;object-fit:cover;border:1px solid var(--border);flex-shrink:0;" />`
              : ''
          }
          <div>
            <strong style="font-size:17px;">${esc(s.school_name)}</strong>
            <div class="muted">Academic Year: ${esc(s.academic_year)}</div>
            ${s.school_address ? `<div class="muted">${esc(s.school_address)}</div>` : ''}
            ${receiptContact ? `<div class="muted">${receiptContact}</div>` : ''}
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:10px; flex-shrink:0;">
          ${s.emblem_url ? `<img src="${esc(s.emblem_url)}" alt="School Emblem" style="width:44px;height:44px;object-fit:contain;" />` : ''}
          <div style="text-align:right;">
            <div><strong>OFFICIAL FEE RECEIPT</strong></div>
            <code>${esc(p.receipt_no)}</code>
          </div>
        </div>
      </div>
      <hr class="divider" />
      <table class="table" style="margin-bottom:12px;">
        <tbody>
          <tr><td class="muted">Student Name</td><td><strong>${esc(p.student_name)}</strong> (${esc(p.grade)})</td></tr>
          ${p.application_no ? `<tr><td class="muted">Admission No</td><td><code>${esc(p.application_no)}</code></td></tr>` : ''}
          <tr><td class="muted">Invoice</td><td><code>${esc(p.invoice_no)}</code> — ${esc(p.invoice_title)}</td></tr>
          <tr><td class="muted">Payment Date</td><td>${fmtDateTime(p.paid_at)}</td></tr>
          <tr><td class="muted">Payment Method</td><td>${esc(p.payment_method.toUpperCase())} ${p.reference_no ? `(${esc(p.reference_no)})` : ''}</td></tr>
          ${p.notes ? `<tr><td class="muted">Notes</td><td>${esc(p.notes)}</td></tr>` : ''}
          <tr><td class="muted"><strong>Amount Paid</strong></td><td><strong style="font-size:18px; color:#15803d;">${fmtMoney(p.amount)}</strong></td></tr>
        </tbody>
      </table>
      <div class="form-actions no-print">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button>
        <button type="button" class="btn btn-primary" onclick="printReceiptModal()">🖨 Print Receipt</button>
      </div>
    </div>`
  );
};

window.printReceiptModal = function () {
  document.body.classList.add('printing-modal');
  window.print();
  setTimeout(() => document.body.classList.remove('printing-modal'), 300);
};

function openBulkWaQueueModal(title, messages) {
  if (!messages || messages.length === 0) return;
  openModal(
    title,
    `<div class="muted" style="margin-bottom:12px;">
      Click <strong>Open in WhatsApp →</strong> for each parent to send via WhatsApp Web/Desktop:
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>Parent</th><th>Phone</th><th>Action</th></tr></thead>
        <tbody>
          ${messages
            .map(
              (m) => `
            <tr>
              <td><strong>${esc(m.recipient_name)}</strong><div class="muted">${esc(m.message_body.slice(0, 70))}${m.message_body.length > 70 ? '...' : ''}</div></td>
              <td>${esc(m.recipient_phone)}</td>
              <td><a class="btn btn-sm btn-whatsapp" href="${esc(m.wa_me_link)}" target="_blank" rel="noopener" onclick="this.textContent='Opened ✓'; this.classList.remove('btn-whatsapp'); this.classList.add('btn-secondary');">Open in WhatsApp →</a></td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
    <div class="form-actions" style="margin-top:12px;">
      <button type="button" class="btn btn-primary" onclick="closeModal()">Done</button>
    </div>`
  );
}

window.sendInvoiceReminder = async function (invoiceId) {
  try {
    const res = await api(`/api/fees/invoices/${invoiceId}/remind`, { method: 'POST' });
    toast(
      `WhatsApp reminder ${res.whatsapp_message.status} to ${res.whatsapp_message.recipient_name}`,
      res.whatsapp_message.status === 'failed' ? 'error' : 'success',
      state.settings.whatsapp_mode === 'mock' ? res.whatsapp_message.wa_me_link || '' : ''
    );
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.sendInvoiceEmailReminder = async function (invoiceId) {
  try {
    const res = await api(`/api/fees/invoices/${invoiceId}/remind-email`, { method: 'POST' });
    toast(
      `Email reminder ${res.email_message.status} to ${res.email_message.recipient_email}`,
      res.email_message.status === 'failed' ? 'error' : 'success',
      state.settings.email_mode === 'mock' ? res.email_message.mailto_link || '' : '',
      'Open in Email →'
    );
  } catch (err) {
    toast(err.message, 'error');
  }
};

function openBulkEmailQueueModal(title, messages) {
  if (!messages || messages.length === 0) return;
  openModal(
    title,
    `<div class="muted" style="margin-bottom:12px;">
      Click <strong>Open in Email →</strong> for each parent to send via your mail client:
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>Parent</th><th>Email</th><th>Action</th></tr></thead>
        <tbody>
          ${messages
            .map(
              (m) => `
            <tr>
              <td><strong>${esc(m.recipient_name)}</strong><div class="muted">${esc(m.subject)}</div></td>
              <td>${esc(m.recipient_email)}</td>
              <td><a class="btn btn-sm btn-primary" href="${esc(m.mailto_link)}" target="_blank" rel="noopener" onclick="this.textContent='Opened ✓'; this.classList.remove('btn-primary'); this.classList.add('btn-secondary');">Open in Email →</a></td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
    <div class="form-actions" style="margin-top:12px;">
      <button type="button" class="btn btn-primary" onclick="closeModal()">Done</button>
    </div>`
  );
}

/* ================= WHATSAPP HUB ================= */
async function loadWhatsAppView() {
  const [{ admissions }, waRes] = await Promise.all([
    api('/api/admissions'),
    api(
      `/api/whatsapp/messages?${new URLSearchParams({
        search: document.getElementById('wa-search').value.trim(),
        category: document.getElementById('wa-filter-category').value,
      }).toString()}`
    ),
  ]);

  state.admissions = admissions;
  state.whatsappMessages = waRes.messages;

  const select = document.getElementById('wa-student-select');
  const prev = select.value;
  select.innerHTML = '<option value="">-- Custom Recipient --</option>';
  for (const a of admissions) {
    select.innerHTML += `<option value="${a.id}">${esc(a.student_name)} (${esc(a.grade)}) — ${esc(a.parent_name)}</option>`;
  }
  if (prev) select.value = prev;

  const tbody = document.querySelector('#wa-logs-table tbody');
  tbody.innerHTML =
    waRes.messages
      .map(
        (m) => `
      <tr>
        <td>${fmtDateTime(m.sent_at)}</td>
        <td><strong>${esc(m.recipient_name)}</strong><div class="muted">${esc(m.recipient_phone)}</div></td>
        <td>${m.student_name ? `${esc(m.student_name)} <span class="muted">(${esc(m.grade)})</span>` : '—'}</td>
        <td>${esc(m.category.replace('_', ' '))}</td>
        <td>${esc(m.provider)}</td>
        <td><span class="badge badge-${esc(m.status)}">${esc(m.status)}</span>${m.error_message ? `<div class="muted" style="color:#dc2626">${esc(m.error_message)}</div>` : ''}</td>
        <td style="max-width:320px;">${esc(m.message_body)}</td>
        <td>${
          m.wa_me_link
            ? `<a class="btn btn-sm btn-secondary" href="${esc(m.wa_me_link)}" target="_blank" rel="noopener">Open wa.me</a>`
            : '—'
        }</td>
      </tr>`
      )
      .join('') || '<tr><td colspan="8" class="muted">No WhatsApp messages logged</td></tr>';
}

window.openQuickWhatsAppForStudent = async function (admissionId) {
  await switchView('whatsapp');
  const sel = document.getElementById('wa-student-select');
  sel.value = String(admissionId);
  sel.dispatchEvent(new Event('change'));
};

/* ================= EMAIL HUB ================= */
async function loadEmailView() {
  const [{ admissions }, emailRes] = await Promise.all([
    api('/api/admissions'),
    api(
      `/api/email/messages?${new URLSearchParams({
        search: document.getElementById('email-search').value.trim(),
        category: document.getElementById('email-filter-category').value,
      }).toString()}`
    ),
  ]);

  state.admissions = admissions;

  const select = document.getElementById('email-student-select');
  const prev = select.value;
  select.innerHTML = '<option value="">-- Custom Recipient --</option>';
  for (const a of admissions) {
    select.innerHTML += `<option value="${a.id}">${esc(a.student_name)} (${esc(a.grade)}) — ${esc(a.parent_name)}${a.parent_email ? ` (${esc(a.parent_email)})` : ' [No Email]'}</option>`;
  }
  if (prev) select.value = prev;

  const tbody = document.querySelector('#email-logs-table tbody');
  tbody.innerHTML =
    emailRes.messages
      .map(
        (m) => `
      <tr>
        <td>${fmtDateTime(m.sent_at)}</td>
        <td><strong>${esc(m.recipient_name)}</strong><div class="muted">${esc(m.recipient_email)}</div></td>
        <td>${m.student_name ? `${esc(m.student_name)} <span class="muted">(${esc(m.grade)})</span>` : '—'}</td>
        <td>${esc(m.category.replace('_', ' '))}</td>
        <td style="max-width:260px;"><strong>${esc(m.subject)}</strong><div class="muted">${esc(m.message_body.slice(0, 90))}${m.message_body.length > 90 ? '...' : ''}</div></td>
        <td>${esc(m.provider)}</td>
        <td><span class="badge badge-${esc(m.status)}">${esc(m.status)}</span>${m.error_message ? `<div class="muted" style="color:#dc2626">${esc(m.error_message)}</div>` : ''}</td>
        <td>${
          m.mailto_link
            ? `<a class="btn btn-sm btn-secondary" href="${esc(m.mailto_link)}" target="_blank" rel="noopener">Open mailto</a>`
            : '—'
        }</td>
      </tr>`
      )
      .join('') || '<tr><td colspan="8" class="muted">No email messages logged</td></tr>';
}

window.openQuickEmailForStudent = async function (admissionId) {
  await switchView('email');
  const sel = document.getElementById('email-student-select');
  sel.value = String(admissionId);
  sel.dispatchEvent(new Event('change'));
};

/* ================= REPORTS ================= */
function getReportQueryString() {
  const q = new URLSearchParams();
  if (state.activeTenantSlug) q.set('tenant', state.activeTenantSlug);
  const from = document.getElementById('rep-from').value;
  const to = document.getElementById('rep-to').value;
  const grade = document.getElementById('rep-grade').value;
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  if (grade) q.set('grade', grade);
  return q.toString();
}

async function loadReportsView() {
  const qs = getReportQueryString();
  const container = document.getElementById('report-content');
  const tab = state.activeReportTab;

  if (tab === 'summary') {
    const data = await api(`/api/reports/summary?${qs}`);
    container.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Applications</div><div class="kpi-value">${data.admissions.total}</div><div class="kpi-sub">${data.admissions.enrolled} enrolled · ${data.admissions.conversion_rate}% conversion</div></div>
        <div class="kpi-card"><div class="kpi-label">Net Fees Billed</div><div class="kpi-value">${fmtMoney(data.fees.net_billed)}</div><div class="kpi-sub">Discounts: ${fmtMoney(data.fees.total_discount)}</div></div>
        <div class="kpi-card"><div class="kpi-label">Collected</div><div class="kpi-value">${fmtMoney(data.fees.total_collected)}</div><div class="kpi-sub">${data.fees.collection_rate}% collection rate</div></div>
        <div class="kpi-card"><div class="kpi-label">Pending / Overdue</div><div class="kpi-value">${fmtMoney(data.fees.total_pending)}</div><div class="kpi-sub">${data.fees.overdue_count} overdue invoices</div></div>
        <div class="kpi-card"><div class="kpi-label">WhatsApp Activity</div><div class="kpi-value">${data.whatsapp.total}</div><div class="kpi-sub">${data.whatsapp.delivered_or_sent} sent · ${data.whatsapp.failed} failed</div></div>
      </div>
      <div class="card">
        <div class="card-header"><h2>Grade-wise Executive Breakdown</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Grade</th><th>Total Applicants</th><th>Enrolled</th><th class="num">Net Billed</th><th class="num">Collected</th><th class="num">Pending</th></tr></thead>
            <tbody>
              ${
                data.grade_breakdown
                  .map(
                    (g) => `<tr><td><strong>${esc(g.grade)}</strong></td><td>${g.total_students}</td><td>${g.enrolled_students}</td><td class="num">${fmtMoney(g.net_billed)}</td><td class="num">${fmtMoney(g.total_collected)}</td><td class="num"><strong>${fmtMoney(g.total_pending)}</strong></td></tr>`
                  )
                  .join('') || '<tr><td colspan="6" class="muted">No records</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`;
  } else if (tab === 'admissions') {
    const data = await api(`/api/reports/admissions?${qs}`);
    container.innerHTML = `
      <div class="card">
        <div class="card-header"><h2>Admissions by Grade</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Grade</th><th>Total</th><th>Enrolled</th><th>Approved</th><th>In Pipeline</th></tr></thead>
            <tbody>
              ${
                data.by_grade
                  .map(
                    (g) => `<tr><td><strong>${esc(g.grade)}</strong></td><td>${g.total}</td><td>${g.enrolled}</td><td>${g.approved}</td><td>${g.in_pipeline}</td></tr>`
                  )
                  .join('') || '<tr><td colspan="5" class="muted">No records</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h2>All Admissions (${data.records.length})</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>App No</th><th>Student</th><th>Grade</th><th>Parent</th><th>WhatsApp</th><th>Status</th><th>Applied</th></tr></thead>
            <tbody>
              ${
                data.records
                  .map(
                    (r) => `<tr><td><code>${esc(r.application_no)}</code></td><td>${esc(r.student_name)}</td><td>${esc(r.grade)}</td><td>${esc(r.parent_name)}</td><td>${esc(r.whatsapp_number)}</td><td><span class="badge badge-${esc(r.status)}">${esc(r.status.replace('_', ' '))}</span></td><td>${fmtDate(r.applied_at)}</td></tr>`
                  )
                  .join('') || '<tr><td colspan="7" class="muted">No records</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`;
  } else if (tab === 'fees') {
    const data = await api(`/api/reports/fees?${qs}`);
    container.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h2>Collection by Payment Method</h2></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Method</th><th>Transactions</th><th class="num">Total Collected</th></tr></thead>
              <tbody>
                ${
                  data.by_payment_method
                    .map(
                      (m) => `<tr><td>${esc(m.payment_method.toUpperCase())}</td><td>${m.transactions}</td><td class="num"><strong>${fmtMoney(m.total_amount)}</strong></td></tr>`
                    )
                    .join('') || '<tr><td colspan="3" class="muted">No payments</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><h2>Collection by Grade</h2></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Grade</th><th>Invoices</th><th class="num">Billed</th><th class="num">Collected</th><th class="num">Pending</th></tr></thead>
              <tbody>
                ${
                  data.by_grade
                    .map(
                      (g) => `<tr><td><strong>${esc(g.grade)}</strong></td><td>${g.invoice_count}</td><td class="num">${fmtMoney(g.net_billed)}</td><td class="num">${fmtMoney(g.collected)}</td><td class="num">${fmtMoney(g.pending)}</td></tr>`
                    )
                    .join('') || '<tr><td colspan="5" class="muted">No invoices</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-header">
          <h2>Payment Transactions (${data.payments.length})</h2>
          <a class="btn btn-sm btn-secondary no-print" href="/api/reports/export/payments?${qs}">⬇ Export Payments CSV</a>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Receipt</th><th>Date</th><th>Student</th><th>Grade</th><th>Invoice</th><th>Method</th><th class="num">Amount</th></tr></thead>
            <tbody>
              ${
                data.payments
                  .map(
                    (p) => `<tr><td><code>${esc(p.receipt_no)}</code></td><td>${fmtDate(p.paid_at)}</td><td>${esc(p.student_name)}</td><td>${esc(p.grade)}</td><td>${esc(p.invoice_no)}</td><td>${esc(p.payment_method.toUpperCase())}</td><td class="num"><strong>${fmtMoney(p.amount)}</strong></td></tr>`
                  )
                  .join('') || '<tr><td colspan="7" class="muted">No payments</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`;
  } else if (tab === 'defaulters') {
    const data = await api(`/api/reports/defaulters?${qs}`);
    container.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Students with Pending Dues</div><div class="kpi-value">${data.total_defaulters}</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Pending Balance</div><div class="kpi-value">${fmtMoney(data.total_balance_due)}</div></div>
      </div>
      <div class="card">
        <div class="card-header"><h2>Student-wise Pending Fees &amp; Defaulters</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>App No</th><th>Student</th><th>Grade</th><th>Parent</th><th>WhatsApp</th><th>Earliest Due</th><th class="num">Paid</th><th class="num">Balance Due</th><th>Last Reminder</th></tr></thead>
            <tbody>
              ${
                data.records
                  .map(
                    (r) => `<tr><td><code>${esc(r.application_no)}</code></td><td><strong>${esc(r.student_name)}</strong></td><td>${esc(r.grade)}</td><td>${esc(r.parent_name)}</td><td>${esc(r.whatsapp_number)}</td><td>${fmtDate(r.earliest_due_date)}</td><td class="num">${fmtMoney(r.total_paid)}</td><td class="num"><strong style="color:#dc2626">${fmtMoney(r.balance_due)}</strong></td><td>${fmtDate(r.last_reminder_at)}</td></tr>`
                  )
                  .join('') || '<tr><td colspan="9" class="muted">No pending fee balances!</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`;
  } else if (tab === 'whatsapp') {
    const data = await api(`/api/reports/whatsapp?${qs}`);
    container.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h2>Messages by Category</h2></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Category</th><th class="num">Count</th></tr></thead>
              <tbody>${data.by_category.map((c) => `<tr><td>${esc(c.category.replace('_', ' '))}</td><td class="num"><strong>${c.count}</strong></td></tr>`).join('') || '<tr><td colspan="2" class="muted">No data</td></tr>'}</tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><h2>Messages by Delivery Status</h2></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Status</th><th class="num">Count</th></tr></thead>
              <tbody>${data.by_status.map((s) => `<tr><td><span class="badge badge-${esc(s.status)}">${esc(s.status)}</span></td><td class="num"><strong>${s.count}</strong></td></tr>`).join('') || '<tr><td colspan="2" class="muted">No data</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h2>WhatsApp Communication Audit Log (${data.records.length})</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Sent At</th><th>Recipient</th><th>Phone</th><th>Student</th><th>Category</th><th>Status</th><th>Message</th></tr></thead>
            <tbody>
              ${
                data.records
                  .map(
                    (m) => `<tr><td>${fmtDateTime(m.sent_at)}</td><td>${esc(m.recipient_name)}</td><td>${esc(m.recipient_phone)}</td><td>${esc(m.student_name || '—')}</td><td>${esc(m.category)}</td><td><span class="badge badge-${esc(m.status)}">${esc(m.status)}</span></td><td>${esc(m.message_body)}</td></tr>`
                  )
                  .join('') || '<tr><td colspan="7" class="muted">No messages</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`;
  } else if (tab === 'email') {
    const data = await api(`/api/reports/email?${qs}`);
    container.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h2>Emails by Category</h2></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Category</th><th class="num">Count</th></tr></thead>
              <tbody>${data.by_category.map((c) => `<tr><td>${esc(c.category.replace('_', ' '))}</td><td class="num"><strong>${c.count}</strong></td></tr>`).join('') || '<tr><td colspan="2" class="muted">No data</td></tr>'}</tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><h2>Emails by Delivery Status</h2></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Status</th><th class="num">Count</th></tr></thead>
              <tbody>${data.by_status.map((s) => `<tr><td><span class="badge badge-${esc(s.status)}">${esc(s.status)}</span></td><td class="num"><strong>${s.count}</strong></td></tr>`).join('') || '<tr><td colspan="2" class="muted">No data</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h2>Email Communication Audit Log (${data.records.length})</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Sent At</th><th>Recipient</th><th>Email</th><th>Student</th><th>Category</th><th>Subject</th><th>Status</th></tr></thead>
            <tbody>
              ${
                data.records
                  .map(
                    (m) => `<tr><td>${fmtDateTime(m.sent_at)}</td><td>${esc(m.recipient_name)}</td><td>${esc(m.recipient_email)}</td><td>${esc(m.student_name || '—')}</td><td>${esc(m.category)}</td><td>${esc(m.subject)}</td><td><span class="badge badge-${esc(m.status)}">${esc(m.status)}</span></td></tr>`
                  )
                  .join('') || '<tr><td colspan="7" class="muted">No emails</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`;
  } else if (tab === 'audit') {
    const data = await api('/api/audit-logs');
    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2>Security &amp; Activity Audit Log (${data.logs.length})</h2>
          <a class="btn btn-sm btn-secondary no-print" href="/api/audit-logs/export">⬇ Export Audit CSV</a>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Timestamp</th><th>User</th><th>Role</th><th>Action</th><th>Entity</th><th>Summary</th><th>IP</th></tr></thead>
            <tbody>
              ${
                data.logs
                  .map(
                    (l) => `<tr><td>${fmtDateTime(l.created_at)}</td><td><code>${esc(l.username || 'system')}</code></td><td>${esc(ROLE_LABELS[l.role] || l.role || '—')}</td><td><span class="badge badge-${l.action.includes('FAIL') ? 'overdue' : l.action.includes('DELETE') ? 'rejected' : 'applied'}">${esc(l.action)}</span></td><td>${esc(l.entity_type)}${l.entity_id ? ` #${esc(l.entity_id)}` : ''}</td><td>${esc(l.summary)}</td><td class="muted">${esc(l.ip_address || '—')}</td></tr>`
                  )
                  .join('') || '<tr><td colspan="7" class="muted">No security audit events recorded yet</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`;
  }
}

/* ================= SETTINGS ================= */
async function loadSettingsView() {
  await loadSettings();
  const s = state.settings;
  document.getElementById('set-school-name').value = s.school_name;
  document.getElementById('set-academic-year').value = s.academic_year;
  document.getElementById('set-currency').value = s.currency_symbol;
  document.getElementById('set-country-code').value = s.whatsapp_default_country_code;
  document.getElementById('set-school-address').value = s.school_address || '';
  document.getElementById('set-school-phone').value = s.school_phone || '';
  document.getElementById('set-school-email').value = s.school_email || '';
  document.getElementById('set-school-website').value = s.school_website || '';
  document.getElementById('set-primary-color').value = s.primary_color || '#2563eb';
  document.getElementById('set-logo-url').value = s.logo_url || '';
  updateBrandPreview('set-logo-preview', 'set-logo-empty', s.logo_url || '');
  document.getElementById('set-emblem-url').value = s.emblem_url || '';
  updateBrandPreview('set-emblem-preview', 'set-emblem-empty', s.emblem_url || '');
  renderSettingsBrandPresets();
  document.getElementById('set-wa-mode').value = s.whatsapp_mode;
  document.getElementById('set-wa-phone-id').value = s.whatsapp_phone_number_id;
  document.getElementById('set-wa-version').value = s.whatsapp_api_version;
  document.getElementById('set-wa-token').value = s.whatsapp_access_token;
  document.getElementById('set-email-mode').value = s.email_mode;
  document.getElementById('set-smtp-from').value = s.smtp_from;
  document.getElementById('set-smtp-host').value = s.smtp_host;
  document.getElementById('set-smtp-port').value = s.smtp_port;
  document.getElementById('set-smtp-secure').value = s.smtp_secure;
  document.getElementById('set-smtp-user').value = s.smtp_user;
  document.getElementById('set-smtp-pass').value = s.smtp_pass;
}

/* ================= STAFF, LEFT STAFF HR & ROLES ================= */
async function loadStaffView() {
  document.querySelectorAll('[data-staff-tab]').forEach((t) => {
    t.classList.toggle('active', t.dataset.staffTab === state.activeStaffTab);
  });
  for (const p of ['directory', 'left', 'attendance', 'accounts']) {
    const panel = document.getElementById(`staff-panel-${p}`);
    if (panel) panel.style.display = state.activeStaffTab === p ? '' : 'none';
  }

  if (state.activeStaffTab === 'directory' && hasPerm('staff:read')) {
    await loadStaffHrDirectory();
  } else if (state.activeStaffTab === 'left' && hasPerm('staff:read')) {
    await loadLeftStaffRegister();
  } else if (state.activeStaffTab === 'attendance' && hasPerm('staff:read')) {
    await loadStaffAttendance();
  } else if (state.activeStaffTab === 'accounts' && hasPerm('users:manage')) {
    await loadStaffAccounts();
  }
}

async function loadStaffHrDirectory() {
  const search = document.getElementById('staff-hr-search')?.value.trim() || '';
  const q = new URLSearchParams({ status: 'active' });
  if (search) q.set('search', search);
  const data = await api(`/api/staff?${q.toString()}`);
  state.hrStaff = data.staff || [];
  const canWrite = hasPerm('staff:write');

  const tbody = document.querySelector('#staff-hr-table tbody');
  if (!tbody) return;
  tbody.innerHTML =
    state.hrStaff
      .map(
        (s) => `
      <tr>
        <td><code>${esc(s.emp_code)}</code></td>
        <td><strong>${esc(s.full_name)}</strong><div class="muted">${esc(s.qualification || '')}</div></td>
        <td>${esc(s.designation)}<div class="muted">${esc(s.department)}</div></td>
        <td>${esc(s.phone || '—')}<div class="muted">${esc(s.email || '')}</div></td>
        <td>${esc(s.assigned_grade || '—')}<div class="muted">${esc(s.subjects || '')}</div></td>
        <td>${fmtDate(s.joining_date)}</td>
        <td class="num">${fmtMoney(s.monthly_salary)}</td>
        <td>
          <div class="btn-group">
            <button type="button" class="btn btn-sm btn-secondary" onclick="openStaffIdCardModal(${s.id})">ID Card</button>
            ${
              canWrite
                ? `<button type="button" class="btn btn-sm btn-secondary" onclick="openEditHrStaffModal(${s.id})">Edit</button>` +
                  `<button type="button" class="btn btn-sm btn-danger" onclick="openMarkStaffLeftModal(${s.id})">Relieve</button>`
                : ''
            }
          </div>
        </td>
      </tr>`
      )
      .join('') || '<tr><td colspan="8" class="muted">No active staff records found</td></tr>';
}

async function loadLeftStaffRegister() {
  const data = await api('/api/staff?status=left');
  const leftList = data.staff || [];
  state.hrStaff = leftList;
  const canWrite = hasPerm('staff:write');

  const tbody = document.querySelector('#staff-left-table tbody');
  if (!tbody) return;
  tbody.innerHTML =
    leftList
      .map(
        (s) => `
      <tr>
        <td><code>${esc(s.emp_code)}</code></td>
        <td><code>${esc(s.relieving_no || '—')}</code></td>
        <td><strong>${esc(s.full_name)}</strong><div class="muted">${esc(s.email || s.phone || '')}</div></td>
        <td>${esc(s.designation)}<div class="muted">${esc(s.department)}</div></td>
        <td>${fmtDate(s.joining_date)} → <strong>${fmtDate(s.left_date)}</strong></td>
        <td>${esc(s.leaving_reason || '—')}</td>
        <td>
          <div class="btn-group">
            <button type="button" class="btn btn-sm btn-secondary" onclick="openRelievingLetterModal(${s.id})">📜 Certificate</button>
            ${canWrite ? `<button type="button" class="btn btn-sm btn-primary" onclick="rejoinHrStaff(${s.id})">↩ Rejoin</button>` : ''}
          </div>
        </td>
      </tr>`
      )
      .join('') || '<tr><td colspan="7" class="muted">No left / relieved staff records</td></tr>';
}

async function loadStaffAttendance() {
  const dateEl = document.getElementById('staff-att-date');
  if (dateEl && !dateEl.value) dateEl.value = new Date().toISOString().slice(0, 10);
  const date = dateEl?.value || new Date().toISOString().slice(0, 10);
  const data = await api(`/api/attendance/staff?date=${encodeURIComponent(date)}`);
  const canWrite = hasPerm('staff:write');

  const tbody = document.querySelector('#staff-att-table tbody');
  if (!tbody) return;
  tbody.innerHTML =
    data.records
      .map(
        (r) => `
      <tr data-satt-id="${r.staff_id}">
        <td><code>${esc(r.emp_code)}</code></td>
        <td><strong>${esc(r.full_name)}</strong></td>
        <td>${esc(r.designation)} <span class="muted">(${esc(r.department)})</span></td>
        <td>
          <div class="att-pill-group">
            ${['present', 'absent', 'late', 'leave']
              .map(
                (st) =>
                  `<button type="button" class="att-pill ${r.status === st ? `active-${st}` : ''}" data-satt-set="${st}" ${!canWrite ? 'disabled' : ''}>${st === 'present' ? 'P' : st === 'absent' ? 'A' : st === 'late' ? 'L' : 'LV'}</button>`
              )
              .join('')}
          </div>
          <input type="hidden" class="satt-status-val" value="${esc(r.status)}" />
        </td>
        <td><input type="text" class="input satt-remark-val" value="${esc(r.remarks)}" placeholder="Optional note" ${!canWrite ? 'disabled' : ''} /></td>
      </tr>`
      )
      .join('') || '<tr><td colspan="5" class="muted">No active staff profiles</td></tr>';

  tbody.querySelectorAll('[data-satt-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.closest('tr');
      const nextSt = btn.dataset.sattSet;
      row.querySelector('.satt-status-val').value = nextSt;
      row.querySelectorAll('[data-satt-set]').forEach((b) => {
        b.className = `att-pill ${b.dataset.sattSet === nextSt ? `active-${nextSt}` : ''}`;
      });
    });
  });
}

function openNewHrStaffModal() {
  const gradeOpts = '<option value="">None</option>' + GRADES.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  openModal(
    'Add School Staff Profile',
    `<form id="new-hr-staff-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Full Name *</label>
          <input type="text" name="full_name" class="input" required />
        </div>
        <div class="form-row">
          <label>Designation *</label>
          <input type="text" name="designation" class="input" placeholder="e.g. Science Teacher, Accountant" required />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Department</label>
          <select name="department" class="input">
            <option value="Teaching">Teaching</option>
            <option value="Administration">Administration</option>
            <option value="Accounts & Office">Accounts &amp; Office</option>
            <option value="Transport & Support">Transport &amp; Support</option>
          </select>
        </div>
        <div class="form-row">
          <label>Staff Role</label>
          <select name="role" class="input">
            <option value="teacher">Teacher</option>
            <option value="staff">Office Staff</option>
            <option value="principal">Principal</option>
            <option value="chairman">Chairman</option>
            <option value="admin">School Admin</option>
          </select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Phone</label>
          <input type="text" name="phone" class="input" />
        </div>
        <div class="form-row">
          <label>Email</label>
          <input type="email" name="email" class="input" />
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Qualification</label>
          <input type="text" name="qualification" class="input" placeholder="e.g. M.Sc., B.Ed." />
        </div>
        <div class="form-row">
          <label>Assigned Class</label>
          <select name="assigned_grade" class="input">${gradeOpts}</select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Joining Date</label>
          <input type="date" name="joining_date" class="input" value="${new Date().toISOString().slice(0, 10)}" />
        </div>
        <div class="form-row">
          <label>Monthly Salary (${esc(state.settings.currency_symbol)})</label>
          <input type="number" name="monthly_salary" class="input" min="0" value="25000" />
        </div>
      </div>
      <div class="form-row">
        <label>Subjects / Responsibilities</label>
        <input type="text" name="subjects" class="input" placeholder="e.g. Mathematics, Physics" />
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Staff Profile</button>
      </div>
    </form>`
  );

  document.getElementById('new-hr-staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          full_name: fd.get('full_name'),
          designation: fd.get('designation'),
          department: fd.get('department'),
          role: fd.get('role'),
          phone: fd.get('phone'),
          email: fd.get('email'),
          qualification: fd.get('qualification'),
          assigned_grade: fd.get('assigned_grade'),
          joining_date: fd.get('joining_date'),
          monthly_salary: Number(fd.get('monthly_salary') || 0),
          subjects: fd.get('subjects'),
        }),
      });
      closeModal();
      toast('Staff profile added', 'success');
      await loadStaffView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.openEditHrStaffModal = function (staffId) {
  const s = state.hrStaff.find((x) => Number(x.id) === Number(staffId));
  if (!s) return;
  const gradeOpts = '<option value="">None</option>' + GRADES.map((g) => `<option value="${esc(g)}" ${s.assigned_grade === g ? 'selected' : ''}>${esc(g)}</option>`).join('');
  openModal(
    `Edit Staff: ${s.full_name} (${s.emp_code})`,
    `<form id="edit-hr-staff-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row"><label>Full Name *</label><input type="text" name="full_name" class="input" value="${esc(s.full_name)}" required /></div>
        <div class="form-row"><label>Designation *</label><input type="text" name="designation" class="input" value="${esc(s.designation)}" required /></div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row"><label>Phone</label><input type="text" name="phone" class="input" value="${esc(s.phone)}" /></div>
        <div class="form-row"><label>Email</label><input type="email" name="email" class="input" value="${esc(s.email)}" /></div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row"><label>Assigned Class</label><select name="assigned_grade" class="input">${gradeOpts}</select></div>
        <div class="form-row"><label>Monthly Salary</label><input type="number" name="monthly_salary" class="input" min="0" value="${Number(s.monthly_salary || 0)}" /></div>
      </div>
      <div class="form-row"><label>Subjects</label><input type="text" name="subjects" class="input" value="${esc(s.subjects)}" /></div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Update Profile</button>
      </div>
    </form>`
  );
  document.getElementById('edit-hr-staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api(`/api/staff/${staffId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: fd.get('full_name'),
          designation: fd.get('designation'),
          phone: fd.get('phone'),
          email: fd.get('email'),
          assigned_grade: fd.get('assigned_grade'),
          monthly_salary: Number(fd.get('monthly_salary') || 0),
          subjects: fd.get('subjects'),
        }),
      });
      closeModal();
      toast('Staff profile updated', 'success');
      await loadStaffView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.openMarkStaffLeftModal = function (staffId) {
  const s = state.hrStaff.find((x) => Number(x.id) === Number(staffId));
  if (!s) return;
  openModal(
    `Relieve / Mark Staff Left: ${s.full_name}`,
    `<form id="mark-staff-left-form" class="stack-form">
      <div class="form-row">
        <label>Date of Leaving *</label>
        <input type="date" name="left_date" class="input" value="${new Date().toISOString().slice(0, 10)}" required />
      </div>
      <div class="form-row">
        <label>Reason for Leaving / Relieving *</label>
        <input type="text" name="leaving_reason" class="input" placeholder="e.g. Resigned for higher studies / Relocated" required />
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="deactivate_login" checked />
        Automatically disable portal login account (if matching email exists)
      </label>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-danger">Confirm Relieving</button>
      </div>
    </form>`
  );
  document.getElementById('mark-staff-left-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api(`/api/staff/${staffId}/leave`, {
        method: 'POST',
        body: JSON.stringify({
          left_date: fd.get('left_date'),
          leaving_reason: fd.get('leaving_reason'),
          deactivate_login: fd.get('deactivate_login') === 'on',
        }),
      });
      closeModal();
      toast('Staff marked Left & Relieving number generated', 'success');
      state.activeStaffTab = 'left';
      await loadStaffView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.openRelievingLetterModal = function (staffId) {
  const s = state.hrStaff.find((x) => Number(x.id) === Number(staffId));
  if (!s) return;
  const sch = state.settings;
  openModal(
    `Relieving Certificate — ${s.relieving_no || s.emp_code}`,
    `<div style="border:2px solid #0f172a; padding:20px; border-radius:10px; background:#fff;">
      <div style="display:flex; align-items:center; gap:14px; border-bottom:2px solid #e2e8f0; padding-bottom:12px; margin-bottom:16px;">
        ${sch.logo_url ? `<img src="${esc(sch.logo_url)}" style="width:50px;height:50px;object-fit:cover;border-radius:10px;" alt="Logo"/>` : ''}
        <div style="flex:1; min-width:0;">
          <h2 style="margin:0; font-size:19px;">${esc(sch.school_name)}</h2>
          ${sch.school_address ? `<div class="muted">${esc(sch.school_address)}</div>` : ''}
        </div>
        ${sch.emblem_url ? `<img src="${esc(sch.emblem_url)}" style="width:52px;height:52px;object-fit:contain;margin-left:auto;" alt="School Emblem"/>` : ''}
      </div>
      <div style="text-align:center; font-weight:700; font-size:16px; letter-spacing:0.06em; margin-bottom:14px;">EXPERIENCE &amp; RELIEVING CERTIFICATE</div>
      <p style="line-height:1.6;">
        This is to certify that <strong>${esc(s.full_name)}</strong> (Employee Code: <code>${esc(s.emp_code)}</code>) served in our institution as <strong>${esc(s.designation)}</strong> (${esc(s.department)} Department) from <strong>${fmtDate(s.joining_date)}</strong> to <strong>${fmtDate(s.left_date)}</strong>.
      </p>
      <p style="line-height:1.6;">
        Relieving Reference: <code>${esc(s.relieving_no || '—')}</code> · Reason: ${esc(s.leaving_reason || 'Relieved cleanly')}. We wish them all the best in their future endeavors.
      </p>
      <div style="display:flex; justify-content:space-between; margin-top:34px; font-size:12.5px;">
        <span>Date: ${new Date().toISOString().slice(0, 10)}</span>
        <strong>Principal / Management</strong>
      </div>
    </div>
    <div class="form-actions no-print" style="margin-top:14px;">
      <button type="button" class="btn btn-secondary" onclick="closeModal()">Close</button>
      <button type="button" class="btn btn-primary" onclick="printCurrentModal()">🖨 Print Certificate</button>
    </div>`
  );
};

window.rejoinHrStaff = async function (staffId) {
  if (!confirm('Restore this staff member back to Active Staff Directory?')) return;
  try {
    await api(`/api/staff/${staffId}/rejoin`, { method: 'POST' });
    toast('Staff restored to Active Directory', 'success');
    await loadStaffView();
  } catch (err) {
    toast(err.message, 'error');
  }
};

async function loadStaffAccounts() {
  if (!hasPerm('users:manage')) return;
  const data = await api('/api/users');
  state.staffUsers = data.users || [];

  const tbody = document.querySelector('#staff-table tbody');
  if (!tbody) return;

  tbody.innerHTML =
    state.staffUsers
      .map((u) => {
        const tenantName = u.role === 'super_admin'
          ? 'Platform (All Schools)'
          : u.tenant_name || `School #${u.tenant_id}`;
        const canEditThis = state.user?.role === 'super_admin' || u.role !== 'super_admin';
        const isSelf = state.user && Number(u.id) === Number(state.user.id);
        return `
        <tr>
          <td><strong>${esc(u.full_name)}</strong></td>
          <td><code>${esc(u.username)}</code></td>
          <td>${esc(u.email || '—')}</td>
          <td><span class="badge badge-${u.role === 'super_admin' ? 'approved' : u.role === 'admin' ? 'enrolled' : 'applied'}">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
          <td>${esc(tenantName)}</td>
          <td><span class="badge ${u.is_active ? 'badge-paid' : 'badge-overdue'}">${u.is_active ? 'Active' : 'Disabled'}</span></td>
          <td>
            <div class="btn-group">
              ${
                canEditThis
                  ? `<button type="button" class="btn btn-sm btn-secondary" onclick="openEditStaffModal(${u.id})">Edit</button>`
                  : ''
              }
              ${
                canEditThis && !isSelf
                  ? `<button type="button" class="btn btn-sm btn-danger" onclick="deleteStaffUser(${u.id})">Delete</button>`
                  : ''
              }
            </div>
          </td>
        </tr>`;
      })
      .join('') || '<tr><td colspan="7" class="muted">No staff accounts found</td></tr>';
}

function openNewStaffModal() {
  const isSuperAdmin = state.user?.role === 'super_admin';
  const roleOptions = [
    ...(isSuperAdmin ? ['super_admin'] : []),
    'admin',
    'chairman',
    'principal',
    'teacher',
    'staff',
  ]
    .map((r) => `<option value="${r}">${esc(ROLE_LABELS[r] || r)}</option>`)
    .join('');

  const tenantRow = isSuperAdmin
    ? `<div class="form-row">
        <label>School Tenant</label>
        <select name="tenant_id" class="input">
          ${state.tenants
            .map(
              (t) =>
                `<option value="${t.id}" ${t.id === state.activeTenantId ? 'selected' : ''}>${esc(t.name)}</option>`
            )
            .join('')}
        </select>
      </div>`
    : '';

  openModal(
    'Add Staff / Role Account',
    `<form id="new-staff-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Full Name *</label>
          <input type="text" name="full_name" class="input" required placeholder="e.g. Anita Sharma" />
        </div>
        <div class="form-row">
          <label>Role *</label>
          <select name="role" class="input" required>${roleOptions}</select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Username *</label>
          <input type="text" name="username" class="input" required placeholder="e.g. anita.teacher" />
        </div>
        <div class="form-row">
          <label>Email</label>
          <input type="email" name="email" class="input" placeholder="anita@school.edu" />
        </div>
      </div>
      ${tenantRow}
      <div class="form-row">
        <label>Password * (min 8 chars, include letters &amp; numbers)</label>
        <input type="password" name="password" class="input" minlength="8" required />
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Create Account</button>
      </div>
    </form>`
  );

  document.getElementById('new-staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const role = String(fd.get('role') || 'staff');
    try {
      await api('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          full_name: fd.get('full_name'),
          username: fd.get('username'),
          email: fd.get('email'),
          role,
          password: fd.get('password'),
          tenant_id: role === 'super_admin' ? null : fd.get('tenant_id') ? Number(fd.get('tenant_id')) : state.activeTenantId,
        }),
      });
      closeModal();
      toast('Staff account created', 'success');
      await loadStaffView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

window.openEditStaffModal = function (userId) {
  const user = state.staffUsers.find((u) => Number(u.id) === Number(userId));
  if (!user) return;
  const isSuperAdmin = state.user?.role === 'super_admin';
  const roleOptions = [
    ...(isSuperAdmin ? ['super_admin'] : []),
    'admin',
    'chairman',
    'principal',
    'teacher',
    'staff',
  ]
    .map((r) => `<option value="${r}" ${r === user.role ? 'selected' : ''}>${esc(ROLE_LABELS[r] || r)}</option>`)
    .join('');

  openModal(
    `Edit Staff: ${user.full_name}`,
    `<form id="edit-staff-form" class="stack-form">
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Full Name *</label>
          <input type="text" name="full_name" class="input" value="${esc(user.full_name)}" required />
        </div>
        <div class="form-row">
          <label>Role *</label>
          <select name="role" class="input">${roleOptions}</select>
        </div>
      </div>
      <div class="grid-2-tight">
        <div class="form-row">
          <label>Email</label>
          <input type="email" name="email" class="input" value="${esc(user.email || '')}" />
        </div>
        <div class="form-row">
          <label>Account Status</label>
          <select name="is_active" class="input">
            <option value="1" ${user.is_active ? 'selected' : ''}>Active</option>
            <option value="0" ${!user.is_active ? 'selected' : ''}>Disabled</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <label>Reset Password (leave blank to keep current; min 8 chars + number)</label>
        <input type="password" name="password" class="input" minlength="8" placeholder="Optional new password" />
      </div>
      <div class="form-actions">
        <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Changes</button>
      </div>
    </form>`
  );

  document.getElementById('edit-staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      full_name: fd.get('full_name'),
      email: fd.get('email'),
      role: fd.get('role'),
      is_active: fd.get('is_active') === '1',
    };
    const pw = String(fd.get('password') || '');
    if (pw) payload.password = pw;

    try {
      await api(`/api/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      closeModal();
      toast('Staff account updated', 'success');
      await loadStaffView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
};

window.deleteStaffUser = async function (userId) {
  if (!confirm('Delete this staff login account?')) return;
  try {
    await api(`/api/users/${userId}`, { method: 'DELETE' });
    toast('Staff account deleted', 'success');
    await loadStaffView();
  } catch (err) {
    toast(err.message, 'error');
  }
};

/* ================= EVENT WIRING ================= */
function bindEvents() {
  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('login-error');
      if (errEl) {
        errEl.style.display = 'none';
        errEl.textContent = '';
      }
      const username = document.getElementById('login-username').value.trim();
      const password = document.getElementById('login-password').value;
      const submitBtn = document.getElementById('login-submit-btn');
      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
        await handleAuthSuccess(res);
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
        } else {
          toast(err.message, 'error');
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', performLogout);
  }

  const togglePwBtn = document.getElementById('toggle-login-pw');
  if (togglePwBtn) {
    togglePwBtn.addEventListener('click', () => {
      const pwInput = document.getElementById('login-password');
      if (!pwInput) return;
      const showing = pwInput.type === 'text';
      pwInput.type = showing ? 'password' : 'text';
      togglePwBtn.textContent = showing ? 'Show' : 'Hide';
    });
  }

  const changePwBtn = document.getElementById('change-password-btn');
  if (changePwBtn) {
    changePwBtn.addEventListener('click', openChangePasswordModal);
  }
  const settingsChangePwBtn = document.getElementById('settings-change-pw-btn');
  if (settingsChangePwBtn) {
    settingsChangePwBtn.addEventListener('click', openChangePasswordModal);
  }
  const settingsViewAuditBtn = document.getElementById('settings-view-audit-btn');
  if (settingsViewAuditBtn) {
    settingsViewAuditBtn.addEventListener('click', async () => {
      state.activeReportTab = 'audit';
      document.querySelectorAll('[data-rep-tab]').forEach((t) => {
        t.classList.toggle('active', t.dataset.repTab === 'audit');
      });
      await switchView('reports');
    });
  }

  const newStaffBtn = document.getElementById('new-staff-btn');
  if (newStaffBtn) {
    newStaffBtn.addEventListener('click', openNewStaffModal);
  }

  document.getElementById('demo-admin-btn')?.addEventListener('click', () => launchDemoSandbox('admin'));
  document.getElementById('demo-teacher-btn')?.addEventListener('click', () => launchDemoSandbox('teacher'));

  document.querySelectorAll('[data-adm-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      state.activeAdmTab = tab.dataset.admTab;
      document.querySelectorAll('[data-adm-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      await loadAdmissions();
    });
  });

  document.querySelectorAll('[data-att-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      state.activeAttTab = tab.dataset.attTab;
      document.querySelectorAll('[data-att-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      document.getElementById('att-panel-daily').style.display = state.activeAttTab === 'daily' ? '' : 'none';
      document.getElementById('att-panel-summary').style.display = state.activeAttTab === 'summary' ? '' : 'none';
      await loadAttendanceView();
    });
  });

  document.getElementById('att-load-btn')?.addEventListener('click', loadDailyAttendance);
  document.getElementById('att-grade')?.addEventListener('change', loadDailyAttendance);
  document.getElementById('att-date')?.addEventListener('change', loadDailyAttendance);
  document.getElementById('att-mark-all-btn')?.addEventListener('click', () => {
    document.querySelectorAll('#att-daily-table tbody tr[data-att-adm]').forEach((row) => {
      row.querySelector('.att-status-val').value = 'present';
      row.querySelectorAll('[data-att-set]').forEach((b) => {
        b.className = `att-pill ${b.dataset.attSet === 'present' ? 'active-present' : ''}`;
      });
    });
  });
  document.getElementById('att-save-btn')?.addEventListener('click', () => {
    saveDailyAttendance().catch((err) => toast(err.message, 'error'));
  });
  document.getElementById('att-sum-refresh-btn')?.addEventListener('click', loadAttendanceSummary);

  document.getElementById('new-exam-btn')?.addEventListener('click', openNewExamModal);
  document.getElementById('exam-filter-grade')?.addEventListener('change', loadExamsView);
  document.getElementById('save-marks-btn')?.addEventListener('click', async () => {
    if (!state.activeExamId) return;
    const entries = [];
    document.querySelectorAll('#marks-entry-table tbody tr[data-mark-adm]').forEach((tr) => {
      const raw = tr.querySelector('.mark-val').value;
      if (raw !== '') {
        entries.push({
          admission_id: Number(tr.dataset.markAdm),
          marks_obtained: Number(raw),
          remarks: tr.querySelector('.mark-remark').value,
        });
      }
    });
    if (entries.length === 0) {
      toast('Enter marks for at least one student', 'error');
      return;
    }
    try {
      await api(`/api/exams/${state.activeExamId}/marks`, {
        method: 'POST',
        body: JSON.stringify({ entries }),
      });
      toast('Exam marks saved', 'success');
      await window.loadExamMarksSheet(state.activeExamId);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-staff-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      state.activeStaffTab = tab.dataset.staffTab;
      await loadStaffView();
    });
  });
  document.getElementById('new-hr-staff-btn')?.addEventListener('click', openNewHrStaffModal);
  document.getElementById('staff-hr-search')?.addEventListener('input', loadStaffHrDirectory);
  document.getElementById('staff-att-load-btn')?.addEventListener('click', loadStaffAttendance);
  document.getElementById('staff-att-save-btn')?.addEventListener('click', async () => {
    const date = document.getElementById('staff-att-date')?.value || new Date().toISOString().slice(0, 10);
    const entries = Array.from(document.querySelectorAll('#staff-att-table tbody tr[data-satt-id]')).map((tr) => ({
      staff_id: Number(tr.dataset.sattId),
      status: tr.querySelector('.satt-status-val').value,
      remarks: tr.querySelector('.satt-remark-val').value,
    }));
    if (entries.length === 0) return toast('No active staff rows to save', 'error');
    try {
      await api('/api/attendance/staff', {
        method: 'POST',
        body: JSON.stringify({ date, entries }),
      });
      toast('Staff attendance saved', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  document.querySelectorAll('[data-acad-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      state.activeAcadTab = tab.dataset.acadTab;
      await loadAcademicsView();
    });
  });
  document.getElementById('tt-grade-select')?.addEventListener('change', loadTimetableGrid);
  document.getElementById('new-tt-slot-btn')?.addEventListener('click', openNewTimetableSlotModal);
  document.getElementById('tt-print-btn')?.addEventListener('click', () => window.print());
  document.getElementById('hw-grade-filter')?.addEventListener('change', loadHomeworkList);
  document.getElementById('new-hw-btn')?.addEventListener('click', openNewHomeworkModal);
  document.getElementById('notice-cat-filter')?.addEventListener('change', loadNoticesList);
  document.getElementById('new-notice-btn')?.addEventListener('click', openNewNoticeModal);

  const globalSearchInput = document.getElementById('global-search-input');
  const globalSearchDropdown = document.getElementById('global-search-results');
  if (globalSearchInput && globalSearchDropdown) {
    let searchTimer = null;
    globalSearchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = globalSearchInput.value.trim();
      if (q.length < 2) {
        globalSearchDropdown.style.display = 'none';
        return;
      }
      searchTimer = setTimeout(async () => {
        try {
          const { admissions } = await api(`/api/admissions?search=${encodeURIComponent(q)}`);
          if (!admissions.length) {
            globalSearchDropdown.innerHTML = '<div class="muted" style="padding:10px 12px;">No matching students found</div>';
          } else {
            globalSearchDropdown.innerHTML = admissions
              .slice(0, 8)
              .map(
                (a) => `
              <div class="global-search-item" data-gs-id="${a.id}">
                <div>
                  <strong>${esc(a.student_name)}</strong>
                  <div class="muted"><code>${esc(a.application_no)}</code> · ${esc(a.grade)}</div>
                </div>
                <span class="badge badge-${esc(a.status)}">${esc(a.status)}</span>
              </div>`
              )
              .join('');
            globalSearchDropdown.querySelectorAll('[data-gs-id]').forEach((el) => {
              el.addEventListener('click', () => {
                globalSearchDropdown.style.display = 'none';
                globalSearchInput.value = '';
                openStudent360Modal(Number(el.dataset.gsId));
              });
            });
          }
          globalSearchDropdown.style.display = 'block';
        } catch {
          globalSearchDropdown.style.display = 'none';
        }
      }, 220);
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.global-search-wrap')) {
        globalSearchDropdown.style.display = 'none';
      }
    });
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });

  document.getElementById('mobile-menu-btn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  document.getElementById('modal-close-btn').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  document.getElementById('tenant-switcher').addEventListener('change', async (e) => {
    const id = Number(e.target.value);
    const chosen = state.tenants.find((t) => t.id === id);
    if (!chosen) return;
    state.activeTenantId = chosen.id;
    state.activeTenantSlug = chosen.slug;
    localStorage.setItem(`schooldesk_tenant_${window.location.host}`, String(chosen.id));
    clearFeeLookup();
    await loadSettings();
    await switchView(state.activeView);
    toast(`Switched school tenant to ${chosen.name}`, 'success');
  });

  document.getElementById('new-tenant-btn').addEventListener('click', openNewTenantModal);
  const editTenantBtn = document.getElementById('edit-tenant-btn');
  if (editTenantBtn) editTenantBtn.addEventListener('click', openEditTenantModal);

  const wireSettingsImageField = (urlId, fileId, previewId, emptyId, clearId) => {
    const urlEl = document.getElementById(urlId);
    if (!urlEl) return;
    urlEl.addEventListener('input', () => {
      updateBrandPreview(previewId, emptyId, urlEl.value);
    });
    const fileEl = document.getElementById(fileId);
    if (fileEl) {
      fileEl.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const dataUrl = await readImageAsDataUrl(file);
          urlEl.value = dataUrl;
          updateBrandPreview(previewId, emptyId, dataUrl);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
    const clearEl = document.getElementById(clearId);
    if (clearEl) {
      clearEl.addEventListener('click', () => {
        urlEl.value = '';
        if (fileEl) fileEl.value = '';
        updateBrandPreview(previewId, emptyId, '');
      });
    }
  };
  wireSettingsImageField('set-logo-url', 'set-logo-file', 'set-logo-preview', 'set-logo-empty', 'set-logo-clear-btn');
  wireSettingsImageField('set-emblem-url', 'set-emblem-file', 'set-emblem-preview', 'set-emblem-empty', 'set-emblem-clear-btn');
  const setColorEl = document.getElementById('set-primary-color');
  if (setColorEl) setColorEl.addEventListener('input', renderSettingsBrandPresets);
  const setNameEl = document.getElementById('set-school-name');
  if (setNameEl) setNameEl.addEventListener('input', renderSettingsBrandPresets);

  document.getElementById('quick-admission-btn').addEventListener('click', openNewAdmissionModal);
  document.getElementById('adm-new-btn').addEventListener('click', openNewAdmissionModal);
  const admImportBtn = document.getElementById('adm-import-btn');
  if (admImportBtn) admImportBtn.addEventListener('click', openImportStudentsModal);
  const admPromoteBtn = document.getElementById('adm-promote-btn');
  if (admPromoteBtn) admPromoteBtn.addEventListener('click', openPromoteBatchModal);
  document.getElementById('quick-wa-btn').addEventListener('click', () => switchView('whatsapp'));
  document.getElementById('quick-email-btn').addEventListener('click', () => switchView('email'));

  ['adm-search', 'adm-filter-batch', 'adm-filter-grade', 'adm-filter-status'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', loadAdmissions);
    el.addEventListener('change', loadAdmissions);
  });

  document.querySelectorAll('[data-fee-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      state.activeFeeTab = tab.dataset.feeTab;
      document.querySelectorAll('[data-fee-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.fee-panel').forEach((p) => {
        p.classList.toggle('active', p.id === `fee-panel-${state.activeFeeTab}`);
      });
      await loadFeesView();
    });
  });

  ['inv-search', 'inv-filter-grade', 'inv-filter-status'].forEach((id) => {
    document.getElementById(id).addEventListener('input', loadInvoices);
    document.getElementById(id).addEventListener('change', loadInvoices);
  });

  document.getElementById('pay-filter-method').addEventListener('change', loadPayments);
  document.getElementById('pay-search-adm').addEventListener('input', loadPayments);

  document.getElementById('fee-adm-lookup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await fetchFeesByAdmissionNo(document.getElementById('fee-adm-no-input').value);
    } catch (err) {
      clearFeeLookup();
      toast(err.message, 'error');
    }
  });
  document.getElementById('fee-adm-clear-btn').addEventListener('click', clearFeeLookup);

  document.getElementById('new-invoice-btn').addEventListener('click', openNewInvoiceModal);

  document.getElementById('remind-all-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/fees/remind-all', { method: 'POST' });
      toast(`Prepared ${res.sent} of ${res.total} pending WhatsApp reminders`, 'success');
      if (state.settings.whatsapp_mode === 'mock' && res.messages?.length) {
        openBulkWaQueueModal(`Pending Fee Reminders (${res.messages.length})`, res.messages);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('remind-all-email-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/fees/remind-all-email', { method: 'POST' });
      toast(
        `Email reminders: ${res.sent} sent, ${res.skipped_no_email} skipped (no email)`,
        'success'
      );
      if (state.settings.email_mode === 'mock' && res.messages?.length) {
        openBulkEmailQueueModal(`Pending Email Reminders (${res.messages.length})`, res.messages);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('fee-structure-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/fees/structures', {
        method: 'POST',
        body: JSON.stringify({
          grade: document.getElementById('fs-grade').value,
          title: document.getElementById('fs-title').value,
          amount: Number(document.getElementById('fs-amount').value),
          frequency: document.getElementById('fs-frequency').value,
        }),
      });
      e.target.reset();
      toast('Fee item added', 'success');
      await loadStructures();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('wa-student-select').addEventListener('change', (e) => {
    const adm = state.admissions.find((a) => String(a.id) === e.target.value);
    if (adm) {
      document.getElementById('wa-recipient-name').value = adm.parent_name;
      document.getElementById('wa-recipient-phone').value = adm.whatsapp_number || adm.parent_phone;
    }
  });

  document.getElementById('wa-template-picker').addEventListener('change', (e) => {
    const admId = document.getElementById('wa-student-select').value;
    const adm = state.admissions.find((a) => String(a.id) === admId);
    const parent = adm ? adm.parent_name : 'Parent';
    const student = adm ? adm.student_name : 'your ward';
    const grade = adm ? adm.grade : '';
    const school = state.settings.school_name;
    const sig = schoolSignatureText();
    const templates = {
      fee_reminder: `Dear ${parent}, this is a gentle reminder regarding pending school fees for ${student}${grade ? ` (${grade})` : ''}. Please clear the dues at your earliest convenience.\n\n${sig}`,
      admission_docs: `Dear ${parent}, kindly submit the pending admission documents for ${student} at our school office.\n\n${sig}`,
      ptm: `Dear ${parent}, you are invited to the Parent-Teacher Meeting for ${student}${grade ? ` (${grade})` : ''} this Saturday at 10:00 AM.\n\n${sig}`,
      holiday: `Dear ${parent}, please note that ${school} will remain closed tomorrow on account of a public holiday.\n\n${sig}`,
      school_address: `Dear ${parent}, here are our school campus & contact details:\n\n${sig}`,
    };
    if (templates[e.target.value]) {
      document.getElementById('wa-message-body').value = templates[e.target.value];
    }
  });

  document.getElementById('wa-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const admId = document.getElementById('wa-student-select').value;
      const res = await api('/api/whatsapp/send', {
        method: 'POST',
        body: JSON.stringify({
          admission_id: admId ? Number(admId) : null,
          recipient_name: document.getElementById('wa-recipient-name').value,
          recipient_phone: document.getElementById('wa-recipient-phone').value,
          category: document.getElementById('wa-category').value,
          message_body: document.getElementById('wa-message-body').value,
        }),
      });
      toast(
        `WhatsApp message ${res.message.status}`,
        res.message.status === 'failed' ? 'error' : 'success',
        res.message.wa_me_link || ''
      );
      await loadWhatsAppView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('wa-bc-target').addEventListener('change', (e) => {
    document.getElementById('wa-bc-grade-wrap').style.display =
      e.target.value === 'grade' ? 'flex' : 'none';
  });

  document.getElementById('wa-broadcast-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/whatsapp/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          target: document.getElementById('wa-bc-target').value,
          grade: document.getElementById('wa-bc-grade').value,
          message_body: document.getElementById('wa-bc-body').value,
        }),
      });
      toast(`Broadcast complete: ${res.sent} sent, ${res.failed} failed (total ${res.total})`, 'success');
      await loadWhatsAppView();
      if (state.settings.whatsapp_mode === 'mock' && res.messages?.length) {
        openBulkWaQueueModal(`WhatsApp Broadcast Queue (${res.messages.length})`, res.messages);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  ['wa-search', 'wa-filter-category'].forEach((id) => {
    document.getElementById(id).addEventListener('input', loadWhatsAppView);
    document.getElementById(id).addEventListener('change', loadWhatsAppView);
  });

  document.getElementById('email-student-select').addEventListener('change', (e) => {
    const adm = state.admissions.find((a) => String(a.id) === e.target.value);
    if (adm) {
      document.getElementById('email-recipient-name').value = adm.parent_name;
      document.getElementById('email-recipient-addr').value = adm.parent_email || '';
    }
  });

  document.getElementById('email-template-picker').addEventListener('change', (e) => {
    const admId = document.getElementById('email-student-select').value;
    const adm = state.admissions.find((a) => String(a.id) === admId);
    const parent = adm ? adm.parent_name : 'Parent';
    const student = adm ? adm.student_name : 'your ward';
    const grade = adm ? adm.grade : '';
    const school = state.settings.school_name;
    const sig = schoolSignatureText();
    const templates = {
      fee_reminder: {
        subject: `Fee Payment Reminder — ${student}`,
        body: `Dear ${parent},\n\nThis is a gentle reminder regarding pending school fees for ${student}${grade ? ` (${grade})` : ''}. Please clear the dues at your earliest convenience.\n\n${sig}`,
      },
      admission_docs: {
        subject: `Admission Documents Reminder — ${student}`,
        body: `Dear ${parent},\n\nKindly submit the pending admission documents for ${student} at our school office.\n\n${sig}`,
      },
      ptm: {
        subject: `Parent-Teacher Meeting Notice — ${student}`,
        body: `Dear ${parent},\n\nYou are invited to the Parent-Teacher Meeting for ${student}${grade ? ` (${grade})` : ''} this Saturday at 10:00 AM.\n\n${sig}`,
      },
      holiday: {
        subject: `School Holiday Notice — ${school}`,
        body: `Dear ${parent},\n\nPlease note that ${school} will remain closed tomorrow on account of a public holiday.\n\n${sig}`,
      },
      school_address: {
        subject: `School Address & Contact Details — ${school}`,
        body: `Dear ${parent},\n\nPlease find our school campus address and contact details below:\n\n${sig}`,
      },
    };
    const tpl = templates[e.target.value];
    if (tpl) {
      document.getElementById('email-subject').value = tpl.subject;
      document.getElementById('email-message-body').value = tpl.body;
    }
  });

  document.getElementById('email-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const admId = document.getElementById('email-student-select').value;
      const res = await api('/api/email/send', {
        method: 'POST',
        body: JSON.stringify({
          admission_id: admId ? Number(admId) : null,
          recipient_name: document.getElementById('email-recipient-name').value,
          recipient_email: document.getElementById('email-recipient-addr').value,
          category: document.getElementById('email-category').value,
          subject: document.getElementById('email-subject').value,
          message_body: document.getElementById('email-message-body').value,
        }),
      });
      toast(
        `Email ${res.message.status}`,
        res.message.status === 'failed' ? 'error' : 'success',
        state.settings.email_mode === 'mock' ? res.message.mailto_link || '' : '',
        'Open in Email →'
      );
      await loadEmailView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('email-bc-target').addEventListener('change', (e) => {
    document.getElementById('email-bc-grade-wrap').style.display =
      e.target.value === 'grade' ? 'flex' : 'none';
  });

  document.getElementById('email-broadcast-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/email/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          target: document.getElementById('email-bc-target').value,
          grade: document.getElementById('email-bc-grade').value,
          subject: document.getElementById('email-bc-subject').value,
          message_body: document.getElementById('email-bc-body').value,
        }),
      });
      toast(
        `Email broadcast: ${res.sent} sent, ${res.failed} failed, ${res.skipped_no_email} skipped`,
        'success'
      );
      await loadEmailView();
      if (state.settings.email_mode === 'mock' && res.messages?.length) {
        openBulkEmailQueueModal(`Email Broadcast Queue (${res.messages.length})`, res.messages);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  ['email-search', 'email-filter-category'].forEach((id) => {
    document.getElementById(id).addEventListener('input', loadEmailView);
    document.getElementById(id).addEventListener('change', loadEmailView);
  });

  document.querySelectorAll('[data-rep-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      state.activeReportTab = tab.dataset.repTab;
      document.querySelectorAll('[data-rep-tab]').forEach((t) => t.classList.toggle('active', t === tab));
      await loadReportsView();
    });
  });

  document.getElementById('rep-apply-btn').addEventListener('click', loadReportsView);
  document.getElementById('rep-reset-btn').addEventListener('click', () => {
    document.getElementById('rep-from').value = '';
    document.getElementById('rep-to').value = '';
    document.getElementById('rep-grade').value = '';
    loadReportsView();
  });

  document.getElementById('rep-export-csv-btn').addEventListener('click', () => {
    if (state.activeReportTab === 'audit') {
      window.location.href = '/api/audit-logs/export';
      return;
    }
    const typeMap = {
      summary: 'fees',
      admissions: 'admissions',
      fees: 'fees',
      defaulters: 'defaulters',
      whatsapp: 'whatsapp',
      email: 'email',
    };
    const exportType = typeMap[state.activeReportTab] || 'fees';
    window.location.href = `/api/reports/export/${exportType}?${getReportQueryString()}`;
  });

  document.getElementById('rep-print-btn').addEventListener('click', () => window.print());

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          school_name: document.getElementById('set-school-name').value,
          academic_year: document.getElementById('set-academic-year').value,
          currency_symbol: document.getElementById('set-currency').value,
          school_address: document.getElementById('set-school-address').value,
          school_phone: document.getElementById('set-school-phone').value,
          school_email: document.getElementById('set-school-email').value,
          school_website: document.getElementById('set-school-website').value,
          primary_color: document.getElementById('set-primary-color').value,
          logo_url: document.getElementById('set-logo-url').value,
          emblem_url: document.getElementById('set-emblem-url').value,
          whatsapp_default_country_code: document.getElementById('set-country-code').value,
          whatsapp_mode: document.getElementById('set-wa-mode').value,
          whatsapp_phone_number_id: document.getElementById('set-wa-phone-id').value,
          whatsapp_api_version: document.getElementById('set-wa-version').value,
          whatsapp_access_token: document.getElementById('set-wa-token').value,
          email_mode: document.getElementById('set-email-mode').value,
          smtp_from: document.getElementById('set-smtp-from').value,
          smtp_host: document.getElementById('set-smtp-host').value,
          smtp_port: document.getElementById('set-smtp-port').value,
          smtp_secure: document.getElementById('set-smtp-secure').value,
          smtp_user: document.getElementById('set-smtp-user').value,
          smtp_pass: document.getElementById('set-smtp-pass').value,
        }),
      });
      await loadTenants();
      await loadSettings();
      toast('Settings saved', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('wa-test-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = document.getElementById('wa-test-phone').value;
    const resultEl = document.getElementById('wa-test-result');
    resultEl.innerHTML = 'Sending test message...';
    try {
      const res = await api('/api/whatsapp/send', {
        method: 'POST',
        body: JSON.stringify({
          recipient_name: 'Test Recipient',
          recipient_phone: phone,
          category: 'custom',
          message_body: `Test notification from ${state.settings.school_name} (SchoolDesk).`,
        }),
      });
      const m = res.message;
      if (m.status === 'failed') {
        resultEl.innerHTML = `<span style="color:#dc2626;">Failed: ${esc(m.error_message || 'Unknown error')}</span>`;
        toast('Test message failed', 'error');
      } else if (m.provider === 'mock') {
        resultEl.innerHTML = `Sandbox logged (${esc(m.external_message_id)}). <a class="btn btn-sm btn-whatsapp" href="${esc(m.wa_me_link)}" target="_blank" rel="noopener">Open in WhatsApp (wa.me) →</a>`;
        toast('Sandbox test ready', 'success', m.wa_me_link);
      } else {
        resultEl.innerHTML = `<span style="color:#15803d;">Delivered via Meta Cloud API (${esc(m.external_message_id)})</span>`;
        toast('Test message sent via Meta Cloud API', 'success');
      }
    } catch (err) {
      resultEl.innerHTML = `<span style="color:#dc2626;">${esc(err.message)}</span>`;
      toast(err.message, 'error');
    }
  });

  document.getElementById('email-test-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const addr = document.getElementById('email-test-addr').value;
    const resultEl = document.getElementById('email-test-result');
    resultEl.innerHTML = 'Sending test email...';
    try {
      const res = await api('/api/email/send', {
        method: 'POST',
        body: JSON.stringify({
          recipient_name: 'Test Recipient',
          recipient_email: addr,
          category: 'custom',
          subject: `Test Email from ${state.settings.school_name}`,
          message_body: `This is a test email notification from ${state.settings.school_name} (SchoolDesk).`,
        }),
      });
      const m = res.message;
      if (m.status === 'failed') {
        resultEl.innerHTML = `<span style="color:#dc2626;">Failed: ${esc(m.error_message || 'Unknown error')}</span>`;
        toast('Test email failed', 'error');
      } else if (m.provider === 'mock') {
        resultEl.innerHTML = `Sandbox logged (${esc(m.external_message_id)}). <a class="btn btn-sm btn-primary" href="${esc(m.mailto_link)}" target="_blank" rel="noopener">Open in Email (mailto) →</a>`;
        toast('Email sandbox test ready', 'success', m.mailto_link, 'Open in Email →');
      } else {
        resultEl.innerHTML = `<span style="color:#15803d;">Sent via SMTP (${esc(m.external_message_id)})</span>`;
        toast('Test email sent via SMTP', 'success');
      }
    } catch (err) {
      resultEl.innerHTML = `<span style="color:#dc2626;">${esc(err.message)}</span>`;
      toast(err.message, 'error');
    }
  });
}

async function init() {
  populateGradeSelects();
  bindEvents();
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      if (data.authenticated) {
        await handleAuthSuccess(data);
        return;
      }
    }
  } catch {
    // Fall back to login screen
  }
  showLoginScreen();
  await loadAuthContext();
}

init().catch((err) => {
  console.error(err);
  showLoginScreen();
  toast(err.message, 'error');
});
