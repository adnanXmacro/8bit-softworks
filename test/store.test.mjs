import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadApps,
  findAppBySlug,
  renderCatalog,
  renderAppPage,
  collectCategories,
  filterApps,
  renderFeatured,
  renderStore,
  resolveAssetUrl
} from '../js/store.js';

const sampleApps = [
  {
    slug: 'quiz-chaos',
    name: 'Quiz Chaos',
    developer: '8BiT Softworks',
    blurb: 'Trivia that does not sit still.',
    description: 'Fast quiz rounds.',
    iconUrl: 'https://example.com/qc.png',
    apkUrl: 'https://github.com/adnanXmacro/Qq/raw/main/QuizChaos_vanilla.apk',
    version: '1.0',
    size: '12 MB',
    category: 'Games',
    tags: ['Trivia', 'Casual'],
    rating: 4.6,
    downloads: '12K+',
    updatedAt: '2026-09-28',
    featured: false,
    screenshots: ['https://example.com/qc-1.png']
  },
  {
    slug: 'open-tube',
    name: 'Open Tube',
    developer: '8BiT Softworks',
    blurb: 'Watch without the clutter.',
    description: 'YouTube client.',
    iconUrl: 'https://example.com/ot.png',
    apkUrl: 'https://github.com/adnanXmacro/Project-Xpark/releases/download/v1.2.2/OpenTube-1.2.2.apk',
    version: '1.2.2',
    size: '8 MB',
    category: 'Media',
    tags: ['Video', 'Open Source'],
    rating: 4.8,
    downloads: '38K+',
    updatedAt: '2026-10-02',
    featured: true,
    screenshots: ['https://example.com/ot-1.png']
  }
];

function jsonResponse(body, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

test('loadApps returns apps from a JSON array', async () => {
  const fetchImpl = async () => jsonResponse(sampleApps);
  const result = await loadApps(fetchImpl, 'apps.json');
  assert.equal(result.ok, true);
  assert.equal(result.apps.length, 2);
  assert.equal(result.apps[0].slug, 'quiz-chaos');
});

test('loadApps returns apps unavailable when JSON is invalid', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new Error('bad json');
    },
    text: async () => '{not json'
  });
  const result = await loadApps(fetchImpl, 'apps.json');
  assert.equal(result.ok, false);
  assert.match(result.message, /apps unavailable/i);
});

test('loadApps returns apps unavailable when fetch fails', async () => {
  const fetchImpl = async () => {
    throw new Error('network');
  };
  const result = await loadApps(fetchImpl, 'apps.json');
  assert.equal(result.ok, false);
  assert.match(result.message, /apps unavailable/i);
});

test('renderCatalog shows two cards with names and app links', () => {
  const html = renderCatalog(sampleApps);
  assert.match(html, /Quiz Chaos/);
  assert.match(html, /Open Tube/);
  assert.match(html, /app\/quiz-chaos\//);
  assert.match(html, /app\/open-tube\//);
  assert.match(html, /Get|Install/i);
});

test('renderAppPage Install href is the GitHub APK URL', () => {
  const html = renderAppPage(sampleApps[1]);
  assert.match(html, /href="https:\/\/github.com\/adnanXmacro\/Project-Xpark\/releases\/download\/v1\.2\.2\/OpenTube-1\.2\.2\.apk"/);
  assert.match(html, /8BiT Softworks/);
  assert.match(html, /1\.2\.2/);
});

test('renderAppPage Quiz Chaos Install href is the GitHub raw APK URL', () => {
  const html = renderAppPage(sampleApps[0]);
  assert.match(html, /href="https:\/\/github.com\/adnanXmacro\/Qq\/raw\/main\/QuizChaos_vanilla.apk"/);
});

test('renderAppPage disables Install when apkUrl is empty', () => {
  const html = renderAppPage({ ...sampleApps[0], apkUrl: '' });
  assert.doesNotMatch(html, /href="https:\/\/github.com\/adnanXmacro\/Qq\/raw\/main\/QuizChaos_vanilla.apk"/);
  assert.match(html, /disabled|aria-disabled="true"/i);
});

test('findAppBySlug returns the matching app', () => {
  assert.equal(findAppBySlug(sampleApps, 'open-tube').name, 'Open Tube');
});

test('findAppBySlug returns null when missing', () => {
  assert.equal(findAppBySlug(sampleApps, 'missing'), null);
});

test('renderAppPage includes four sideload steps by default', () => {
  const html = renderAppPage(sampleApps[0]);
  assert.match(html, /unknown sources/i);
  const steps = html.match(/<li[\s>]/gi) || [];
  assert.ok(steps.length >= 4);
});

test('seed apps.json lists Quiz Chaos, Open Tube and OpenStream with GitHub APK URLs', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const apps = JSON.parse(readFileSync(join(root, 'apps.json'), 'utf8'));
  assert.equal(apps.length, 3);
  const qc = apps.find((a) => a.slug === 'quiz-chaos');
  const ot = apps.find((a) => a.slug === 'open-tube');
  const os = apps.find((a) => a.slug === 'openstream');
  assert.equal(qc.apkUrl, 'https://github.com/adnanXmacro/Qq/raw/main/QuizChaos_vanilla.apk');
  assert.match(ot.apkUrl, /^https:\/\/github\.com\/adnanXmacro\/Project-Xpark\/releases\/download\/v[\d.]+\/OpenTube-[\d.]+\.apk$/);
  assert.equal(os.apkUrl, 'https://github.com/adnanXmacro/Download-OpenStream-/releases/download/v1.6.5/OpenStream.apk');
  assert.equal(qc.developer, '8BiT Softworks');
  assert.equal(ot.developer, '8BiT Softworks');
  assert.equal(os.developer, '8BiT Softworks');
});

test('seed apps.json exposes the extended catalog fields', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const apps = JSON.parse(readFileSync(join(root, 'apps.json'), 'utf8'));
  const ot = apps.find((a) => a.slug === 'open-tube');
  assert.equal(ot.category, 'Media');
  assert.equal(ot.featured, true);
  assert.equal(typeof ot.rating, 'number');
  assert.ok(ot.downloads);
  assert.match(ot.updatedAt, /^\d{4}-\d{2}-\d{2}$/);
});

