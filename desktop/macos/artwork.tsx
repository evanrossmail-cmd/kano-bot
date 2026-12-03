// Export the web character artwork as local image resources for the native renderer.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Avatar } from '../../web/src/avatar/Avatar';
import { AVATAR_SHAPES, AGENT_COLORS } from '../../server/src/types';
const dir = process.argv[2];
mkdirSync(dir, {recursive:true});
const css = readFileSync('web/src/styles/tokens.css','utf8');
for (const shape of AVATAR_SHAPES) for (const color of AGENT_COLORS) {
  const art = renderToStaticMarkup(React.createElement(Avatar, {shape,color,size:144}));
  for (const [i, theme] of ['light','dark'].entries()) {
    const svg = art.slice(art.indexOf('<svg'), art.indexOf('</svg>')+6)
      .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
      .replace(/var\((--color-avatar-(?:eye|ink))\)/g, (_,key) => [...css.matchAll(new RegExp(key+': (#[A-Fa-f0-9]+)','g'))][i][1]);
    const face = svg.match(/<g class="avatar__face"[\s\S]*?<\/g><\/g><\/g><\/g>/)?.[0];
    if (!face) throw new Error('Missing avatar face');
    const base = shape+'-'+color+'-'+theme;
    writeFileSync(dir+'/'+base+'.svg',svg.replace(face,''));
    writeFileSync(dir+'/'+base+'-eyes.svg',svg.slice(0,svg.indexOf('>')+1)+face+'</svg>');
  }
}

