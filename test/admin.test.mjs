import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  unlockAdmin,
  saveApps,
  uploadRepoFile,
  tokenStorage,
  maskToken,
  sanitizeToken,
  slugify
} from '../js/admin.js';

test('wrong password stays on the gate', () => {
  const result = unlockAdmin('000000');
  assert.equal(result.unlocked, false);
  assert.equal(result.showEditor, false);
});

test('correct password unlocks the editor', () => {
  const result = unlockAdmin('111005376');
  assert.equal(result.unlocked, true);
  assert.equal(result.showEditor, true);
});

test('save without token shows could not save', async () => {
  const result = await saveApps({
    token: '',
    apps: [{ slug: 'quiz-chaos', name: 'Quiz Chaos' }],
    fetchImpl: async () => {
      throw new Error('should not fetch');
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /could not save/i);
});

test('save with GitHub 401 shows could not save and keeps token out of the message', async () => {
  const token = 'ghp_super_secret_token_value';
  const result = await saveApps({
    token,
    apps: [{ slug: 'quiz-chaos', name: 'Quiz Chaos' }],
    sha: 'abc',
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message: 'Bad credentials' }),
      text: async () => 'Bad credentials'
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /could not save/i);
  assert.equal(result.message.includes(token), false);
});

test('save with GitHub 403 or 404 shows could not save', async () => {
  for (const status of [403, 404]) {
    const result = await saveApps({
      token: 'tok',
      apps: [{ slug: 'open-tube', name: 'Open Tube' }],
      fetchImpl: async () => ({
        ok: false,
        status,
        json: async () => ({}),
        text: async () => ''
      })
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /could not save/i);
  }
});

test('save commits apps.json through the GitHub Contents API', async () => {
  const calls = [];
  const result = await saveApps({
    token: 'tok123',
    owner: 'adnanXmacro',
    repo: '8bit-softworks',
    apps: [{ slug: 'quiz-chaos', name: 'Quiz Chaos', apkUrl: 'https://github.com/x/y.apk' }],
    sha: 'deadbeef',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({ content: { sha: 'newsha' } }),
        text: async () => '{}'
      };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://api.github.com/repos/adnanXmacro/8bit-softworks/contents/apps.json'
  );
  assert.equal(calls[0].options.method, 'PUT');
  const auth = calls[0].options.headers.Authorization || calls[0].options.headers.authorization;
  assert.match(auth, /tok123/);
  const body = JSON.parse(calls[0].options.body);
  assert.ok(body.content);
  assert.equal(body.sha, 'deadbeef');
  const decoded = Buffer.from(body.content, 'base64').toString('utf8');
  assert.match(decoded, /quiz-chaos/);
});

test('token storage persists and restores tokens in localStorage', () => {
  const fakeLocal = {
    store: {},
    setItem(k, v) {
      this.store[k] = v;
    },
    getItem(k) {
      return this.store[k] ?? null;
    },
    removeItem(k) {
      delete this.store[k];
    }
  };
  tokenStorage.setToken('Bearer ghp_saved_token_1234');
  tokenStorage.persistTo(fakeLocal);
  assert.equal(tokenStorage.getToken(), 'ghp_saved_token_1234');

  tokenStorage.clear();
  assert.equal(tokenStorage.getToken(), '');

  const loaded = tokenStorage.loadFrom(fakeLocal);
  assert.equal(loaded, 'ghp_saved_token_1234');
  assert.equal(tokenStorage.getToken(), 'ghp_saved_token_1234');

  const savedList = tokenStorage.saveEntry(fakeLocal, {
    label: 'Main PAT',
    token: 'ghp_saved_token_1234'
  });
  assert.equal(savedList.length, 1);
  assert.equal(savedList[0].label, 'Main PAT');
  assert.equal(savedList[0].masked, 'ghp_••••1234');
  assert.equal(maskToken('ghp_saved_token_1234'), 'ghp_••••1234');

  const afterRemove = tokenStorage.removeEntry(fakeLocal, savedList[0].id);
  assert.equal(afterRemove.length, 0);

  tokenStorage.clear();
  tokenStorage.persistTo(fakeLocal);
  assert.equal(tokenStorage.loadFrom(fakeLocal), '');
});

test('sanitizeToken trims whitespace and Bearer prefix', () => {
  assert.equal(sanitizeToken('  Bearer ghp_abc123  \n'), 'ghp_abc123');
  assert.equal(sanitizeToken('token ghp_xyz'), 'ghp_xyz');
});

test('slugify converts app names into clean URL slugs', () => {
  assert.equal(slugify('Open Tube! v2'), 'open-tube-v2');
});

test('saveApps fetches missing SHA automatically before committing', async () => {
  const calls = [];
  const result = await saveApps({
    token: 'tok_auto_sha',
    apps: [{ slug: 'quiz-chaos', name: 'Quiz Chaos' }],
    sha: '',
    fetchImpl: async (url, options) => {
      calls.push({ url, method: options?.method || 'GET', options });
      if ((options?.method || 'GET') === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ sha: 'fetched_sha_123' })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ content: { sha: 'committed_sha_456' } })
      };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.sha, 'committed_sha_456');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].method, 'PUT');
  assert.equal(JSON.parse(calls[1].options.body).sha, 'fetched_sha_123');
});

