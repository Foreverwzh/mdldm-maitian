import { withTab, evaluate, click, sleep } from './driver.mjs';

const NEXT = '[aria-label="下一页"],[title="下一页"],[aria-label="Next Page"],[title="Next Page"],[class*="page-next"]';
const LIST_SCROLL = 'div[class*="list-scroll"]';
const TOTAL_ROOT = '[class*="pagination"],[class*="page-item"],[class*="list-header"]';
const SCROLL_STALLS = 3;
// 作品管理页改版后没有「下一页」，列表在 list-scroll 里往下加载。找不到该容器才滚 window。
// 不用第一个超高元素：页面上别的区域也会滚动。总数只读分页/统计容器，简介里的「共 N 条」不算。
const SCROLL = `(() => {
  const box = document.querySelector(${JSON.stringify(LIST_SCROLL)});
  if (box) { box.scrollTop = box.scrollHeight; return String(box.className).slice(0, 60); }
  window.scrollTo(0, document.body.scrollHeight); return 'window';
})()`;
const CARD = '[class*=video-card-info],[class*=video-card-v2],[class*=creator-work-card-]';
const readPage = `(() => {
  const cards = [...document.querySelectorAll(${JSON.stringify(CARD)})], text = document.body.innerText || '';
  if (!cards.length) {
    if (/扫码登录|登录后查看|请先登录/.test(text)) return {error:'请先登录抖音'};
    if (/暂无作品|暂无视频|还没有作品/.test(text)) return {videos:[], signature:'empty', finished:true};
    return null;
  }
  const videos = [], ids = [];
  for (const card of cards) {
    const key = Object.keys(card).find(k => k.startsWith('__reactFiber'));
    let fiber = card[key], video;
    for (let i=0; i<25 && fiber; i++, fiber=fiber.return) {
      if (!fiber.memoizedProps) continue;
      video = Object.values(fiber.memoizedProps).find(v => v && typeof v==='object' && v.aweme_id && v.desc!==undefined);
      if (video) break;
    }
    if (!video || !/^\\d+$/.test(String(video.aweme_id))) return {error:'抖音作品数据格式已变化'};
    const id = String(video.aweme_id), published = Number(video.publish_time || video.create_time);
    ids.push(id);
    if (video.status?.in_reviewing || published * 1000 > Date.now()) continue;
    const stat = video.statistics;
    if (!stat || typeof stat!=='object') return {error:'抖音作品统计数据未读到'};
    const metric = key => stat[key] == null ? null : typeof stat[key]==='number' || typeof stat[key]==='string' && /^\\d+$/.test(stat[key]) ? Number(stat[key]) : NaN;
    const m = {views:metric('play_count'),likes:metric('digg_count'),comments:metric('comment_count'),favorites:metric('collect_count'),shares:metric('share_count')};
    if (Object.values(m).every(v => v==null) || Object.values(m).some(v => v!=null && (!Number.isSafeInteger(v) || v<0))) return {error:'抖音作品统计数据格式已变化'};
    videos.push({id,title:String(video.item_title || video.desc || id),url:'https://www.douyin.com/video/'+id,publishedAt:Number.isFinite(published)&&published>0?new Date(published*1000).toISOString():null,...m,extra:{}});
  }
  const next = document.querySelector(${JSON.stringify(NEXT)});
  const disabled = !!next && (next.disabled || next.getAttribute('aria-disabled')==='true' || /disabled/.test(String(next.className)+' '+String(next.parentElement?.className || '')));
  const countRoot = document.querySelector(${JSON.stringify(TOTAL_ROOT)});
  const countText = countRoot ? String(countRoot.innerText || '') : '';
  const total = (countText.match(/共\\s*(\\d+)\\s*(?:条|个)/) || [])[1];
  const endHint = /没有更多|全部加载完成|到底了/.test(text);
  const uniqueIds = [...new Set(ids)];
  if (!next) {
    const reachedTotal = total!=null && Number(total)<=uniqueIds.length;
    return {videos,signature:uniqueIds.join(','),scroll:true,finished:endHint || reachedTotal};
  }
  return {videos,signature:uniqueIds.join(','),finished:disabled};
})()`;

export async function collectDouyinVideos() {
  return withTab('https://creator.douyin.com/creator-micro/content/manage', async tab => {
    const videos = new Map(), seen = new Set();
    let previous = '', stalled = 0;
    // shortcut: cap at 500 pages, raise this only when a verified account needs more.
    for (let page = 0; page < 500; page++) {
      let data;
      for (let attempt = 0; attempt < 30; attempt++) {
        data = await evaluate(tab, readPage);
        if (data?.error) throw new Error(data.error);
        if (data && data.signature !== previous) break;
        await sleep(1000);
      }
      if (!data || data.signature === previous) {
        if (!data?.scroll) throw new Error(previous ? '抖音翻页后作品列表未变化' : '抖音作品列表未就绪');
        if (data.finished || ++stalled >= SCROLL_STALLS) return [...videos.values()];
        await evaluate(tab, SCROLL);
        await sleep(1000);
        continue;
      }
      stalled = 0;
      if (seen.has(data.signature)) throw new Error('抖音分页重复，未保存不完整采集');
      seen.add(data.signature);
      for (const video of data.videos) videos.set(video.id, video);
      if (data.finished) return [...videos.values()];
      previous = data.signature;
      if (data.scroll) await evaluate(tab, SCROLL);
      else await click(tab, `document.querySelector(${JSON.stringify(NEXT)})`);
      await sleep(1000);
    }
    throw new Error('抖音作品超过 500 页，未保存不完整采集');
  }, { wait: 6000 });
}
