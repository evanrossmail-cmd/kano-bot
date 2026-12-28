// A2UI v0.8 standard catalog. Kanto assigns surface and component IDs;
// Hermes supplies content, never executable markup or action handlers.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
export const surfaceInput = z.object({
  title:z.string().trim().min(1).max(120),
  sections:z.array(z.object({heading:z.string().trim().min(1).max(100),text:z.string().trim().min(1).max(2000), facts:z.array(z.object({label:z.string().trim().min(1).max(40),value:z.string().trim().min(1).max(80)}).strict()).max(4).optional()}).strict()).min(1).max(12)
}).strict();
export function briefingSurface(input:z.infer<typeof surfaceInput>) {
  const surfaceId=randomUUID();
  const lines=[{text:input.title,usageHint:'h2'},...input.sections.flatMap(s=>[{text:s.heading,usageHint:'h3'},{text:s.text,usageHint:'body'}])];
  const ids=lines.map((_,i)=>'text'+i);
  const components=[{id:'root',component:{Column:{children:{explicitList:ids}}}},...lines.map((l,i)=>({id:ids[i],component:{Text:{text:{literalString:l.text},usageHint:l.usageHint}}}))];
  const extra:import('./types.js').BriefingComponent[]=[];
  // A Row of label/value Columns follows the section it describes.
  for(let i=input.sections.length-1;i>=0;i--){
    const facts=input.sections[i].facts;
    if(!facts?.length)continue;
    const id='facts'+i, children=facts.map((_,j)=>id+'-'+j);
    ids.splice(3+i*2,0,id);
    extra.push({id,component:{Row:{children:{explicitList:children}}}});
    facts.forEach((fact,j)=>{const col=children[j];extra.push({id:col,component:{Column:{children:{explicitList:[col+'l',col+'v']}}}},
      {id:col+'l',component:{Text:{text:{literalString:fact.label},usageHint:'caption'}}},
      {id:col+'v',component:{Text:{text:{literalString:fact.value},usageHint:'h4'}}});});
  }
  return {surfaceUpdate:{surfaceId,components:[...components,...extra]},beginRendering:{surfaceId,root:'root'}};
}