test('collectCategories returns unique categories in order', () => {
  assert.deepEqual(collectCategories(sampleApps), ['Games', 'Media']);
  assert.deepEqual(collectCategories([]), []);
});

test('filterApps matches by query across name, tags and category', () => {
  assert.equal(filterApps(sampleApps, { query: 'trivia' }).length, 1);
  assert.equal(filterApps(sampleApps, { query: 'open tube' }).length, 1);
  assert.equal(filterApps(sampleApps, { query: 'youtube' }).length, 1);
  assert.equal(filterApps(sampleApps, { query: 'zzz' }).length, 0);
});

test('filterApps filters by category', () => {
  assert.equal(filterApps(sampleApps, { category: 'Games' })[0].slug, 'quiz-chaos');
  assert.equal(filterApps(sampleApps, { category: 'All' }).length, 2);
});

test('renderFeatured highlights the chosen app', () => {
  const html = renderFeatured(sampleApps[1]);
  assert.match(html, /Open Tube/);
  assert.match(html, /app\/open-tube\//);
  assert.match(html, /Featured/i);
});

test('renderStore includes search, category chips and a view toggle', () => {
  const html = renderStore(sampleApps);
  assert.match(html, /id="store-search"/);
  assert.match(html, /data-category="Games"/);
  assert.match(html, /data-category="Media"/);
  assert.match(html, /data-view="list"/);
  assert.match(html, /data-view="grid"/);
  assert.match(html, /class="featured"/);
});

test('renderAppPage shows stats badges, tags and a lightbox hook', () => {
  const html = renderAppPage(sampleApps[1]);
  assert.match(html, /4\.8/);
  assert.match(html, /38K\+/);
  assert.match(html, /data-shot="https:\/\/example\.com\/ot-1\.png"/);
  assert.match(html, /class="tag"/);
  assert.match(html, /Oct 2, 2026/);
});

test('renderAppPage shows a placeholder when there are no screenshots', () => {
  const html = renderAppPage({ ...sampleApps[1], screenshots: [] });
  assert.match(html, /gallery-note/);
  assert.doesNotMatch(html, /data-shot/);
});

test('resolveAssetUrl resolves repo-relative paths with prefix and leaves https URLs intact', () => {
  assert.equal(resolveAssetUrl('https://example.com/icon.png', '../../'), 'https://example.com/icon.png');
  assert.equal(resolveAssetUrl('assets/apps/open-tube/icon.png', '../../'), '../../assets/apps/open-tube/icon.png');
  assert.equal(resolveAssetUrl('./assets/apps/open-tube/ui-1.png', '../'), '../assets/apps/open-tube/ui-1.png');
});

