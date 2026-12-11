/**
 * The document an HTML or SVG artifact runs in on the web. It is served from its own URL with its own
 * policy rather than inlined into the app page (srcdoc): an inline frame inherits the app's policy,
 * which forbids inline scripts, so interactive artifacts would never run. This policy lets the
 * artifact's own scripts run and nothing else: no network, no navigation, no forms, and (through
 * `sandbox`) an opaque origin even if the URL is opened directly, so it can never use the owner's
 * session. window.kano reaches only the page that embeds it, through postMessage.
 */
export const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts";

/** Runs inside the frame before the artifact's own scripts. */
function bootstrap(pinned: boolean): string {
  return `<script>(function(){
var seq=0,waiting={};
window.addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data;if(!d||d.__kanoReply!==1||!waiting[d.id])return;var w=waiting[d.id];delete waiting[d.id];d.ok?w[0](d.value):w[1](new Error(String(d.error||'Failed')));});
function call(op,args){return new Promise(function(res,rej){var id=++seq;waiting[id]=[res,rej];parent.postMessage({__kano:1,id:id,op:op,args:args},'*');});}
var kano={pinned:${pinned ? 'true' : 'false'},
state:{get:function(k){return call('state.get',{key:k==null?'':String(k)});},set:function(k,v){return call('state.set',{key:String(k),value:v===undefined?null:JSON.parse(JSON.stringify(v))});},remove:function(k){return call('state.set',{key:String(k),value:null});}},
ask:function(t){return call('ask',{text:String(t==null?'':t)});}};
try{Object.defineProperty(window,'kano',{value:Object.freeze(kano),writable:false,configurable:false});}catch(_){window.kano=kano;}
})();</script>`;
}

export function buildArtifactDocument(kind: 'html' | 'svg', content: string, pinned: boolean): string {
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${bootstrap(pinned)}`;
  const baseStyle = '<style>html,body{margin:0;padding:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#e6e6e6;background:#141414;box-sizing:border-box}svg{max-width:100%;height:auto;display:block;margin:0 auto}</style>';
  if (kind === 'svg') return `<!doctype html><html><head>${head}${baseStyle}</head><body>${content}</body></html>`;
  if (/<html[\s>]/i.test(content)) {
    if (/<head[\s>]/i.test(content)) return content.replace(/<head([^>]*)>/i, (m) => `${m}${head}`);
    return content.replace(/<html([^>]*)>/i, (m) => `${m}<head>${head}</head>`);
  }
  return `<!doctype html><html><head>${head}${baseStyle}</head><body>${content}</body></html>`;
}
