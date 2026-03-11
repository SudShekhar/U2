export function getVideoIdFromUrl(url: string): string | null {
  const parsed = new URL(url);
  return parsed.searchParams.get('v');
}