test('uploadRepoFile uploads binary image base64 to GitHub Contents API', async () => {
  const calls = [];
  const result = await uploadRepoFile({
    token: 'tok_img',
    path: 'assets/apps/quiz-chaos/icon.png',
    base64Content: 'iVBORw0KGgo=',
    fetchImpl: async (url, options) => {
      calls.push({ url, method: options?.method || 'GET', options });
      if ((options?.method || 'GET') === 'GET') {
        return { ok: false, status: 404 };
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ content: { path: 'assets/apps/quiz-chaos/icon.png', sha: 'imgsha' } })
      };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.path, 'assets/apps/quiz-chaos/icon.png');
  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].url,
    'https://api.github.com/repos/adnanXmacro/8bit-softworks/contents/assets/apps/quiz-chaos/icon.png'
  );
  assert.equal(calls[1].options.method, 'PUT');
  const body = JSON.parse(calls[1].options.body);
  assert.equal(body.content, 'iVBORw0KGgo=');
  assert.equal(body.sha, undefined);
});

import {
  buildAppPageHtml,
  ensureAppPage,
  ensureSitemapEntries,
  appPagePath
} from '../js/admin.js';

const sampleApp = {
  slug: 'openstream',
  name: 'OpenStream',
  developer: '8BiT Softworks',
  blurb: 'Your one stop solution',
  description: 'Ad free <b>movies</b> & "shows"',
  iconUrl: 'assets/apps/openstream/icon.jpg',
  apkUrl: 'https://github.com/x/y/OpenStream.apk',
  version: '1.6.5',
  category: 'Media',
  tags: ['Movies', 'Anime']
};

