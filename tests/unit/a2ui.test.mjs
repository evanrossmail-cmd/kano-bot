import test from 'node:test';
import assert from 'node:assert/strict';
import { briefingSurface, surfaceInput } from '../../server/src/a2ui.ts';
test('a briefing renders in order from its declared root and accepts only inert content',()=>{
 const section={heading:'Next step',text:'Review the document'};
 const input=surfaceInput.parse({title:'Plan',sections:[section]});
 const {surfaceUpdate:u,beginRendering:b}=briefingSurface(input);
 assert.equal(b.surfaceId,u.surfaceId);
 const nodes=new Map(u.components.map(n=>[n.id,n.component]));
 assert.deepEqual(nodes.get(b.root).Column.children.explicitList.map(id=>nodes.get(id).Text.text.literalString),['Plan','Next step','Review the document']);
 assert.equal(surfaceInput.safeParse({...input,sections:[{...section,action:'send'}]}).success,false);
 assert.equal(surfaceInput.safeParse({...input,sections:Array(13).fill(section)}).success,false);
});
test('fact rows stay with their section and reference real label/value nodes',()=>{
 const items=['Departure','Arrival'].map((heading,i)=>({heading,text:'Scheduled',facts:[{label:'Time',value:['09:30','10:45'][i]}]}));
 const {surfaceUpdate:u}=briefingSurface(surfaceInput.parse({title:'Train times',sections:items}));
 const nodes=new Map(u.components.map(n=>[n.id,n.component]));
 const root=nodes.get('root').Column.children.explicitList;
 assert.deepEqual(root.map(id=>nodes.get(id).Text?.text.literalString??'facts'),['Train times','Departure','Scheduled','facts','Arrival','Scheduled','facts']);
 for(const [i,id] of [root[3],root[6]].entries()){const col=nodes.get(id).Row.children.explicitList[0]; assert.deepEqual(nodes.get(col).Column.children.explicitList.map(k=>nodes.get(k).Text.text.literalString),['Time',items[i].facts[0].value]);}
});
