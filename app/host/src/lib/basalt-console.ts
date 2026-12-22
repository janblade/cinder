/** Only the engine this app started on this PC is framed: http on 127.0.0.1 with a port, at the root, nothing else. */
export function consoleAddress(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port !== '' && u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
