import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const PUB_DIR = path.resolve(ROOT, '..', 'mdldm-maitian-publisher');

function makeFaststartMp4() {
  const box = (type, payload) => {
    const buf = Buffer.alloc(8 + payload.length);
    buf.writeUInt32BE(8 + payload.length, 0);
    buf.write(type, 4, 'latin1');
    payload.copy(buf, 8);
    return buf;
  };
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\x00\x00\x02\x00', 'latin1')),
    box('moov', Buffer.alloc(16)),
    box('mdat', Buffer.alloc(32)),
  ]);
}

const ALL_10_MD = `# 测试视觉 · 第 1 期｜全平台联调

> 序号：1

## 三、B站
**标题：**
全平台测试稿件标题

**简介：**
这是一段正常的 B 站视频简介。

**标签：**
#视觉创作 #短片

## 四、小红书
**标题：**
氛围感人像构图分享

**正文：**
分享一组自然光影与胶片质感测试。

#视觉创作 #人像摄影

## 五、抖音
**标题：**
夜间直闪胶片质感测试

**正文：**
保留皮肤颗粒和自然阴影。

#视觉创作 #氛围感

## 六、视频号
**短标题：**
夜间胶片人像实拍感

**描述：**
分享一组夜间直闪质感人像动态短片。

#视觉创作 #人像

## 快手
**标题：**
复古胶片感人物短片

**正文：**
光影与神态细节实测。

#视觉创作 #复古风

## 七、YouTube
**标题：**
90s Flash Aesthetic Portrait Short #Shorts

**简介：**
Testing lighting and natural texture consistency in vertical short video.

**标签：**
visual art, digital portrait, shorts

## 八、X
90s CCD flash aesthetic portrait study. Which frame feels most authentic? #VisualArt

## 九、Instagram
**比例：** 4:5
Late-night 90s flash aesthetic visual study.

#visualart #portraitmood #ccdaesthetic

## 十一、Threads
**话题：** VisualArt
Testing 90s CCD direct-flash texture for consistent vertical portraits.

## 十二、TikTok
Late-night 90s flash aesthetic in motion ✨ #visualart #ccdaesthetic
`;

