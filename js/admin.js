const ADMIN_PASSWORD = '111005376';
const DEFAULT_OWNER = 'adnanXmacro';
const DEFAULT_REPO = '8bit-softworks';

let memoryToken = '';
const ACTIVE_TOKEN_KEY = '8bit_admin_token';
const SAVED_TOKENS_KEY = '8bit_admin_tokens';

export function maskToken(token) {
  const clean = sanitizeToken(token);
  if (!clean) return '';
  if (clean.length <= 10) return '••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

function readSavedList(storage) {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(SAVED_TOKENS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item.token === 'string' && item.token);
  } catch {
    return [];
  }
}

function writeSavedList(storage, list) {
  if (!storage || typeof storage.setItem !== 'function') return;
  storage.setItem(SAVED_TOKENS_KEY, JSON.stringify(list));
}

export const tokenStorage = {
  setToken(token) {
    memoryToken = sanitizeToken(token);
  },
  getToken() {
    return memoryToken;
  },
  clear() {
    memoryToken = '';
  },
  persistTo(storage) {
    if (!storage || typeof storage.setItem !== 'function') return;
    if (memoryToken) {
      storage.setItem(ACTIVE_TOKEN_KEY, memoryToken);
    } else if (typeof storage.removeItem === 'function') {
      storage.removeItem(ACTIVE_TOKEN_KEY);
    }
  },
  loadFrom(storage) {
    if (!storage || typeof storage.getItem !== 'function') return '';
    const stored = sanitizeToken(storage.getItem(ACTIVE_TOKEN_KEY) || '');
    memoryToken = stored;
    return stored;
  },
  listSaved(storage) {
    return readSavedList(storage).map((item) => ({
      ...item,
      masked: maskToken(item.token)
    }));
  },
  saveEntry(storage, { label = '', token = '' } = {}) {
    const clean = sanitizeToken(token);
    if (!clean) return this.listSaved(storage);
    const list = readSavedList(storage);
    const masked = maskToken(clean);
    const finalLabel = String(label || '').trim() || `Token (${masked})`;
    const existingIdx = list.findIndex((item) => item.token === clean);
    if (existingIdx >= 0) {
      list[existingIdx] = { ...list[existingIdx], label: finalLabel };
    } else {
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      list.push({ id, label: finalLabel, token: clean });
    }
    writeSavedList(storage, list);
    return this.listSaved(storage);
  },
  removeEntry(storage, id) {
    const list = readSavedList(storage).filter((item) => item.id !== id);
    writeSavedList(storage, list);
    return this.listSaved(storage);
  }
};

export function sanitizeToken(token) {
  return String(token || '')
    .trim()
    .replace(/^(?:Bearer|token)\s+/i, '')
    .trim();
}

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function unlockAdmin(password) {
  const unlocked = String(password) === ADMIN_PASSWORD;
  return { unlocked, showEditor: unlocked };
}

function utf8ToBase64(text) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(text, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

function formatError(prefix, status) {
  if (status === 401) {
    return `${prefix}: Invalid or expired GitHub token (401).`;
  }
  if (status === 403) {
    return `${prefix}: Token lacks repository Contents write permission or is rate-limited (403).`;
  }
  if (status === 404) {
    return `${prefix}: Repository or branch not found (404).`;
  }
  if (status === 409 || status === 422) {
    return `${prefix}: File conflict or stale SHA (${status}).`;
  }
  return prefix;
}

async function fetchFileSha({
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  path,
  token,
  fetchImpl = fetch
}) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, { headers });
  if (!response) return { ok: false, status: 0, sha: '' };
  if (response.status === 404) return { ok: true, status: 404, sha: '' };
  if (!response.ok) return { ok: false, status: response.status, sha: '' };
  const data = await response.json();
  return { ok: true, status: response.status, sha: data?.sha || '' };
}

async function putRepoContent({
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  path,
  token,
  base64Content,
  message,
  sha,
  fetchImpl = fetch
}) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
  const body = {
    message,
    content: base64Content,
    ...(sha ? { sha } : {})
  };
  return fetchImpl(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
}

