/** 来源编号只由网址决定：同一个网址在一次核查的每份快照里编号都一样。 */
export function normalizeInvestigationSourceUrl(url: string): string {
  return url.trim();
}

function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

export function investigationSourceId(url: string): string {
  return `src-${fnv1a64Hex(normalizeInvestigationSourceUrl(url))}`;
}
