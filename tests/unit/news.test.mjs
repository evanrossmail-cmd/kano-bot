import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const home=fs.mkdtempSync(path.join(os.tmpdir(),'kano-news-'));process.env.KANO_HOME=home;process.env.KANO_TEST_MODE='1';
const news=await import('../../server/src/news.ts');const {db}=await import('../../server/src/db.ts');
after(()=>{db.close();fs.rmSync(home,{recursive:true,force:true});});
const source=news.NEWS_SOURCES[1];
const rss=(title,url='https://www.bbc.com/news/test?utm_source=feed')=>`<rss><channel><item><title>${title}</title><link>${url.replaceAll('&','&amp;')}</link><description><![CDATA[<p>A short &amp; useful summary.</p>]]></description><pubDate>Tue, 17 Nov 2026 10:00:00 GMT</pubDate><content:encoded>Full article must never be ingested</content:encoded></item></channel></rss>`;
test('RSS stores attributed excerpts, normalises tracking URLs and rejects active links / entities',()=>{
 const a=news.parseNews(rss('New solar telescope records detailed magnetic fields'),source)[0];assert.equal(a.publisher,'BBC News');assert.equal(a.url,'https://www.bbc.com/news/test');assert.equal(a.excerpt,'A short & useful summary.');assert.ok(a.publishedAt);assert.ok(!JSON.stringify(a).includes('Full article'));
 assert.equal(news.parseNews(rss('Unsafe','javascript:alert(1)'),source).length,0);assert.throws(()=>news.parseNews('<!DOCTYPE rss><rss/>',source));
});
test('duplicate refresh preserves saved/read/followed preference and does not create repeats',()=>{
 assert.equal(news.ingestNews(rss('New solar telescope records detailed magnetic fields'),source),1);let a=news.personalisedNews()[0];news.updateNews(a.id,{saved:true,read:true,followed:true});assert.equal(news.ingestNews(rss('New solar telescope records detailed magnetic fields'),source),0);a=news.getNews(a.id);assert.ok(a.saved&&a.read&&a.followed);
});
test('coverage groups similar headlines but separates different events and distant dates',()=>{
 const a={title:'Solar telescope records detailed magnetic fields near sun',publishedAt:1000000000};assert.ok(news.sameCoverage(a,{...a,title:'New solar telescope records detailed magnetic fields'}));assert.ok(!news.sameCoverage(a,{...a,title:'Solar energy shares fall as markets close'}));assert.ok(!news.sameCoverage(a,{...a,publishedAt:a.publishedAt+5*86400000}));
});
test('personalisation is persisted and source/topic exclusions survive ranking',()=>{
 const p=news.newsPreferences();p.interests=[{name:'solar',kind:'topic'}];news.saveNewsPreferences(p);assert.deepEqual(news.newsPreferences().interests,p.interests);assert.match(news.personalisedNews()[0].reason,/Following solar/);
 news.saveNewsPreferences({...p,hiddenSources:['BBC News']});assert.equal(news.personalisedNews().length,0);news.saveNewsPreferences({...p,mutedTopics:['Technology']});assert.equal(news.personalisedNews().length,0);
});
