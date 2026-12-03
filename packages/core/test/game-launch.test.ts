import { describe, expect, test } from 'bun:test';
import { gameEmbeddingOrigin, gamePlayable, parseGameLaunch } from '../src/game-launch';

const origin = 'https://ether.test/proxy';
const scoped = origin + '/vela/v0/launch/mock-ticket/';
const id = 'pk:org.ether.games:games:test';
function fixture(): import('../src/wire').GameLaunch {
  return {
    version: 1, titleId: id, expiresAt: '2035-01-01T00:00:00Z',
    system: 'nes', core: 'fceumm', romUrl: scoped + 'rom/fixture.nes',
    bios: [{ name: 'test.bin', required: false, url: null }],
    runtime: { version: '4.2.3', threads: false, playerUrl: scoped + 'player/', dataUrl: scoped + 'data/', loaderUrl: scoped + 'data/loader.js' },
    saves: { sramUrl: scoped + 'sram', statesUrl: scoped + 'states', stateUrlTemplate: scoped + 'states/{slot}',
      firstSlot: 1, lastSlot: 10, maxStateBytes: 1_000_000, maxSramBytes: 8192, compatibilityKey: 'fixture:v1' },
    controller: { players: 2, buttons: ['A', 'B'], analog: false, touchscreen: false },
    coreOptions: {},
  };
}

describe('game launch', () => {
  test('needs a host capability and the game leaf role', () => {
    expect(gamePlayable('game', true)).toBe(true);
    expect(gamePlayable('game', false)).toBe(false);
    expect(gamePlayable('system', true)).toBe(false);
    expect(gamePlayable(undefined, true)).toBe(false);
  });

  test('admits only the registered Electron origin alongside ordinary web origins', () => {
    expect(gameEmbeddingOrigin('vela-app://app')).toBe('vela-app://app');
    expect(gameEmbeddingOrigin('http://vela.localhost')).toBe('http://vela.localhost');
    expect(gameEmbeddingOrigin('https://vela.example')).toBe('https://vela.example');
    expect(gameEmbeddingOrigin('vela-app://another-app')).toBeUndefined();
    expect(gameEmbeddingOrigin('another-app://app')).toBeUndefined();
    expect(gameEmbeddingOrigin('https://vela.example/path')).toBeUndefined();
  });

  test('keeps the proxy prefix and full scoped URL', () => {
    const launch = fixture();
    expect(parseGameLaunch(launch, origin, id)).toEqual(launch);
  });

  test('refuses mixed origins, path escapes, mixed tickets and expired grants', () => {
    for (const playerUrl of ['https://elsewhere.test/vela/v0/launch/mock-ticket/player/',
      origin + '/vela/v0/launch/another-ticket/player/', scoped + 'player/%2e%2e/pay',
      scoped.replace('/proxy/', '/') + 'player/']) {
      const launch = fixture();
      launch.runtime.playerUrl = playerUrl;
      expect(() => parseGameLaunch(launch, origin, id)).toThrow('Invalid game launch');
    }
    expect(() => parseGameLaunch(fixture(), origin, 'other-title')).toThrow('Invalid game launch');
    expect(() => parseGameLaunch(fixture(), origin, id, Date.parse('2036-01-01'))).toThrow('Invalid game launch');
  });
});