export async function saveApps({
  token,
  apps,
  sha,
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  fetchImpl = fetch
}) {
  const cleanToken = sanitizeToken(token);
  if (!cleanToken) {
    return { ok: false, message: 'Could not save: GitHub token is required.' };
  }
  try {
    let currentSha = sha || '';
    if (!currentSha) {
      const shaLookup = await fetchFileSha({
        owner,
        repo,
        path: 'apps.json',
        token: cleanToken,
        fetchImpl
      });
      if (!shaLookup.ok) {
        return { ok: false, message: formatError('Could not save', shaLookup.status) };
      }
      currentSha = shaLookup.sha;
    }

    const base64Content = utf8ToBase64(`${JSON.stringify(apps, null, 2)}\n`);
    let response = await putRepoContent({
      owner,
      repo,
      path: 'apps.json',
      token: cleanToken,
      base64Content,
      message: 'Update apps.json',
      sha: currentSha,
      fetchImpl
    });

    if (response && (response.status === 409 || response.status === 422)) {
      const refreshed = await fetchFileSha({
        owner,
        repo,
        path: 'apps.json',
        token: cleanToken,
        fetchImpl
      });
      if (refreshed.ok && refreshed.sha && refreshed.sha !== currentSha) {
        response = await putRepoContent({
          owner,
          repo,
          path: 'apps.json',
          token: cleanToken,
          base64Content,
          message: 'Update apps.json',
          sha: refreshed.sha,
          fetchImpl
        });
      }
    }

    if (!response || !response.ok) {
      return { ok: false, message: formatError('Could not save', response?.status) };
    }
    const data = await response.json();
    return { ok: true, sha: data?.content?.sha || '' };
  } catch {
    return { ok: false, message: 'Could not save: Network error.' };
  }
}

export async function uploadRepoFile({
  token,
  path,
  base64Content,
  message,
  sha,
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  fetchImpl = fetch
}) {
  const cleanToken = sanitizeToken(token);
  if (!cleanToken) {
    return { ok: false, message: 'Could not upload: GitHub token is required.' };
  }
  const cleanPath = String(path || '').replace(/^\/+/, '');
  if (!cleanPath) {
    return { ok: false, message: 'Could not upload: Target file path is required.' };
  }
  if (!base64Content) {
    return { ok: false, message: 'Could not upload: Empty file content.' };
  }
  try {
    let currentSha = sha || '';
    if (!currentSha) {
      const shaLookup = await fetchFileSha({
        owner,
        repo,
        path: cleanPath,
        token: cleanToken,
        fetchImpl
      });
      if (!shaLookup.ok) {
        return { ok: false, message: formatError('Could not upload', shaLookup.status) };
      }
      currentSha = shaLookup.sha;
    }

    const response = await putRepoContent({
      owner,
      repo,
      path: cleanPath,
      token: cleanToken,
      base64Content,
      message: message || `Upload ${cleanPath}`,
      sha: currentSha,
      fetchImpl
    });

    if (!response || !response.ok) {
      return { ok: false, message: formatError('Could not upload', response?.status) };
    }
    const data = await response.json();
    return {
      ok: true,
      path: data?.content?.path || cleanPath,
      sha: data?.content?.sha || ''
    };
  } catch {
    return { ok: false, message: 'Could not upload: Network error.' };
  }
}

