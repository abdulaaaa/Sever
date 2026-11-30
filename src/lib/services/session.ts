// Kept apart from supa.ts so it can be tested without creating a client.

// True only when the server itself turned the refresh token down. A dropped connection, a
// timeout, a server fault or a rate limit says nothing about the session, so it is kept.
export function refreshRejected(status: number | null | undefined): boolean {
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429;
}
