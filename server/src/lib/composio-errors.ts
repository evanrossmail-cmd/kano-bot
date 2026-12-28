/** Never expose SDK response bodies: authentication errors can echo key material. */
export const COMPOSIO_KEY_HELP = 'Use a Composio Platform project API key (ak_…), from Platform → select your project → Settings → API Keys. Replace it in Kanto Bot under Settings → Platform → Connected apps.';
export function validateComposioKey(key: string) {
  if (key.trim().startsWith('ck_')) throw new Error(`This is a Connect/MCP consumer key, which Kanto Bot cannot use. ${COMPOSIO_KEY_HELP}`);
}
export async function composioRequest<T>(request: () => Promise<T>): Promise<T> {
  try { return await request(); }
  catch (error: any) {
    const status = Number(error?.status ?? error?.statusCode);
    if (status === 401 || status === 403) throw new Error(`Composio did not accept this key or its permissions. ${COMPOSIO_KEY_HELP}`);
    if (status === 429) throw new Error('Composio is rate limiting requests. Wait a moment and try again.');
    throw new Error('The connected-apps service could not complete the request. Try again or check the Composio dashboard.');
  }
}
