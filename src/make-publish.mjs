// 从发布素材 md 生成 publish.json，写进 NAS 工程目录，并校验。
// 用法：node src/make-publish.mjs <发布素材.md> <工程目录> [--require 账号名标签] [--schedule "2026-11-05 18:00"]
//
// md 约定（发布 skill 的模板，见麦田仓库 skills/maitian-publish）：
//   头部：「> 序号：31」「> 定时发布：2026-11-05 18:00」
//   ## 三、B站       **标题：** / **简介：** / **标签：**（#标签 空格分隔）
//   ## 四、小红书     **标题：** / **正文：**（正文最后一行是 #话题）
//   ## 五、抖音       **标题：** / **正文：**
//   ## 六、视频号     **短标题：** / **描述：**
//   ## 七、YouTube   **标题：** / **简介：** / **标签：**（逗号分隔）
//   ## 八、X         整节就是推文
//   ## 九、Instagram 整节就是配文（链接点不了，话题标签写在末尾）
//   ## 十一、Threads  整节就是帖子（≤500 字；「> 」开头的说明行会去掉；可选一行「**话题：** xxx」，只能 1 个）
// 工程目录里：成片.mp4、封面/cover-3x4.png、cover-4x3.png、cover-16x9.jpg（有哪个用哪个）
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, basename, dirname, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { pluginDir } from './plugin.mjs';
// 字段规则来自麦田发布助手（默认是商店版，跟着插件自动更新）
const { validate } = await import(pathToFileURL(join(pluginDir(), 'lib', 'bundle.js')).href);

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : null; };
const flag = (k) => { const i = args.indexOf(k); if (i < 0) return false; args.splice(i, 1); return true; };
const require_ = opt('--require') || process.env.PUBLISH_REQUIRE_TAG || '';   // 每个平台必带的标签（比如账号名），可不填
const scheduleArg = opt('--schedule');
const aiDisclosureArg = flag('--ai-disclosure') ? true : (flag('--no-ai-disclosure') ? false : null);
const [mdPath, dir] = args;
if (!mdPath || !dir) { console.error('用法：node tools/make-publish.mjs <发布素材.md> <工程目录> [--require 标签] [--schedule "YYYY-MM-DD HH:mm"]'); process.exit(2); }

const md = readFileSync(mdPath, 'utf8').replace(/\r\n/g, '\n');
const clean = (s) => s.split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim();

