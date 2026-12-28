import { useState } from 'react';
import { ArrowUpLeft, Cpu, Folder, Globe, KeyRound, LayoutGrid, Minus, Monitor, Server, Sparkles, Webhook } from 'lucide-react';
import { serviceKey, serviceMark, type MarkKind } from '../lib/serviceMarks';

// Vite fingerprints the files, but only the images on screen need to be fetched.
const files = import.meta.glob<string>('../../../assets/Brands/*.png', { eager: true, import: 'default', query: '?url&no-inline' });

function fallback(id: string, kind: MarkKind) {
  switch (kind) {
    case 'provider': return id === 'custom' ? Server : id === 'auto' ? Sparkles : id === 'none' ? Minus : !id ? ArrowUpLeft : Cpu;
    case 'site': return Globe;
    case 'key': return KeyRound;
    case 'server': {
      const key = serviceKey(id);
      return key === 'filesystem' || key === 'localfilesystem' ? Folder : key === 'fetch' ? Globe : Server;
    }
    case 'webhook': return Webhook;
    case 'computer': return Monitor;
    case 'service': return LayoutGrid;
  }
}

interface Props { id: string; kind?: MarkKind; size?: number; logo?: string }

/** Decorative. The visible text beside the mark remains the control's accessible name. */
export function ServiceMark({ id, kind = 'service', size = 20, logo }: Props) {
  const [failed, setFailed] = useState<string>();
  const mark = serviceMark(id, kind);
  const local = mark && files[`../../../assets/Brands/${mark.name}.png`];
  const url = local || (kind === 'service' && logo && /^https:\/\//i.test(logo) ? logo : undefined);
  const style = { width: size, height: size };
  if (url && url !== failed) {
    if (local && mark?.template) {
      return <span aria-hidden className="service-mark service-mark--template" style={{ ...style, maskImage: `url("${local}")` }} />;
    }
    return <img aria-hidden className={local ? 'service-mark' : 'service-mark service-mark--remote'} src={url} alt="" style={style}
      referrerPolicy="no-referrer" onError={() => setFailed(url)} />;
  }
  const Icon = fallback(id, kind);
  return <Icon aria-hidden className="service-mark" size={size} />;
}

export const providerIcon = (id: string) => <ServiceMark id={id} kind="provider" size={16} />;
export const webhookIcon = (id: string) => <ServiceMark id={id} kind="webhook" size={16} />;
