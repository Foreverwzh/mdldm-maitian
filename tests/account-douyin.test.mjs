import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

async function fixture(t, pages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-douyin-account-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(new URL('../src/account-douyin.mjs', import.meta.url), path.join(dir, 'account-douyin.mjs'));
  fs.writeFileSync(path.join(dir, 'driver.mjs'), `
    export const withTab = async (url, fn) => fn(1);
    export const evaluate = async (id, code) => globalThis.__douyinTest.evaluate(code);
    export const click = async (id, code) => globalThis.__douyinTest.click(code);
    export const sleep = async () => {};
  `);
  let current = 0, scrolls = 0, windowScrolls = 0, decoyScrolls = 0;
  const context = () => {
    const page = pages[current];
    const next = page.next === undefined ? null : { disabled: page.next === false, className: '', parentElement: null, getAttribute: () => null };
    const cards = (page.videos || []).map(video => ({ __reactFiber$test: { memoizedProps: { data: video } } }));
    const advance = () => {
      const hold = page.holdScrolls ?? 1;
      if (page.next == null && !page.stuck && scrolls >= hold && current < pages.length - 1) current++;
    };
    const listBox = page.listScroll === false ? null : {
      className: 'list-scroll',
      scrollHeight: 4000,
      clientHeight: 600,
      get scrollTop() { return 0; },
      set scrollTop(value) { scrolls++; advance(); },
    };
    const decoy = {
      className: 'tall-wrapper',
      scrollHeight: 9000,
      clientHeight: 500,
      get scrollTop() { return 0; },
      set scrollTop(value) { decoyScrolls++; },
    };
    return vm.createContext({ Date, window: {
      scrollTo() {
        windowScrolls++;
        if (page.listScroll === false) { scrolls++; advance(); }
      },
    }, document: {
      body: { innerText: page.text || '', scrollHeight: 3000 },
      querySelectorAll: selector => {
        const sel = String(selector);
        const matchKey = page.cardSelectorKey || 'video-card-info';
        if (sel.includes(matchKey)) return cards;
        if (selector === '*') return [decoy, listBox].filter(Boolean);
        return [];
      },
      querySelector: selector => {
        const sel = String(selector);
        if (sel.includes('list-scroll')) return listBox;
        if (sel.includes('list-header') || sel.includes('pagination') || sel.includes('page-item')) {
          return page.statsText == null ? null : { className: 'list-header', innerText: page.statsText };
        }
        if (sel.includes('下一页') || sel.includes('page-next') || sel.includes('Next Page')) return next;
        return null;
      },
    } });
  };
  const original = globalThis.__douyinTest;
  globalThis.__douyinTest = {
    evaluate: code => vm.runInContext(code, context()),
    click: code => {
      assert.match(code, /next|下一页/i);
      if (pages[current].next == null) throw new Error('滚动加载不应再点击下一页');
      if (!pages[current].stuck) current++;
    },
  };
  t.after(() => { globalThis.__douyinTest = original; });
  const api = await import(new URL(`file://${path.join(dir, 'account-douyin.mjs')}`));
  return {
    collectDouyinVideos: api.collectDouyinVideos,
    scrolls: () => scrolls,
    windowScrolls: () => windowScrolls,
    decoyScrolls: () => decoyScrolls,
  };
}
const video = (id, views) => ({ aweme_id: id, desc: `说明 ${id}`, item_title: `视频 ${id}`, create_time: 1700000000, statistics: { play_count: views, digg_count: 2, comment_count: 3, collect_count: 4, share_count: 5 } });

test('Douyin reads all published pages, preserves zero views, and excludes future/review items', async t => {
  const api = await fixture(t, [
    { videos: [video('101', 0), { ...video('102', 999), status: { in_reviewing: true } }], next: true },
    { videos: [video('103', 1), { ...video('104', 999), publish_time: 9999999999 }], next: false },
  ]);
  const rows = await api.collectDouyinVideos();
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { id: '101', title: '视频 101', url: 'https://www.douyin.com/video/101', publishedAt: '2023-11-14T22:13:20.000Z', views: 0, likes: 2, comments: 3, favorites: 4, shares: 5, extra: {} },
    { id: '103', title: '视频 103', url: 'https://www.douyin.com/video/103', publishedAt: '2023-11-14T22:13:20.000Z', views: 1, likes: 2, comments: 3, favorites: 4, shares: 5, extra: {} },
  ]);
  assert.equal(api.scrolls(), 0);
});

