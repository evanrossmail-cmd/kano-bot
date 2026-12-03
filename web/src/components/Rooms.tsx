import type { ReactNode } from 'react';
import type { Agent, Chat } from '@shared/types';
import { MessageCircle } from 'lucide-react';
import { AgentAvatar } from '../avatar/AgentAvatar';
import { api } from '../lib/api';
import { useAction } from '../lib/hooks';
import { useStore } from '../store';
import { Button } from './ui';

export function Discuss({ kind, id, agentId, intent='explain', children }: {kind:'feed'|'goals'|'routines'|'experiments';id:string;agentId?:string|null;intent?:string;children?:ReactNode}) {
 const act=useAction();
 return <Button size="sm" icon={<MessageCircle size={14}/>} busy={act.busy} onClick={()=>act.run(async()=>{
   const r=await api.post<{agentId:string;chatId:string}>('/work-context',{kind,id,agentId,intent});
   const chats=await api.get<Chat[]>(`/agents/${r.agentId}/chats`);
   useStore.setState(s=>({chats:{...s.chats,[r.agentId]:chats}}));
   await useStore.getState().openChat(r.agentId,r.chatId);
 })}>{children??'Discuss with agent'}</Button>;
}
export function AgentGuide({agent,eyebrow,children,action}:{agent?:Agent;eyebrow:string;children:ReactNode;action?:ReactNode}){
 return <div className="room-guide">{agent&&<AgentAvatar agent={agent} size={64} location="empty" grounded/>}<div className="room-guide__body"><span className="room-kicker">{eyebrow}{agent?` · ${agent.name}`:''}</span><div className="room-guide__text">{children}</div></div>{action}</div>;
}
export function RoomIntro({eyebrow,title,children}:{eyebrow:string;title:string;children?:ReactNode}){return <div className="room-intro"><span className="room-kicker">{eyebrow}</span><h2>{title}</h2>{children&&<p>{children}</p>}</div>;}
