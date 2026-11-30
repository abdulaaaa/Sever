import { describe, it, expect } from 'vitest';
import { refreshRejected } from './session';

describe('refreshRejected', () => {
  it('is true when the server turns the refresh token down', () => {
    expect(refreshRejected(400)).toBe(true);
    expect(refreshRejected(401)).toBe(true);
  });

  it('is false when the server could not be reached', () => {
    expect(refreshRejected(0)).toBe(false);
    expect(refreshRejected(502)).toBe(false);
    expect(refreshRejected(undefined)).toBe(false);
    expect(refreshRejected(null)).toBe(false);
  });

  it('is false for a rate limit or a server fault', () => {
    expect(refreshRejected(429)).toBe(false);
    expect(refreshRejected(500)).toBe(false);
    expect(refreshRejected(503)).toBe(false);
  });
});
