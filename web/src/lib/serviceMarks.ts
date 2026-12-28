import catalogue from '../../../assets/Brands/marks.json';

interface Entry { aliases?: string[]; hosts?: string[]; template?: boolean }
interface Mark { name: string; template: boolean }
export type MarkKind = 'service' | 'provider' | 'site' | 'server' | 'webhook' | 'computer' | 'key';

export const serviceKey = (id: string) => (id || '').toLowerCase().replace(/[\s_-]/g, '');
const services = new Map<string, Mark>();
const hosts = new Map<string, Mark>();
for (const [name, entry] of Object.entries<Entry>(catalogue)) {
  const mark = { name, template: !!entry.template };
  services.set(name, mark);
  for (const alias of entry.aliases ?? []) services.set(serviceKey(alias), mark);
  for (const host of entry.hosts ?? []) hosts.set(host, mark);
}

/** Match named services and exact, known hosts separately. Never send a saved domain to an icon service. */
export function serviceMark(id: string, kind: MarkKind = 'service'): Mark | undefined {
  if (!id) return undefined;
  if (kind === 'site') return hosts.get(id.toLowerCase().replace(/^\.?(?:www\.)?/, ''));
  if (kind === 'key') return /_API_KEY$/i.test(id) ? serviceMark(id.slice(0, -8), 'provider') : undefined;
  const key = serviceKey(id);
  return services.get(kind === 'provider' && key === 'google' ? 'gemini' : key);
}
