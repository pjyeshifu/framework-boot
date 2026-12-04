import { livePath, liveResponse } from '../../contracts/api/health';

export async function checkService(
  signal: AbortSignal,
  timeoutMs = 5000,
): Promise<boolean> {
  signal.throwIfAborted();
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  try {
    const response = await fetch(livePath, {
      cache: 'no-store',
      signal: AbortSignal.any([signal, timeout.signal]),
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    signal.throwIfAborted();
    return liveResponse.safeParse(body).success;
  } catch {
    signal.throwIfAborted();
    return false;
  } finally {
    clearTimeout(timer);
  }
}