export async function loadRemoteApps({
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  token,
  fetchImpl = fetch
}) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/apps.json`;
  const headers = { Accept: 'application/vnd.github+json' };
  const cleanToken = sanitizeToken(token);
  if (cleanToken) headers.Authorization = `Bearer ${cleanToken}`;
  try {
    const response = await fetchImpl(url, { headers });
    if (!response || !response.ok) {
      return { ok: false, message: 'Could not load listing', apps: [], sha: '' };
    }
    const data = await response.json();
    const decoded = typeof Buffer !== 'undefined'
      ? Buffer.from(data.content, 'base64').toString('utf8')
      : atob(data.content.replace(/\n/g, ''));
    return { ok: true, apps: JSON.parse(decoded), sha: data.sha };
  } catch {
    return { ok: false, message: 'Could not load listing', apps: [], sha: '' };
  }
}

export function emptyApp() {
  return {
    slug: '',
    name: '',
    developer: '8BiT Softworks',
    blurb: '',
    description: '',
    iconUrl: '',
    apkUrl: '',
    version: '',
    size: '',
    category: '',
    tags: [],
    rating: '',
    downloads: '',
    updatedAt: '',
    featured: false,
    screenshots: []
  };
}

/* ------------------------------------------------------------------ *
 * Per-app detail pages
 *
 * Every app in apps.json needs a real file at app/<slug>/index.html,
 * otherwise GitHub Pages answers 404. The admin panel generates that
 * file on save using buildAppPageHtml(), so adding an app is one step.
 * ------------------------------------------------------------------ */

export const SITE_URL = 'https://adnanxmacro.github.io/8bit-softworks/';

const SCHEMA_CATEGORY = {
  games: 'GameApplication',
  media: 'MultimediaApplication',
  video: 'MultimediaApplication',
  music: 'MultimediaApplication',
  tools: 'UtilitiesApplication',
  utilities: 'UtilitiesApplication',
  productivity: 'BusinessApplication',
  education: 'EducationalApplication',
  social: 'SocialNetworkingApplication'
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function jsonLd(value) {
  // Prevent "</script>" or "<!--" inside data from breaking out of the tag.
  return JSON.stringify(value, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function absoluteUrl(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  return `${SITE_URL}${v.replace(/^\.?\/+/, '')}`;
}

function clip(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

export function appPagePath(slug) {
  return `app/${slug}/index.html`;
}

export function buildAppPageHtml(app) {
  const slug = String(app?.slug || '').trim();
  const name = String(app?.name || slug || 'App').trim();
  const developer = String(app?.developer || '8BiT Softworks').trim();
  const pageUrl = `${SITE_URL}app/${slug}/`;
  const icon = absoluteUrl(app?.iconUrl);
  const tags = Array.isArray(app?.tags) ? app.tags.filter(Boolean) : [];
  const blurb = String(app?.blurb || '').trim();
  const longText = String(app?.description || blurb || '').trim();

  const title = `${name} APK — ${blurb ? clip(blurb, 60) : 'Android app'} | 8BiT Softworks`;
  const metaDescription = clip(
    `Download ${name} for Android by ${developer}. ${longText || blurb} Free APK from GitHub.`,
    300
  );
  const keywords = [name, `${name} APK`, `${name} Android`, ...tags, app?.category, developer]
    .filter(Boolean)
    .join(', ');
  const schemaCategory =
    SCHEMA_CATEGORY[String(app?.category || '').trim().toLowerCase()] || 'MobileApplication';

  const software = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name,
    description: clip(longText || blurb, 300),
    applicationCategory: schemaCategory,
    operatingSystem: 'Android',
    url: pageUrl,
    author: { '@type': 'Organization', name: developer, url: SITE_URL },
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
  };
  if (app?.version) software.softwareVersion = String(app.version);
  if (icon) software.image = icon;
  if (/^https:\/\//i.test(String(app?.apkUrl || ''))) software.downloadUrl = app.apkUrl;
  if (tags.length) software.keywords = tags.join(', ');

  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: '8BiT Softworks', item: SITE_URL },
      { '@type': 'ListItem', position: 2, name, item: pageUrl }
    ]
  };

  const downloadLink = /^https:\/\//i.test(String(app?.apkUrl || ''))
    ? `<p><a href="${esc(app.apkUrl)}" rel="noopener">Download ${esc(name)} APK</a> · <a href="../../">All 8BiT Softworks apps</a></p>`
    : '<p><a href="../../">All 8BiT Softworks apps</a></p>';

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(metaDescription)}">
    <meta name="theme-color" content="#08080a">
    <meta name="keywords" content="${esc(keywords)}">
    <meta name="author" content="${esc(developer)}">
    <meta name="robots" content="index, follow, max-image-preview:large">
    <link rel="canonical" href="${esc(pageUrl)}">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="8BiT Softworks">
    <meta property="og:title" content="${esc(title)}">
    <meta property="og:description" content="${esc(metaDescription)}">
    <meta property="og:url" content="${esc(pageUrl)}">${icon ? `\n    <meta property="og:image" content="${esc(icon)}">` : ''}
    <meta name="twitter:card" content="summary">
    <script type="application/ld+json">
${jsonLd(software)}
    </script>
    <script type="application/ld+json">
${jsonLd(breadcrumb)}
    </script>
    <link rel="icon" href="../../favicon.ico" sizes="any">
    <link rel="icon" type="image/png" sizes="48x48" href="../../icon-48.png">
    <link rel="icon" type="image/png" sizes="192x192" href="../../icon-192.png">
    <link rel="apple-touch-icon" href="../../apple-touch-icon.png">
    <link rel="stylesheet" href="../../css/store.css">
  </head>
  <body>
    <div class="ambient-bg" aria-hidden="true">
      <span class="orb orb-1"></span>
      <span class="orb orb-2"></span>
      <span class="orb orb-3"></span>
    </div>
    <header class="site-header">
      <a class="brand-lockup" href="../../" aria-label="8BiT Softworks home">
        <svg class="brand-mark" viewBox="0 0 64 64" role="img" aria-hidden="true">
          <defs>
            <linearGradient id="brand" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stop-color="#ff5566"/>
              <stop offset="0.5" stop-color="#e11d2a"/>
              <stop offset="1" stop-color="#a80e1c"/>
            </linearGradient>
          </defs>
          <rect width="64" height="64" rx="15" fill="#0a0a0c"/>
          <rect x="2" y="2" width="60" height="60" rx="13.5" fill="none" stroke="url(#brand)" stroke-width="2.5"/>
          <text x="32" y="31" font-family="Arial, sans-serif" font-size="27" font-weight="800" fill="#f4f4f6" text-anchor="middle">8</text>
          <text x="32" y="55" font-family="Arial, sans-serif" font-size="22" font-weight="800" fill="url(#brand)" text-anchor="middle">B</text>
          <circle cx="53" cy="11" r="2.5" fill="#ff5566"/>
        </svg>
        <span class="brand-text">
          <span class="brand">8BiT Softworks</span>
          <span class="brand-sub">Android studio</span>
        </span>
      </a>
      <span class="header-spacer"></span>
      <a class="header-link" href="../../">Back to store</a>
    </header>
    <main class="wrap" id="app">
      <!-- Static fallback for crawlers / no-JS. Replaced by the live app page once JS loads. -->
      <h1>${esc(name)} — Android app by ${esc(developer)}</h1>
      <p>${esc(clip(longText || blurb, 400))}</p>
      ${downloadLink}
    </main>
    <footer class="footer">
      <nav class="footer-links" aria-label="Footer">
        <a href="../../about/">About us</a>
        <a href="../../terms/">Terms of Service</a>
        <a href="../../privacy/">Privacy Policy</a>
        <a href="https://mail.google.com/mail/?view=cm&amp;fs=1&amp;to=8bitofficials.care@gmail.com" target="_blank" rel="noopener">Get in touch</a>
      </nav>
      <p><strong>8BiT Softworks</strong><span class="dot">•</span>Independent Android apps<span class="dot">•</span>Install from GitHub</p>
      <p class="footer-copy">&copy; 2026 8BiT Softworks. All rights reserved.</p>
    </footer>
    <script type="module">
      import { mountAppPage, slugFromPath } from '../../js/store.js';
      mountAppPage(document.getElementById('app'), slugFromPath(location.pathname) || ${JSON.stringify(slug)});
    </script>
    <!-- Cloudflare Web Analytics --><script type='module' src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "962bea61ab704492a7584c4f9437510a"}'></script><!-- End Cloudflare Web Analytics -->
  </body>
</html>
`;
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s/g, '');
  if (typeof Buffer !== 'undefined') return Buffer.from(clean, 'base64').toString('utf8');
  const binary = atob(clean);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function fetchFileText({ owner = DEFAULT_OWNER, repo = DEFAULT_REPO, path, token, fetchImpl = fetch }) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` };
  const response = await fetchImpl(url, { headers });
  if (!response) return { ok: false, status: 0 };
  if (response.status === 404) return { ok: true, exists: false, sha: '', text: '' };
  if (!response.ok) return { ok: false, status: response.status };
  const data = await response.json();
  return { ok: true, exists: true, sha: data?.sha || '', text: base64ToUtf8(data?.content || '') };
}

/**
 * Create (or refresh) app/<slug>/index.html. Does nothing when the file on
 * GitHub is already identical, so repeated saves do not spam commits.
 */
export async function ensureAppPage({
  token,
  app,
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  fetchImpl = fetch
}) {
  const cleanToken = sanitizeToken(token);
  if (!cleanToken) return { ok: false, message: 'Could not create page: GitHub token is required.' };
  const slug = String(app?.slug || '').trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return {
      ok: false,
      message: `Could not create page: "${slug}" is not a valid slug (use lowercase letters, numbers and dashes).`
    };
  }
  const path = appPagePath(slug);
  const html = buildAppPageHtml(app);
  try {
    const current = await fetchFileText({ owner, repo, path, token: cleanToken, fetchImpl });
    if (!current.ok) return { ok: false, message: formatError('Could not create page', current.status) };
    if (current.exists && current.text === html) return { ok: true, path, changed: false };
    const response = await putRepoContent({
      owner,
      repo,
      path,
      token: cleanToken,
      base64Content: utf8ToBase64(html),
      message: current.exists ? `Update page for ${slug}` : `Create page for ${slug}`,
      sha: current.sha,
      fetchImpl
    });
    if (!response || !response.ok) {
      return { ok: false, message: formatError('Could not create page', response?.status) };
    }
    return { ok: true, path, changed: true, created: !current.exists };
  } catch {
    return { ok: false, message: 'Could not create page: Network error.' };
  }
}

/** Add any missing app/<slug>/ URLs to sitemap.xml in a single commit. */
export async function ensureSitemapEntries({
  token,
  apps,
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  fetchImpl = fetch
}) {
  const cleanToken = sanitizeToken(token);
  if (!cleanToken) return { ok: false, message: 'Could not update sitemap: GitHub token is required.' };
  try {
    const current = await fetchFileText({ owner, repo, path: 'sitemap.xml', token: cleanToken, fetchImpl });
    if (!current.ok) return { ok: false, message: formatError('Could not update sitemap', current.status) };
    if (!current.exists) return { ok: true, changed: false };
    let xml = current.text;
    let changed = false;
    for (const app of apps || []) {
      const slug = String(app?.slug || '').trim();
      if (!slug) continue;
      const loc = `${SITE_URL}app/${slug}/`;
      if (xml.includes(`<loc>${loc}</loc>`)) continue;
      const lastmod = /^\d{4}-\d{2}-\d{2}$/.test(String(app.updatedAt || ''))
        ? app.updatedAt
        : new Date().toISOString().slice(0, 10);
      const entry = `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <priority>0.8</priority>\n  </url>\n`;
      xml = xml.replace('</urlset>', `${entry}</urlset>`);
      changed = true;
    }
    if (!changed) return { ok: true, changed: false };
    const response = await putRepoContent({
      owner,
      repo,
      path: 'sitemap.xml',
      token: cleanToken,
      base64Content: utf8ToBase64(xml),
      message: 'Add app pages to sitemap',
      sha: current.sha,
      fetchImpl
    });
    if (!response || !response.ok) {
      return { ok: false, message: formatError('Could not update sitemap', response?.status) };
    }
    return { ok: true, changed: true };
  } catch {
    return { ok: false, message: 'Could not update sitemap: Network error.' };
  }
}

/* ------------------------------------------------------------------ *
 * Home page SEO (index.html)
 *
 * The catalog is drawn by JavaScript, but search engines also read the
 * static HTML. These regions of index.html are regenerated from apps.json
 * on every admin save so that new apps are always mentioned there:
 *   <!-- apps-meta:start -->     description, keywords, og/twitter text
 *   <!-- apps-itemlist:start --> JSON-LD ItemList of app pages
 *   <!-- apps-static:start -->   crawler/no-JS list of apps
 * The <title>, canonical URL and everything else are never touched.
 * ------------------------------------------------------------------ */

function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function renderHomeSeo(apps) {
  const list = (apps || []).filter((a) => a && a.slug && a.name);
  const names = list.map((a) => a.name);
  const description =
    `8BiT Softworks is an independent Android studio. Download ${joinNames(names)} ` +
    'as free APKs straight from GitHub. No Play Store account required.';
  const shortDescription = `Download ${joinNames(names)} from GitHub. No Play Store account required.`;
  const keywords = [
    '8BiT Softworks',
    '8bit softworks apps',
    'Android APK download',
    ...list.flatMap((a) => [a.name, `${a.name} APK`, ...(Array.isArray(a.tags) ? a.tags : [])]),
    'independent Android developer'
  ];
  const uniqueKeywords = [...new Set(keywords.filter(Boolean))].join(', ');

  const meta = [
    `<meta name="description" content="${esc(clip(description, 300))}">`,
    `<meta property="og:description" content="${esc(clip(shortDescription, 200))}">`,
    `<meta name="twitter:description" content="${esc(clip(shortDescription, 200))}">`,
    `<meta name="keywords" content="${esc(uniqueKeywords)}">`
  ]
    .map((l) => `    ${l}`)
    .join('\n');

  const itemList = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: '8BiT Softworks Android apps',
    itemListElement: list.map((a, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: `${SITE_URL}app/${a.slug}/`,
      name: a.name
    }))
  };
  const itemListHtml = `    <script type="application/ld+json">\n${jsonLd(itemList)}\n    </script>`;

  const staticHtml =
    '        <ul class="static-apps">\n' +
    list
      .map((a) => {
        const text = clip([a.blurb, a.description].filter(Boolean).join(' '), 220);
        return `          <li><a href="app/${esc(a.slug)}/"><strong>${esc(a.name)}</strong></a> — ${esc(text)}</li>`;
      })
      .join('\n') +
    '\n        </ul>';

  return { meta, itemList: itemListHtml, static: staticHtml };
}

/** Returns the new HTML, or null when the marker regions are missing. */
export function applyHomeSeo(html, apps) {
  const seo = renderHomeSeo(apps);
  let out = String(html);
  for (const [region, body] of [
    ['apps-meta', seo.meta],
    ['apps-itemlist', seo.itemList],
    ['apps-static', seo.static]
  ]) {
    const re = new RegExp(`(<!-- ${region}:start -->)[\\s\\S]*?(\\n[ \\t]*<!-- ${region}:end -->)`);
    if (!re.test(out)) return null;
    out = out.replace(re, (_, a, b) => `${a}\n${body}${b}`);
  }
  return out;
}

export async function ensureHomePage({
  token,
  apps,
  owner = DEFAULT_OWNER,
  repo = DEFAULT_REPO,
  fetchImpl = fetch
}) {
  const cleanToken = sanitizeToken(token);
  if (!cleanToken) return { ok: false, message: 'Could not update home page: GitHub token is required.' };
  try {
    const current = await fetchFileText({ owner, repo, path: 'index.html', token: cleanToken, fetchImpl });
    if (!current.ok) return { ok: false, message: formatError('Could not update home page', current.status) };
    if (!current.exists) return { ok: true, changed: false };
    const next = applyHomeSeo(current.text, apps);
    if (next === null) {
      return { ok: false, message: 'Could not update home page: marker comments missing in index.html.' };
    }
    if (next === current.text) return { ok: true, changed: false };
    const response = await putRepoContent({
      owner,
      repo,
      path: 'index.html',
      token: cleanToken,
      base64Content: utf8ToBase64(next),
      message: 'Update home page app list',
      sha: current.sha,
      fetchImpl
    });
    if (!response || !response.ok) {
      return { ok: false, message: formatError('Could not update home page', response?.status) };
    }
    return { ok: true, changed: true };
  } catch {
    return { ok: false, message: 'Could not update home page: Network error.' };
  }
}
