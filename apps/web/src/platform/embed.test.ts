import { EXTENSION_ORIGIN, HOSTED_ORIGIN } from '@ratchet/bridge';
import { describe, expect, it } from 'vitest';
import { announceReady, detectSurface, type EmbedWindow } from './embed.ts';
import { firebaseConfig, PROJECT_NUMBER } from './firebase-config.ts';

// A stand-in for window: top-level or framed, with the ancestor origins Chrome reports and the
// side panel's ?surface=panel hint in its URL, and a parent that records every postMessage.
function fakeWindow(isTop: boolean, ancestorOrigins: readonly string[]) {
  const posts: { message: unknown; targetOrigin: string }[] = [];
  const self = {};
  const location = { ancestorOrigins, search: '?surface=panel' };
  const parent = {
    postMessage(message: unknown, targetOrigin: string) {
      posts.push({ message, targetOrigin });
    },
  };
  const win: EmbedWindow = { self, top: isTop ? self : {}, parent, location };
  return { win, posts };
}

describe('detectSurface', () => {
  it.each([
    { where: 'a top-level tab', isTop: true, ancestors: [], surface: 'tab' },
    {
      where: 'a frame whose parent is the extension',
      isTop: false,
      ancestors: [EXTENSION_ORIGIN],
      surface: 'panel',
    },
    {
      where: 'a frame on another origin',
      isTop: false,
      ancestors: ['http://localhost:8788'],
      surface: 'other',
    },
    { where: 'a frame with no reported ancestors', isTop: false, ancestors: [], surface: 'other' },
    {
      where: 'a frame nested inside the app',
      isTop: false,
      ancestors: [HOSTED_ORIGIN, EXTENSION_ORIGIN],
      surface: 'other',
    },
  ])('$where is $surface', ({ isTop, ancestors, surface }) => {
    expect(detectSurface(isTop, ancestors)).toBe(surface);
  });
});

describe('announceReady', () => {
  it('posts one ratchet/ready to the extension origin from the side panel', () => {
    const { win, posts } = fakeWindow(false, [EXTENSION_ORIGIN]);
    announceReady(win);
    expect(posts).toEqual([
      { message: { v: 1, type: 'ratchet/ready', protocols: [1] }, targetOrigin: EXTENSION_ORIGIN },
    ]);
  });

  it.each([
    { where: 'a top-level tab', isTop: true, ancestors: [] },
    { where: 'a frame on another origin', isTop: false, ancestors: ['http://localhost:8788'] },
    { where: 'a frame with no reported ancestors', isTop: false, ancestors: [] },
  ])('posts nothing from $where, despite ?surface=panel', ({ isTop, ancestors }) => {
    const { win, posts } = fakeWindow(isTop, ancestors);
    announceReady(win);
    expect(posts).toEqual([]);
  });
});

describe('public Firebase web config', () => {
  it('signs in through the hosted origin, ratchet-hybrid-ai.web.app', () => {
    expect(firebaseConfig.authDomain).toBe('ratchet-hybrid-ai.web.app');
  });

  it('names project number 591120156735', () => {
    expect(PROJECT_NUMBER).toBe('591120156735');
  });
});
