import { Choices } from '../components/Choices';
import { useEffect, useState, type FormEvent } from 'react';
import { Bookmark, ExternalLink, MessageSquareText, Newspaper, RefreshCw, SlidersHorizontal, Sparkles, Star, Check } from 'lucide-react';
import type { FeedItem, FeedTopic, NewsArticle, NewsState, NewsPreferences, Task } from '@shared/types';
import { api } from '../lib/api';
import { ago, dateTime } from '../lib/format';
import { useAction, useLoad } from '../lib/hooks';
import { useStore } from '../store';
import { Async, Badge, Button, ConfirmButton, Empty, Field, Notice, Page, Section, Segmented } from '../components/ui';
import { AgentGuide, Discuss, RoomIntro } from '../components/Rooms';

type Filter='for-you'|'news'|'updates'|'following';
const feedDateFmt = new Map<string, Intl.DateTimeFormat>();
const formatFeedDate = (tz: string) => {
  let f = feedDateFmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz });
    feedDateFmt.set(tz, f);
  }
  return f.format(new Date());
};
export function Feed({onBack}:{onBack?:()=>void}) {
 const agents=useStore(s=>s.agents), main=agents.find(a=>a.isMain)??agents[0], tz=useStore(s=>s.config?.timezone??'Europe/London');
 const news=useLoad(()=>api.get<NewsState>('/news'),[],['feed']);
 const feed=useLoad(()=>api.get<{topics:FeedTopic[];items:FeedItem[]}>('/feed'),[],['feed']);
 const tasks=useLoad(()=>api.get<Task[]>('/tasks'),[],['tasks']);
 const focus=useStore(s=>s.roomFocus);
 const [reading,setReading]=useState<string|null>(focus?.section==='feed'?focus.id:null);
 const [filter,setFilter]=useState<Filter>('for-you');const [settings,setSettings]=useState(false);const [saved,setSaved]=useState(false);const [limit,setLimit]=useState(12);
 const act=useAction();
 useEffect(()=>{if(focus?.section==='feed'){setReading(focus.id);useStore.setState({roomFocus:undefined});}},[focus]);
 const patch=(id:string,p:Partial<NewsArticle>)=>act.run(async()=>{await api.patch(`/news/${id}`,p);news.reload();});
 const patchMany=(ids:string[],p:Partial<NewsArticle>)=>act.run(async()=>{if(!ids.length)return;await Promise.all(ids.map(id=>api.patch(`/news/${id}`,p)));news.reload();});
 const prefs=(p:Partial<NewsPreferences>)=>act.run(async()=>{await api.patch('/news/preferences',p);news.reload();});
 const chosen=news.data?.articles.flatMap(a=>[a,...a.related]).find(a=>a.id===reading);
 const update=feed.data?.items.find(a=>a.id===reading);
 const open=(a:NewsArticle)=>{setReading(a.id);void patch(a.id,{read:true});};
 const back=()=>{setReading(null);useStore.setState({roomFocus:undefined});};
 if(chosen||update)return <Page title="Reading room" subtitle="Feed / Your briefing" onBack={back} actions={<Button onClick={back}>Back to briefing</Button>}><article className="room-reading">
  <span className="room-kicker">{chosen?`${chosen.topic} · Published reporting`:'Agent interpretation'}</span><h2>{(chosen??update)!.title}</h2>
  <div className="room-meta">{chosen?`${chosen.publisher} · ${chosen.publishedAt?dateTime(chosen.publishedAt):'Publication time unavailable'}`:`${agents.find(a=>a.id===update?.agentId)?.name??'Agent'} · ${dateTime(update!.fetchedAt)}`}</div>
  <p className="room-reading__summary">{chosen?.excerpt??update?.summary}</p>
  {chosen&&<><p className="room-relevance">{chosen.reason}</p><p className="room-fine">Publisher-provided excerpt. Event time is not supplied by this feed; the date above is the publication time. {chosen.publishedAt&&Date.now()-chosen.publishedAt>7*86400000?'Older background coverage.':''} {/\blive\b|developing/i.test(chosen.title)?'Developing coverage; details may change.':''} {/\bopinion\b|commentisfree/.test(chosen.url)?'Opinion / commentary.':''}</p><>{chosen.connections?.map(c=><div className="room-suggestion" key={c.id}><div><b>{c.title}</b><p className="room-fine">{c.reason}</p></div><Button onClick={()=>{if(c.kind==='goals'){useStore.setState({roomFocus:{section:'goals',id:c.id}});useStore.getState().setView('goals');}else useStore.getState().setView('settings','related');}}>Open {c.kind==='goals'?'goal':'project'}</Button></div>)}</><NewsActions a={chosen} patch={patch} patchMany={patchMany} prefs={prefs} preferences={news.data!.preferences}/>
  <Section title="Sources & related coverage" hint="Possible coverage of the same event, grouped by headline similarity. Each source remains independent."><ul className="room-sources">{[chosen,...chosen.related].map(a=><li key={a.id}><a href={a.url} target="_blank" rel="noreferrer">{a.title} <ExternalLink size={13}/></a><span>{a.publisher} · {a.publishedAt?dateTime(a.publishedAt):'Time unavailable'}</span></li>)}</ul></Section></>}
  {update?.url&&/^https?:\/\//i.test(update.url)&&<a href={update.url} target="_blank" rel="noreferrer">Original source · {update.source}</a>}
  {update&&<div className="room-toolbar"><Button size="sm" onClick={()=>act.run(async()=>{await api.patch(`/feed/items/${update.id}`,{saved:!update.saved});feed.reload();})}>{update.saved?'Unsave':'Save update'}</Button><ConfirmButton confirm="Delete update" onConfirm={()=>act.run(async()=>{await api.del(`/feed/items/${update.id}`);feed.reload();back();})}>Delete</ConfirmButton></div>}
  <AgentGuide agent={agents.find(a=>a.id===update?.agentId)??main} eyebrow="Take it further" action={<Discuss kind="feed" id={reading!} agentId={update?.agentId??main?.id}>Explain this story</Discuss>}>Explore what this means, or ask for a sourced second look.</AgentGuide>
  <Discuss kind="feed" id={reading!} intent="research" agentId={main?.id}>Research related coverage</Discuss>
 </article></Page>;
 return <Page title="Feed" subtitle="A little perspective, every day" onBack={onBack} actions={<><Button size="sm" icon={<SlidersHorizontal size={14}/>} onClick={()=>setSettings(!settings)} aria-expanded={settings}>Personalise</Button><Button size="sm" busy={act.busy} icon={<RefreshCw size={14}/>} onClick={()=>act.run(async()=>{await api.post('/news/refresh');news.reload();})}>Refresh briefing</Button></>}>
 <div className="room room-feed">
 <RoomIntro eyebrow={formatFeedDate(tz)} title="Your briefing">The stories you follow. The work moving forward.</RoomIntro>
 {settings&&news.data&&<Preferences data={news.data} topics={feed.data?.topics??[]} save={prefs} reload={()=>{news.reload();feed.reload();}}/>}
 <div className="room-toolbar"><Segmented label="Feed filter" value={filter} onChange={v=>{setFilter(v);setLimit(12);}} options={[{value:'for-you',label:'For you',icon:Sparkles},{value:'news',label:'News',icon:Newspaper},{value:'updates',label:'Agent updates',icon:MessageSquareText},{value:'following',label:'Following',icon:Star}]}/><Button size="sm" variant={saved?'primary':'ghost'} icon={<Bookmark size={14}/>} aria-pressed={saved} onClick={()=>setSaved(!saved)}>Saved</Button></div>
 <Async state={news}>{data=>{
 const visible=data.articles.filter(a=>(!saved||a.saved)&&(filter!=='following'||a.followed||!a.reason.startsWith('Discovery')&&[...data.preferences.interests.map(i=>i.name),...(feed.data?.topics??[]).filter(t=>!t.muted).map(t=>t.topic)].some(name=>a.reason.includes(name))));
 if(filter==='news')visible.sort((a,b)=>(b.publishedAt??b.fetchedAt)-(a.publishedAt??a.fetchedAt));
 const items=visible.slice(0,limit);const updates=(feed.data?.items??[]).filter(i=>!saved||i.saved);const work=(tasks.data??[]).filter(t=>['done','needs_input','failed'].includes(t.state)).slice(0,6);
 return <>
 <AgentGuide agent={main} eyebrow="Briefing desk" action={<Discuss kind="feed" id="briefing" agentId={main?.id} intent="briefing">Brief me, {main?.name??'please'}</Discuss>}>
 {items.length?`${items.filter(a=>!a.read).length} unread stories in this edition. `:'Choose your interests and refresh to start your edition. '}{updates.length+work.length?`${updates.length+work.length} agent update${updates.length+work.length===1?' is':'s are'} alongside the news.`:'Agent findings and important task updates will appear alongside the news.'}
 </AgentGuide>
 <div className="room-meta room-refresh">{data.refresh?`Last checked ${dateTime(data.refresh.at)} · ${data.refresh.added} new stories`:'Not refreshed yet · Public RSS sources need no API key'}</div>
 {data.refresh?.errors.map((e,i)=><Notice key={i} tone="warn">{e.source}: {e.message} Saved stories remain available. Try Refresh briefing again.</Notice>)}
 {!data.preferences.sourceIds.length&&<Notice action={<Button onClick={()=>setSettings(true)}>Choose sources</Button>}>No news sources selected.</Notice>}
 <div className={`edition ${filter==='updates'?'edition--updates':''}`}>
 {filter!=='updates'&&<section className="edition__news" aria-label="News stories">
 {!items.length?<Empty icon={<Newspaper size={30}/>} title={saved?'No saved stories yet':filter==='following'?'Follow the things that matter to you':'Your edition is waiting'} action={<Button onClick={()=>setSettings(true)}>Choose interests & sources</Button>}>News comes from real publisher feeds. Save a story to return to it, or follow a topic, person or organisation.</Empty>:items.map((a,i)=><article key={a.id} className={`news-story ${i===0?'news-story--lead':''} ${a.read?'is-read':''}`}>
 <div className="room-kicker">{a.topic} <span>{a.read?'Read':/commentisfree|opinion/i.test(a.url)?'Opinion':'Reporting'}</span></div><button className="news-story__headline" onClick={()=>open(a)}><h3>{a.title}</h3></button><p>{a.excerpt}</p><div className="room-meta"><a href={a.url} target="_blank" rel="noreferrer">{a.publisher} ↗</a> · {a.publishedAt?ago(a.publishedAt):'Time unavailable'}{a.related.length?` · ${a.related.length+1} sources`:''}{a.publishedAt&&Date.now()-a.publishedAt>7*86400000?' · Older background':''}{/\blive\b|developing/i.test(a.title)?' · Developing':''}</div><p className="room-relevance">{a.reason}</p><NewsActions a={a} patch={patch} patchMany={patchMany} prefs={prefs} preferences={data.preferences}/></article>)}
 {items.length>0&&<div className="room-end"><Check size={18}/><b>You’re caught up with this edition</b><span>{visible.length>limit?`${visible.length-limit} more stories are available when you want them.`:'That’s everything from your selected sources.'}</span>{visible.length>limit&&<Button onClick={()=>setLimit(limit+12)}>Read another 12</Button>}<Button variant="ghost" busy={act.busy} onClick={()=>patchMany(items.filter(a=>!a.read).map(a=>a.id),{read:true})}>Mark edition read</Button></div>}
 </section>}
 <aside className="edition__updates"><div className="room-kicker">From your agents</div><h3>Work & findings</h3><Async state={feed}>{()=>updates.length===0&&work.length===0?<p className="muted">No updates yet. Completed tasks, findings and requests for your input appear here.</p>:<>{work.map(t=><div className="agent-dispatch" key={t.id}><Badge tone={t.state==='done'?'ok':t.state==='failed'?'error':'warn'}>{t.state==='done'?'Completed':t.state==='failed'?'Failed':'Needs you'}</Badge><h4>{t.title}</h4><p>{t.note||'Status recorded by the task owner.'}</p><span className="room-meta">{agents.find(a=>a.id===t.agentId)?.name} · {ago(t.updatedAt)}</span>{t.chatId&&<Button size="sm" onClick={()=>void useStore.getState().openChat(t.agentId,t.chatId!)}>Open work</Button>}</div>)}{updates.map(i=><div className="agent-dispatch" key={i.id}><span className="room-kicker">{i.kind==='finding'||i.kind==='summary'?'Agent interpretation':'Agent update'}</span><button className="news-story__headline" onClick={()=>{setReading(i.id);void api.patch(`/feed/items/${i.id}`,{read:true}).catch(()=>{});}}><h4>{i.title}</h4></button><p>{i.summary}</p><span className="room-meta">{agents.find(a=>a.id===i.agentId)?.name??i.source??'Agent'} · {ago(i.fetchedAt)}</span><Button size="sm" variant="ghost" onClick={()=>act.run(async()=>{await api.patch(`/feed/items/${i.id}`,{saved:!i.saved});feed.reload();})}>{i.saved?'Unsave':'Save'}</Button></div>)}</>}</Async></aside>
 </div>
 </>;
 }}</Async></div></Page>;
}
function NewsActions({a,patch,patchMany,prefs,preferences:p}:{a:NewsArticle;patch:(id:string,p:Partial<NewsArticle>)=>unknown;patchMany:(ids:string[],p:Partial<NewsArticle>)=>unknown;prefs:(p:Partial<NewsPreferences>)=>unknown;preferences:NewsPreferences}){
 return <div className="news-actions"><Button size="sm" variant="ghost" aria-pressed={a.saved} icon={<Bookmark size={13}/>} onClick={()=>{if(a.saved)patchMany([a,...a.related].map(x=>x.id),{saved:false});else patch(a.id,{saved:true});}}>{a.saved?'Saved':'Save'}</Button><Button size="sm" variant="ghost" aria-pressed={a.followed} onClick={()=>{if(a.followed)patchMany([a,...a.related].map(x=>x.id),{followed:false});else patch(a.id,{followed:true});}}>{a.followed?'Following story':'Follow story'}</Button><details className="news-options"><summary aria-label={`Personalise ${a.title}`}>Tune this</summary><div><Button size="sm" aria-pressed={a.vote===1} onClick={()=>patch(a.id,{vote:a.vote===1?0:1})}>More like this</Button><Button size="sm" aria-pressed={a.vote===-1} onClick={()=>patch(a.id,{vote:a.vote===-1?0:-1})}>Less like this</Button><Button size="sm" onClick={()=>prefs({mutedTopics:[...new Set([...p.mutedTopics,a.topic])]})}>Mute {a.topic}</Button><Button size="sm" onClick={()=>prefs({hiddenSources:[...new Set([...p.hiddenSources,a.publisher])]})}>Hide {a.publisher}</Button><Button size="sm" onClick={()=>patch(a.id,{hidden:true})}>Hide story</Button></div></details></div>;
}
function Preferences({data,topics,save,reload}:{data:NewsState;topics:FeedTopic[];save:(p:Partial<NewsPreferences>)=>unknown;reload:()=>void}){
 const agents=useStore(s=>s.agents);const [researchAgent,setResearchAgent]=useState('');const [frequency,setFrequency]=useState('daily');
 const [name,setName]=useState('');const [kind,setKind]=useState<'topic'|'person'|'organisation'>('topic');const p=data.preferences;const act=useAction();
 const add=(e:FormEvent)=>{e.preventDefault();if(name.trim()){save({interests:[...p.interests,{name:name.trim(),kind}]});setName('');}};
 return <section className="room-preferences"><h3>Your edition, your choices</h3><p className="muted">Follows match words in headlines, excerpts and sections. Feedback adjusts the balance of topics. These preferences are separate from agent instructions.</p>
 <form className="inline-form" onSubmit={add}><Field label="Follow"><input className="text-input" value={name} onChange={e=>setName(e.target.value)} placeholder="A topic, person or organisation" maxLength={120} required/></Field><Field label="Type"><Choices value={kind} onChange={e=>setKind(e.target.value as typeof kind)}><option value="topic">Topic</option><option value="person">Person</option><option value="organisation">Organisation</option></Choices></Field><Button type="submit">Follow</Button></form>
 <div className="room-chips">{p.interests.map((i,n)=><Button key={n} size="sm" onClick={()=>save({interests:p.interests.filter((_,j)=>j!==n)})}>{i.name} · Unfollow</Button>)}</div>
 {!!data.suggestions.length&&<details><summary>Suggestions from your goals & projects</summary><p className="room-fine">Nothing is followed automatically. Review these names before adding them.</p>{data.suggestions.filter(s=>!p.interests.some(i=>i.name===s.name)).map(s=><div className="room-suggestion" key={s.name}><span>{s.why}</span><Button size="sm" onClick={()=>save({interests:[...p.interests,{name:s.name,kind:'topic'}]})}>Follow</Button></div>)}</details>}
 <details><summary>Sources & hidden topics</summary><p className="room-fine">Public publisher feeds for personal reading. Only syndicated headlines and short excerpts are stored. No page scraping or paywall access. Text-only presentation avoids unlicensed imagery.</p><div className="room-source-grid">{data.sources.map(s=><label className="check" key={s.id}><input type="checkbox" checked={p.sourceIds.includes(s.id)} onChange={e=>save({sourceIds:e.target.checked?[...p.sourceIds,s.id]:p.sourceIds.filter(x=>x!==s.id)})}/>{s.name} · {s.topic}</label>)}</div><div className="room-chips">{p.mutedTopics.map(t=><Button size="sm" key={t} onClick={()=>save({mutedTopics:p.mutedTopics.filter(x=>x!==t)})}>Unmute {t}</Button>)}{p.hiddenSources.map(t=><Button size="sm" key={t} onClick={()=>save({hiddenSources:p.hiddenSources.filter(x=>x!==t)})}>Show {t}</Button>)}</div></details>
 <details><summary>Agent research schedules ({topics.length})</summary><p className="room-fine">Your existing followed topics still run through Hermes with the agent’s authorised search tools.</p>{topics.map(t=><div key={t.id} className="room-suggestion"><b>{t.topic}</b><Choices aria-label={`Frequency for ${t.topic}`} value={t.frequency} onChange={e=>act.run(async()=>{await api.patch(`/feed/topics/${t.id}`,{frequency:e.target.value});reload();})}>{['manual','hourly','daily','weekly'].map(f=><option key={f}>{f}</option>)}</Choices><Button size="sm" onClick={()=>act.run(async()=>{await api.patch(`/feed/topics/${t.id}`,{muted:!t.muted});reload();})}>{t.muted?'Resume':'Mute'}</Button><Button size="sm" onClick={()=>act.run(async()=>{await api.post(`/feed/topics/${t.id}/refresh`);reload();})}>Research now</Button><ConfirmButton confirm="Delete topic" onConfirm={()=>act.run(async()=>{await api.del(`/feed/topics/${t.id}`);reload();})}>Remove</ConfirmButton></div>)}<div className="room-toolbar"><Field label="Research agent"><Choices value={researchAgent} onChange={e=>setResearchAgent(e.target.value)}><option value="">Main agent</option>{agents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</Choices></Field><Field label="Research frequency"><Choices value={frequency} onChange={e=>setFrequency(e.target.value)}>{['manual','hourly','daily','weekly'].map(f=><option key={f}>{f}</option>)}</Choices></Field><Button size="sm" disabled={!name.trim()} onClick={()=>act.run(async()=>{await api.post('/feed/topics',{topic:name,frequency,agentId:researchAgent||undefined});setName('');reload();})}>Schedule research on the entered topic</Button></div></details>
 </section>;
}
