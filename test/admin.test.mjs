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