test('chrome-shim buildChromeArgs injects optional --proxy-server without touching default args', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-proxy-'));
  try {
    const cfg = path.join(dir, 'config.json');
    fs.writeFileSync(cfg, JSON.stringify({ chromePort: 9334, chromeProfile: path.join(dir, 'chrome') }));
    process.env.MAITIAN_CONFIG = cfg;
    const { buildChromeArgs } = await import(pathToFileURL(path.join(ROOT, 'src', 'chrome-shim.mjs')).href);
    const base = buildChromeArgs('E:/tmp/p', 9334, '');
    assert.ok(base.includes('--remote-debugging-port=9334'));
    assert.ok(!base.some(a => a.startsWith('--proxy-server=')));
    const withProxy = buildChromeArgs('E:/tmp/p', 9334, 'http://127.0.0.1:7900');
    assert.ok(withProxy.includes('--proxy-server=http://127.0.0.1:7900'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('make-publish + validate: all 10 platforms video bundle passes under isolated profile config', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-10plat-video-'));
  try {
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      plugin: 'local',
      pluginDir: PUB_DIR,
      chromePort: 9334,
      chromeProfile: path.join(dir, 'chrome'),
      rootPath: dir,
    }));
    const projDir = path.join(dir, 'ep_video_10');
    fs.mkdirSync(path.join(projDir, '封面'), { recursive: true });
    fs.writeFileSync(path.join(projDir, '成片.mp4'), makeFaststartMp4());
    for (const c of ['cover-3x4.png', 'cover-4x3.png', 'cover-16x9.jpg', 'cover-ig.jpg']) {
      fs.writeFileSync(path.join(projDir, '封面', c), Buffer.from('fakeimg'));
    }
    const mdPath = path.join(projDir, '发布素材.md');
    fs.writeFileSync(mdPath, ALL_10_MD);

    const env = { ...process.env, MAITIAN_CONFIG: cfgPath, MAITIAN_DB: path.join(dir, 'hub.db'), MAITIAN_DATA_DIR: dir };
    execFileSync(process.execPath, [path.join(ROOT, 'src', 'make-publish.mjs'), mdPath, projDir], { env, encoding: 'utf8' });
    const valOut = execFileSync(process.execPath, [path.join(ROOT, 'src', 'validate.mjs'), projDir], { env, encoding: 'utf8' });
    assert.match(valOut, /校验通过/);

    const pj = JSON.parse(fs.readFileSync(path.join(projDir, 'publish.json'), 'utf8'));
    assert.equal(pj.mediaType, 'video');
    assert.deepEqual(pj.platforms.instagram.covers, ['ig']);
    assert.equal(pj.platforms.instagram.aspect, '4:5');
    assert.equal(pj.platforms.threads.topic, 'VisualArt');
    assert.ok(pj.platforms.tiktok.caption.includes('#visualart'));
    for (const id of ['bilibili', 'xhs', 'douyin', 'channels', 'kuaishou', 'youtube', 'x', 'instagram', 'threads', 'tiktok']) {
      assert.ok(pj.platforms[id], `missing platform ${id}`);
      assert.equal(pj.platforms[id].skip, undefined, `unexpected skip on ${id}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('make-publish + validate: AI photo-carousel bundle auto-skips video-only platforms and passes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-photo-bundle-'));
  try {
    const cfgPath = path.join(dir, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      plugin: 'local',
      pluginDir: PUB_DIR,
      chromePort: 9334,
      chromeProfile: path.join(dir, 'chrome'),
      rootPath: dir,
    }));
    const projDir = path.join(dir, 'ep_photos_01');
    fs.mkdirSync(path.join(projDir, '图集'), { recursive: true });
    for (const name of ['01.jpg', '02.jpg', '03.jpg', '04.jpg']) {
      fs.writeFileSync(path.join(projDir, '图集', name), Buffer.from('fakejpg'));
    }
    const mdPath = path.join(projDir, '发布素材.md');
    fs.writeFileSync(mdPath, ALL_10_MD);

    const env = { ...process.env, MAITIAN_CONFIG: cfgPath, MAITIAN_DB: path.join(dir, 'hub.db'), MAITIAN_DATA_DIR: dir };
    execFileSync(process.execPath, [path.join(ROOT, 'src', 'make-publish.mjs'), mdPath, projDir], { env, encoding: 'utf8' });
    const valOut = execFileSync(process.execPath, [path.join(ROOT, 'src', 'validate.mjs'), projDir], { env, encoding: 'utf8' });
    assert.match(valOut, /校验通过/);
    assert.match(valOut, /图文（4 张）/);

    const pj = JSON.parse(fs.readFileSync(path.join(projDir, 'publish.json'), 'utf8'));
    assert.equal(pj.mediaType, 'images');
    assert.equal(pj.video, null);
    assert.deepEqual(pj.images, ['图集/01.jpg', '图集/02.jpg', '图集/03.jpg', '图集/04.jpg']);
    for (const imgPlat of ['instagram', 'threads', 'x', 'xhs', 'douyin']) {
      assert.equal(pj.platforms[imgPlat].skip, undefined, `${imgPlat} should stay active for photo carousel`);
    }
    for (const vidPlat of ['bilibili', 'youtube', 'channels', 'kuaishou', 'tiktok']) {
      assert.match(pj.platforms[vidPlat].skip || '', /纯图文工程/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mdldm-maitian-publisher exports all 10 platform adapters cleanly', async () => {
  globalThis.chrome = { debugger: { onDetach: { addListener() {} } }, runtime: { id: 'test' } };
  const pub = await import(pathToFileURL(path.join(PUB_DIR, 'lib', 'publish.js')).href);
  const expected = ['bilibili', 'xhs', 'douyin', 'channels', 'kuaishou', 'youtube', 'x', 'instagram', 'threads', 'tiktok'];
  for (const id of expected) {
    assert.ok(pub.ADAPTERS[id], `missing adapter ${id}`);
    assert.equal(typeof pub.ADAPTERS[id].fill, 'function', `adapter ${id} missing fill()`);
    assert.ok(pub.ORDER.includes(id), `ORDER missing ${id}`);
  }
  assert.match(pub.ADAPTERS.xhs.imageUrl, /target=image/);
  assert.match(pub.ADAPTERS.douyin.imageUrl, /default-tab=3/);
});
