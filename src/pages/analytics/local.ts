// Reads chrome.storage.local when it exists. On a plain web page (no extension
// APIs) it returns {} so the page still renders.
export async function readLocal(keys: string[]): Promise<Record<string, unknown>> {
  const local = typeof chrome !== 'undefined' ? chrome?.storage?.local : undefined;
  if (!local) return {};
  return (await local.get(keys)) as Record<string, unknown>;
}
