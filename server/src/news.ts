import { XMLParser } from 'fast-xml-parser';
import { db, getSetting, setSetting, now } from './db.js';
import { sha256 } from './lib/ids.js';
import { hub } from './lib/hub.js';
import { listTopics } from './feed.js';
import { listGoals } from './tasks.js';
import { listProjects } from './links.js';
import type { NewsArticle, NewsPreferences, NewsSource } from './types.js';

// Deliberately fixed HTTPS feed endpoints. No arbitrary URLs, redirects, page
// scraping, credentials or publisher HTML are fetched. Personal RSS reader.
export const NEWS_SOURCES: NewsSource[] = [
  { id: 'bbc-world', name: 'BBC News', topic: 'World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { id: 'bbc-tech', name: 'BBC News', topic: 'Technology', url: 'https://feeds.bbci.co.uk/news/technology/rss.xml' },
  { id: 'bbc-business', name: 'BBC News', topic: 'Business', url: 'https://feeds.bbci.co.uk/news/business/rss.xml' },
  { id: 'guardian-world', name: 'The Guardian', topic: 'World', url: 'https://www.theguardian.com/world/rss' },
  { id: 'guardian-science', name: 'The Guardian', topic: 'Science', url: 'https://www.theguardian.com/science/rss' },
  { id: 'guardian-environment', name: 'The Guardian', topic: 'Environment', url: 'https://www.theguardian.com/environment/rss' },
];
db.exec(`CREATE TABLE IF NOT EXISTS news_articles (
 id TEXT PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL, excerpt TEXT NOT NULL,
 publisher TEXT NOT NULL, source_id TEXT NOT NULL, topic TEXT NOT NULL, published_at INTEGER,
 fetched_at INTEGER NOT NULL, saved INTEGER NOT NULL DEFAULT 0, read INTEGER NOT NULL DEFAULT 0,
 followed INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, vote INTEGER NOT NULL DEFAULT 0
);`);
const changed = () => hub.emit({ type: 'changed', what: 'feed' });
export const newsPreferences = (): NewsPreferences => getSetting('feed.news.preferences', { interests: [], hiddenSources: [], mutedTopics: [], sourceIds: NEWS_SOURCES.map(s => s.id) });
export function saveNewsPreferences(p: NewsPreferences) { setSetting('feed.news.preferences', p); changed(); return p; }
const plain = (s: unknown) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
export function canonicalUrl(value: string): string | null {
  try { const u = new URL(value); if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = ''; for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|CMP|at_)/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch { return null; }
}
export function parseNews(xml: string, source: NewsSource) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Unsupported feed declarations.');
  const parsed = new XMLParser({ ignoreAttributes: true, processEntities: true, trimValues: true }).parse(xml);
  if (!parsed.rss?.channel) throw new Error('This source did not return an RSS feed.');
  const entries = parsed.rss.channel.item ?? [];
  return (Array.isArray(entries) ? entries : [entries]).slice(0, 60).flatMap((x: any) => {
    const url = canonicalUrl(String(x.link ?? '')); const title = plain(x.title).slice(0, 250);
    if (!url || !title) return [];
    // Only the syndication description; never content:encoded/full article.
    const description = plain(x.description).split(/Continue reading/i)[0].trim();
    const excerpt = description.length > 420 ? `${description.slice(0, 417)}…` : description;
    const date = Date.parse(x.pubDate);
    return [{ id: `news_${sha256(url).slice(0, 24)}`, url, title, excerpt, publisher: source.name, sourceId: source.id, topic: source.topic, publishedAt: Number.isFinite(date) ? date : null }];
  });
}
export function ingestNews(xml: string, source: NewsSource) {
  const articles = parseNews(xml, source); let added = 0;
  db.transaction(() => { for (const a of articles) {
    const r = db.prepare(`INSERT INTO news_articles(id,url,title,excerpt,publisher,source_id,topic,published_at,fetched_at) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(url) DO NOTHING`).run(a.id,a.url,a.title,a.excerpt,a.publisher,a.sourceId,a.topic,a.publishedAt,now()); added += r.changes;
    if(!r.changes) db.prepare('UPDATE news_articles SET title=?,excerpt=?,published_at=?,fetched_at=? WHERE url=?').run(a.title,a.excerpt,a.publishedAt,now(),a.url);
  } })(); return added;
}
const toArticle = (r: any): NewsArticle => ({ id:r.id,url:r.url,title:r.title,excerpt:r.excerpt,publisher:r.publisher,sourceId:r.source_id,topic:r.topic,publishedAt:r.published_at,fetchedAt:r.fetched_at,saved:!!r.saved,read:!!r.read,followed:!!r.followed,hidden:!!r.hidden,vote:r.vote,reason:'',related:[] });
export function getNews(id: string) { const r = db.prepare('SELECT * FROM news_articles WHERE id=?').get(id); return r ? toArticle(r) : null; }
export function updateNews(id: string, p: { saved?: boolean; read?: boolean; followed?: boolean; hidden?: boolean; vote?: number }) {
  for (const key of ['saved','read','followed','hidden','vote'] as const) if (p[key] !== undefined) db.prepare(`UPDATE news_articles SET ${key}=? WHERE id=?`).run(key === 'vote' ? p[key] : p[key] ? 1 : 0,id);
  changed(); return getNews(id);
}
const STOP = new Set('this that with from have been will after before into about over under their there says said more first new news live latest updates world technology business science environment'.split(' '));
export const newsWords = (s:string) => [...new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter(w=>w.length>2&&!STOP.has(w));
export function sameCoverage(a: Pick<NewsArticle,'title'|'publishedAt'>, b: Pick<NewsArticle,'title'|'publishedAt'>) {
  if (a.publishedAt && b.publishedAt && Math.abs(a.publishedAt-b.publishedAt)>3*86400000) return false;
  const x=newsWords(a.title), y=newsWords(b.title), common=x.filter(w=>y.includes(w)).length;
  return x.length>=4 && y.length>=4 && common>=4 && common/Math.max(x.length,y.length)>=0.65;
}
export function personalisedNews(): NewsArticle[] {
  const p=newsPreferences();
  const all=(db.prepare('SELECT * FROM news_articles ORDER BY COALESCE(published_at,fetched_at) DESC LIMIT 1200').all() as any[]).map(toArticle);
  const topics=listTopics();
  const interests=[...p.interests.map(i=>i.name),...topics.filter(t=>!t.muted).map(t=>t.topic)];
  const muted=[...p.mutedTopics,...topics.filter(t=>t.muted).map(t=>t.topic)].map(t=>t.toLowerCase());
  const work=[...listGoals().filter(g=>g.status==='active').map(g=>({kind:'goals' as const,id:g.id,title:g.title})),...listProjects().map(p=>({kind:'project' as const,id:p.id,title:p.name}))];
  const signals=all.filter(a=>a.vote!==0);
  const follows=all.filter(a=>a.followed);
  const candidates=all.filter(a=>!a.hidden&&!p.hiddenSources.includes(a.publisher)&&p.sourceIds.includes(a.sourceId)&&!muted.some(m=>`${a.title} ${a.topic}`.toLowerCase().includes(m)));
  const score=(a:NewsArticle)=>{
    const hay=`${a.title} ${a.excerpt} ${a.topic}`.toLowerCase();
    const matches=interests.filter(i=>hay.includes(i.toLowerCase()));
    const related=follows.find(f=>sameCoverage(a,f));
    a.reason=matches.length?`Following ${matches.slice(0,2).join(' and ')}`:related?'An update to a story you follow':interests.length?'Discovery beyond your followed interests':`${a.topic} from your selected sources`;
    a.connections=work.flatMap(w=>{const matches=newsWords(w.title).filter(t=>hay.includes(t));return matches.length>=2?[{...w,reason:`Shares ${matches.slice(0,3).join(', ')} with this ${w.kind==='goals'?'goal':'project'}; relevance is a keyword suggestion.`}]:[];});
    const affinity=signals.reduce((n,s)=>n+(s.topic===a.topic?s.vote:0),0);
    return (matches.length?12:0)+(related?10:0)+Math.max(-8,Math.min(8,affinity))+(a.read?-20:0)+(a.vote<0?-30:0);
  };
  const scores=new Map(candidates.map(a=>[a.id,score(a)]));
  candidates.sort((a,b)=>scores.get(b.id)!-scores.get(a.id)! || (b.publishedAt??b.fetchedAt)-(a.publishedAt??a.fetchedAt));
  const grouped:NewsArticle[]=[];
  for(const a of candidates){ const group=grouped.find(g=>sameCoverage(g,a)); if(group){group.related.push(a);group.saved ||= a.saved; group.followed ||= a.followed;}else grouped.push(a); }
  // One discovery in a finite briefing, without displacing all followed interests.
  const discovery=grouped.findIndex((a,i)=>i>=7&&a.reason.startsWith('Discovery'));
  if(discovery>=0) grouped.splice(7,0,...grouped.splice(discovery,1));
  return grouped;
}
export function newsState() {
  const goals=listGoals().filter(g=>g.status==='active'); const projects=listProjects();
  return { preferences:newsPreferences(), sources:NEWS_SOURCES, articles:personalisedNews(), refresh:getSetting('feed.news.refresh',null),
    suggestions:[...goals.map(g=>({name:g.title,why:`Your goal: ${g.title}`})),...projects.map(p=>({name:p.name,why:`Your project: ${p.name}`}))].slice(0,6) };
}
let inFlight:Promise<unknown>|null=null;
export function refreshNews() {
  if(inFlight) return inFlight;
  inFlight=(async()=>{
    const last=getSetting<{at:number}|null>('feed.news.refresh',null);
    if(last&&now()-last.at<30_000) return newsState();
    let added=0;const errors:{source:string;message:string}[]=[];
    const chosen=NEWS_SOURCES.filter(s=>newsPreferences().sourceIds.includes(s.id)&&!newsPreferences().hiddenSources.includes(s.name));
    await Promise.all(chosen.map(async s=>{try{
      const r=await fetch(s.url,{signal:AbortSignal.timeout(12000),redirect:'error',headers:{Accept:'application/rss+xml, application/xml, text/xml','User-Agent':'KanoBot/0.1 personal RSS reader'}});
      if(!r.ok) throw new Error(`Source returned HTTP ${r.status}.`);
      if(!r.body) throw new Error('Source returned no feed.');
      const reader=r.body.getReader();let size=0;const chunks:Uint8Array[]=[];
      for(;;){const x=await reader.read();if(x.done)break;size+=x.value.length;if(size>2_000_000){await reader.cancel();throw new Error('Feed exceeds the size limit.');}chunks.push(x.value);}
      added+=ingestNews(Buffer.concat(chunks).toString('utf8'),s);
    }catch(e){errors.push({source:s.name+' · '+s.topic,message:e instanceof Error?e.message:'Could not reach this source.'});}}));
    setSetting('feed.news.refresh',{at:now(),added,errors,sourceCount:chosen.length});changed();return newsState();
  })().finally(()=>{inFlight=null;});return inFlight;
}