test('buildAppPageHtml renders a full detail page shell for the slug', () => {
  const html = buildAppPageHtml(sampleApp);
  assert.match(html, /static\.cloudflareinsights\.com\/beacon\.min\.js/);
  assert.match(html, /<link rel="canonical" href="https:\/\/adnanxmacro\.github\.io\/8bit-softworks\/app\/openstream\/">/);
  assert.match(html, /import \{ mountAppPage, slugFromPath \} from '\.\.\/\.\.\/js\/store\.js'/);
  assert.match(html, /slugFromPath\(location\.pathname\) \|\| "openstream"/);
  assert.match(html, /<main class="wrap" id="app">/);
  assert.match(html, /MultimediaApplication/);
  assert.match(html, /og:image" content="https:\/\/adnanxmacro\.github\.io\/8bit-softworks\/assets\/apps\/openstream\/icon\.jpg"/);
});

test('buildAppPageHtml escapes user-provided text', () => {
  const html = buildAppPageHtml({ ...sampleApp, name: 'A"><script>alert(1)</script>', slug: 'a' });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(ld.length, 2);
  ld.forEach((m) => JSON.parse(m[1]));
});

test('ensureAppPage creates app/<slug>/index.html when missing', async () => {
  const calls = [];
  const result = await ensureAppPage({
    token: 'tok',
    app: sampleApp,
    fetchImpl: async (url, options) => {
      calls.push({ url, method: options?.method || 'GET', options });
      if (!options?.method) return { ok: false, status: 404 };
      return { ok: true, status: 201, json: async () => ({ content: {} }) };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.created, true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith(`/contents/${appPagePath('openstream')}`));
  const body = JSON.parse(calls[1].options.body);
  assert.equal(body.sha, undefined);
  assert.equal(Buffer.from(body.content, 'base64').toString('utf8'), buildAppPageHtml(sampleApp));
});

test('ensureAppPage skips the write when the page is already up to date', async () => {
  const html = buildAppPageHtml(sampleApp);
  const calls = [];
  const result = await ensureAppPage({
    token: 'tok',
    app: sampleApp,
    fetchImpl: async (url, options) => {
      calls.push(options?.method || 'GET');
      return {
        ok: true,
        status: 200,
        json: async () => ({ sha: 'abc', content: Buffer.from(html).toString('base64') })
      };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, false);
  assert.deepEqual(calls, ['GET']);
});

test('ensureAppPage rejects bad slugs without touching the network', async () => {
  const result = await ensureAppPage({
    token: 'tok',
    app: { ...sampleApp, slug: '../evil' },
    fetchImpl: async () => {
      throw new Error('should not fetch');
    }
  });
  assert.equal(result.ok, false);
});

test('ensureSitemapEntries appends only missing app URLs', async () => {
  const xml = '<urlset>\n  <url>\n    <loc>https://adnanxmacro.github.io/8bit-softworks/app/a/</loc>\n  </url>\n</urlset>\n';
  let written = '';
  const result = await ensureSitemapEntries({
    token: 'tok',
    apps: [{ slug: 'a' }, { slug: 'b', updatedAt: '2026-10-02' }],
    fetchImpl: async (url, options) => {
      if (options?.method === 'PUT') {
        written = Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8');
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ sha: 's', content: Buffer.from(xml).toString('base64') }) };
    }
  });
  assert.equal(result.changed, true);
  assert.match(written, /app\/b\//);
  assert.equal(written.match(/app\/a\//g).length, 1);
});

import { applyHomeSeo, renderHomeSeo, ensureHomePage } from '../js/admin.js';
import { readFileSync } from 'node:fs';

const homeApps = [
  { slug: 'quiz-chaos', name: 'Quiz Chaos', blurb: 'Trivia.', tags: ['Medical'] },
  { slug: 'openstream', name: 'OpenStream', blurb: 'Movies & <shows>', tags: [] }
];

test('renderHomeSeo mentions every app and escapes text', () => {
  const seo = renderHomeSeo(homeApps);
  assert.match(seo.meta, /Download Quiz Chaos and OpenStream as free APKs/);
  assert.match(seo.static, /app\/openstream\//);
  assert.equal(seo.static.includes('<shows>'), false);
  assert.match(seo.itemList, /"position": 2/);
});

test('applyHomeSeo is idempotent, keeps the title, and needs markers', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const once = applyHomeSeo(html, homeApps);
  assert.ok(once);
  assert.equal(applyHomeSeo(once, homeApps), once);
  assert.equal(once.match(/<title>[^<]*<\/title>/)[0], html.match(/<title>[^<]*<\/title>/)[0]);
  assert.equal(applyHomeSeo('<html></html>', homeApps), null);
});

test('ensureHomePage writes only when the generated page differs', async () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const current = applyHomeSeo(html, homeApps);
  const methods = [];
  const same = await ensureHomePage({
    token: 'tok',
    apps: homeApps,
    fetchImpl: async (u, o) => {
      methods.push(o?.method || 'GET');
      return { ok: true, status: 200, json: async () => ({ sha: 's', content: Buffer.from(current).toString('base64') }) };
    }
  });
  assert.equal(same.changed, false);
  assert.deepEqual(methods, ['GET']);

  methods.length = 0;
  const changed = await ensureHomePage({
    token: 'tok',
    apps: [...homeApps, { slug: 'new-app', name: 'New App' }],
    fetchImpl: async (u, o) => {
      methods.push(o?.method || 'GET');
      if (o?.method === 'PUT') return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ sha: 's', content: Buffer.from(current).toString('base64') }) };
    }
  });
  assert.equal(changed.changed, true);
  assert.deepEqual(methods, ['GET', 'PUT']);
});
