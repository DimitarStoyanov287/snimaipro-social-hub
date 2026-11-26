import { describe, expect, it, vi } from 'vitest';
import { IgClient, isFacebookToken } from '../src/instagram.js';
import { resolveToken } from '../src/token.js';
import { FakeDb, jsonResponse } from './fakeDb.js';

const FB_TOKEN = 'EAAZtesttokentesttokentesttokentesttoken123456';
const IG_ID = '17841477124068341';
const noSleep = async () => {};

describe('Facebook-issued (system-user) tokens', () => {
  it('detects token type by prefix', () => {
    expect(isFacebookToken(FB_TOKEN)).toBe(true);
    expect(isFacebookToken('IGAAabc')).toBe(false);
  });

  it('requires the Instagram account id', () => {
    expect(() => new IgClient({ token: FB_TOKEN })).toThrow(/IG_USER_ID/);
  });

  it('calls graph.facebook.com with the account id instead of "me"', async () => {
    const urls: string[] = [];
    const fetchFn = vi.fn(async (u: string) => {
      urls.push(u);
      if (u.includes('/media')) return jsonResponse({ data: [] });
      if (u.includes('/insights')) return jsonResponse({ data: [] });
      return jsonResponse({ username: 'snimai.pro', followers_count: 1 });
    });
    const c = new IgClient({ token: FB_TOKEN, userId: IG_ID, fetchFn: fetchFn as any, sleep: noSleep });
    await c.getProfile();
    await c.listMedia();
    await c.getFollowerSeries(0, 1);
    for (const u of urls) {
      expect(u.startsWith(`https://graph.facebook.com/v25.0/${IG_ID}`)).toBe(true);
      expect(u).not.toMatch(/\/me[/?]/);
    }
  });

  it('uses the secret as is and never refreshes or stores it', async () => {
    const db = new FakeDb();
    const fetchFn = vi.fn();
    const token = await resolveToken({ db: db.client(), envToken: FB_TOKEN, fetchFn: fetchFn as any });
    expect(token).toBe(FB_TOKEN);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