// 按「## 一、xxx」切节，节名去掉序号
const sections = {};
md.split(/\n(?=## )/).forEach(chunk => {
  const m = chunk.match(/^## (?:[一二三四五六七八九十〇]+、)?(.+)\n/);
  if (m) sections[m[1].trim()] = chunk.slice(m[0].length).replace(/\n---\s*$/, '').trim();
});
const sec = (name) => {
  const k = Object.keys(sections).find(x => x.startsWith(name));
  return k ? sections[k] : null;
};
// 取 **标签：** 后到下一个 **xx：** 之前的内容
function field(text, label) {
  const re = new RegExp(`\\*\\*${label}：\\*\\*[^\\n]*\\n([\\s\\S]*?)(?=\\n\\*\\*[^*\\n]+：\\*\\*|$)`);
  const m = text.match(re);
  return m ? clean(m[1]) : null;
}
const hashTags = (line) => (line.match(/#[^\s#]+/g) || []).map(t => t.slice(1));
// 正文最后一行如果全是 #话题，拆出来
function splitTopics(body) {
  const lines = body.split('\n');
  const last = lines[lines.length - 1].trim();
  if (last && last.split(/\s+/).every(w => w.startsWith('#'))) return { body: clean(lines.slice(0, -1).join('\n')), topics: hashTags(last) };
  return { body, topics: [] };
}

const header = (k) => { const m = md.match(new RegExp(`^> ${k}：\\s*(.+?)\\s*$`, 'm')); return m ? m[1] : null; };
const title = (md.match(/^# (.+)$/m) || [])[1] || basename(dir);
const episode = +(header('序号') || 0) || undefined;

let schedule = scheduleArg || header('定时发布');
if (schedule && !/T/.test(schedule)) schedule = schedule.trim().replace(' ', 'T') + ':00+08:00';
const aiHeader = (header('AI声明') || '').trim().toLowerCase();
const aiDisclosure = aiDisclosureArg !== null ? aiDisclosureArg : /^(是|true|yes|1|on|开启)$/.test(aiHeader);

// 工程目录里的文件
const files = [];
const walk = (d) => readdirSync(d).forEach(n => { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(relative(dir, p).split(sep).join('/')); });
walk(dir);
const video = files.includes('成片.mp4') ? '成片.mp4' : null;
const IMG_EXT = /\.(jpe?g|png|webp)$/i;
const images = files
  .filter(f => /^(?:图集|images)\/[^/]+$/i.test(f) && IMG_EXT.test(f))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
const declaredMedia = (header('媒体类型') || '').trim().toLowerCase();
const mediaType = (declaredMedia === '图文' || declaredMedia === 'images' || (!video && images.length > 0)) ? 'images' : 'video';
const covers = {};
for (const [k, candidates] of [
  ['3x4', ['cover-3x4.png', 'cover-3x4.jpg']],
  ['4x3', ['cover-4x3.png', 'cover-4x3.jpg']],
  ['16x9', ['cover-16x9.jpg', 'cover-16x9.png']],
  ['ig', ['cover-ig.jpg', 'cover-ig.png']],
]) {
  const hit = candidates.find(n => files.includes(`封面/${n}`));
  if (hit) covers[k] = `封面/${hit}`;
}
const has = (k) => !!covers[k];
const pick = (...ks) => ks.filter(has);

const platforms = {};
let s;
if ((s = sec('B站'))) platforms.bilibili = { covers: pick('4x3'), title: field(s, '标题'), desc: field(s, '简介'), tags: hashTags(field(s, '标签') || '') };
if ((s = sec('小红书'))) { const b = splitTopics(field(s, '正文') || ''); platforms.xhs = { covers: mediaType === 'images' ? [] : pick('3x4'), title: field(s, '标题'), body: b.body, topics: b.topics }; }
if ((s = sec('抖音'))) { const b = splitTopics(field(s, '正文') || ''); platforms.douyin = { covers: mediaType === 'images' ? [] : pick('4x3', '3x4'), title: field(s, '标题'), body: b.body, topics: b.topics }; }
if ((s = sec('视频号'))) { const b = splitTopics(field(s, '描述') || ''); platforms.channels = { covers: pick('4x3', '3x4'), shortTitle: field(s, '短标题'), body: b.body, topics: b.topics }; }
if ((s = sec('快手'))) { const b = splitTopics(field(s, '正文') || ''); platforms.kuaishou = { covers: pick('4x3', '3x4'), title: field(s, '标题'), body: b.body, topics: b.topics }; }
if ((s = sec('YouTube'))) platforms.youtube = { covers: pick('16x9'), title: field(s, '标题'), desc: field(s, '简介'), tags: (field(s, '标签') || '').split(/[,，]/).map(x => x.trim()).filter(Boolean) };
if ((s = sec('X'))) {
  platforms.x = { covers: [], text: clean(s.split('\n').filter(l => !/^>/.test(l)).join('\n')) };
}

if ((s = sec('Instagram'))) {
  const aspectLine = s.match(/^\*\*比例：\*\*[ \t]*(.+)$/m);
  const bodyLines = s.replace(aspectLine ? aspectLine[0] : '', '').split('\n').filter(l => !/^>/.test(l)).join('\n');
  platforms.instagram = {
    covers: mediaType === 'images' ? [] : pick('ig', '3x4', '16x9', '4x3').slice(0, 1),
    ...(files.includes('成片-ig.mp4') ? { video: '成片-ig.mp4' } : {}),
    ...(aspectLine ? { aspect: aspectLine[1].trim() } : {}),
    caption: clean(bodyLines),
  };
}
if ((s = sec('Threads'))) {
  const t = s.match(/^\*\*话题：\*\*[ \t]*(.+)$/m);
  platforms.threads = { covers: [], text: clean(s.replace(t ? t[0] : '', '').split('\n').filter(l => !/^>/.test(l)).join('\n')), ...(t ? { topic: t[1].trim().replace(/^#/, '') } : {}) };
}
if ((s = sec('TikTok'))) {
  const captionRaw = field(s, '配文') || field(s, '文案') || field(s, '正文') || clean(s.split('\n').filter(l => !/^>/.test(l)).join('\n'));
  platforms.tiktok = {
    covers: mediaType === 'images' ? [] : pick('3x4', 'ig', '16x9').slice(0, 1),
    caption: clean(captionRaw || ''),
  };
}

// 纯图文工程：自动跳过仅支持视频的平台（除非单独指定了该平台的视频）
if (mediaType === 'images') {
  for (const vidOnly of ['bilibili', 'youtube', 'channels', 'kuaishou', 'tiktok']) {
    if (platforms[vidOnly] && !platforms[vidOnly].video && !platforms[vidOnly].skip) {
      platforms[vidOnly].skip = '纯图文工程，自动跳过纯视频平台';
    }
  }
}

// 成片时长（秒）：有 ffprobe 就读出来，给需要时长的平台用
let durationSec;
if (video) {
  try { durationSec = Math.round(+execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(dir, video)]).toString().trim()); } catch { /* 没装 ffprobe */ }
}

const out = {
  version: 1,
  id: basename(dir),
  ...(episode ? { episode } : {}),
  name: title,
  source: mdPath.replace(/^.*?\/doc\//, ''),
  ...(files.includes('发布素材.md') ? { source_backup: '发布素材.md' } : {}),
  mediaType,
  video,
  ...(images.length ? { images } : {}),
  ...(durationSec ? { durationSec } : {}),
  ...(files.includes('字幕.srt') ? { subtitle: '字幕.srt' } : {}),
  requiredTags: require_ ? [require_] : [],
  ...(schedule ? { schedule } : {}),
  ...(aiDisclosure ? { aiDisclosure: true } : {}),
  covers,
  platforms,
};
// 本机私有扩展（不提交）：可以往 out.platforms 里加自己的平台
const localExt = join(dirname(fileURLToPath(import.meta.url)), 'make-publish.local.mjs');
if (existsSync(localExt)) {
  const m = await import(pathToFileURL(localExt).href);
  if (m.extend) m.extend({ out, sec, field, header, md, covers, pick });
}

// 重新生成时保留手动加的 skip（比如某平台已经发过）
const target = join(dir, 'publish.json');
if (existsSync(target)) {
  const old = JSON.parse(readFileSync(target, 'utf8'));
  for (const [k, p] of Object.entries(old.platforms || {})) if (p.skip && out.platforms[k]) out.platforms[k].skip = p.skip;
}
writeFileSync(target, JSON.stringify(out, null, 2) + '\n');

const { errors, warnings } = validate(out, new Set(files));
// Instagram 网页上传单个文件最大 1GB（PolarisCreationConstants.MAX_FILE_SIZE）：成片太大要先转一版
if (out.platforms.instagram && !out.platforms.instagram.video && video && statSync(join(dir, video)).size > 1e9) {
  warnings.push(`Instagram：成片 ${(statSync(join(dir, video)).size / 1e9).toFixed(2)}GB，超过网页上传 1GB 上限，先转一版放进工程目录（ffmpeg -i 成片.mp4 -r 30 -c:v h264_videotoolbox -b:v 5000k -c:a aac -b:a 128k -movflags +faststart 成片-ig.mp4），重新生成时会自动给 Instagram 用`);
}
console.log(`已写入 ${target}`);
console.log(`平台：${Object.keys(platforms).join('、')}；类型：${mediaType}${images.length ? `（图集 ${images.length} 张）` : ''}；封面：${Object.keys(covers).join(' / ') || '无'}；定时：${schedule || '无'}`);
warnings.forEach(w => console.log(`⚠️  ${w}`));
errors.forEach(e => console.log(`❌ ${e}`));
console.log(errors.length ? `校验未通过：${errors.length} 个问题` : '✅ 校验通过');
process.exit(errors.length ? 1 : 0);
