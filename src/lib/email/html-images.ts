export function hasRemoteImages(html: string | null | undefined): boolean {
  if (!html) return false;
  return (
    /<img\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i.test(html) ||
    /\bbackground\s*=\s*["']?(?:https?:)?\/\//i.test(html) ||
    /url\(\s*["']?(?:https?:)?\/\//i.test(html)
  );
}
