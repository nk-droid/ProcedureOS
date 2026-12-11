/** A 40-hex build SHA shortened for display. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
