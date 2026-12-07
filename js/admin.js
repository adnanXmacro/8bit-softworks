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