test('Douyin rejects login and malformed video metrics instead of saving an empty success', async t => {
  await t.test('login', async t => {
    const api = await fixture(t, [{ text: '请扫码登录' }]);
    await assert.rejects(api.collectDouyinVideos(), /登录/);
  });
  await t.test('metrics', async t => {
    const api = await fixture(t, [{ videos: [{ ...video('101', 5), statistics: undefined }], next: false }]);
    await assert.rejects(api.collectDouyinVideos(), /数据|统计/);
  });
});

test('Douyin detects a next-page action that never changes the list', async t => {
  const api = await fixture(t, [{ videos: [video('101', 5)], next: true, stuck: true }]);
  await assert.rejects(api.collectDouyinVideos(), /翻页后作品列表未变化/);
  assert.equal(api.scrolls(), 0);
});

test('Douyin accepts an explicitly empty account', async t => {
  const api = await fixture(t, [{ text: '暂无作品' }]);
  assert.deepEqual(await api.collectDouyinVideos(), []);
});

test('Douyin scroll-loads when the page has no next control and stops at 没有更多', async t => {
  const api = await fixture(t, [
    { videos: [video('301', 1)] },
    { videos: [video('301', 1), video('302', 2)], text: '没有更多' },
  ]);
  const rows = await api.collectDouyinVideos();
  assert.deepEqual(rows.map(row => row.id), ['301', '302']);
  assert.equal(api.scrolls(), 1);
  assert.equal(api.windowScrolls(), 0);
  assert.equal(api.decoyScrolls(), 0);
});

test('Douyin accepts one screen only when the matching total is in the stats container', async t => {
  const api = await fixture(t, [
    { videos: [video('101', 5)], statsText: '共 1 条', text: '简介里写了共 9 条' },
    { videos: [video('101', 5), video('102', 8)], text: '没有更多' },
  ]);
  assert.equal((await api.collectDouyinVideos()).length, 1);
  assert.equal(api.scrolls(), 0);
});

test('Douyin does not finish the first screen because a description says 共 N 条', async t => {
  const api = await fixture(t, [
    { videos: [video('401', 1), video('402', 2)], text: '作品简介：今天共 1 条花絮' },
    { videos: [video('401', 1), video('402', 2), video('403', 3)], text: '到底了' },
  ]);
  assert.deepEqual((await api.collectDouyinVideos()).map(row => row.id), ['401', '402', '403']);
});

test('Douyin scroll mode gives up after three scrolls that add no cards', async t => {
  const api = await fixture(t, [
    { videos: [video('201', 5)], holdScrolls: 4 },
    { videos: [video('201', 5), video('202', 9)], text: '没有更多' },
  ]);
  const rows = await api.collectDouyinVideos();
  assert.deepEqual(rows.map(row => row.id), ['201']);
  assert.equal(api.scrolls(), 3);
});

test('Douyin scrolls the window when list-scroll is missing', async t => {
  const api = await fixture(t, [
    { videos: [video('501', 1)], listScroll: false },
    { videos: [video('501', 1), video('502', 2)], listScroll: false, text: '全部加载完成' },
  ]);
  assert.deepEqual((await api.collectDouyinVideos()).map(row => row.id), ['501', '502']);
  assert.equal(api.windowScrolls(), 1);
  assert.equal(api.decoyScrolls(), 0);
});

test('Douyin rejects blank or boolean metric values instead of inventing counts', async t => {
  const api = await fixture(t, [{ videos: [{ ...video('101', 5), statistics: { play_count: '' } }], next: false }]);
  await assert.rejects(api.collectDouyinVideos(), /统计数据格式/);
});

test('Douyin supports redesigned video-card-v2 and creator-work-card- selectors', async t => {
  for (const cardSelectorKey of ['video-card-v2', 'creator-work-card-']) {
    const api = await fixture(t, [{ videos: [video('601', 91)], next: false, cardSelectorKey }]);
    const rows = await api.collectDouyinVideos();
    assert.deepEqual(rows.map(r => [r.id, r.views]), [['601', 91]]);
  }
});
