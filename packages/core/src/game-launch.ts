import type { GameLaunch } from './wire';

const identifier = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const ticketPath = /^[a-zA-Z0-9._~-]+$/;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid game launch');
  return value as Record<string, unknown>;
}

function positive(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max;
}

/** A game can be browsed on every client. Playback is a capability of the local host. */
export function gamePlayable(role: unknown, canHostGame: boolean): boolean {
  return role === 'game' && canHostGame;
}

/** Only ordinary web origins and Vela's registered Electron origin may embed a player. */
export function gameEmbeddingOrigin(origin: string): string | undefined {
  if (origin === 'vela-app://app') return origin;
  const url = parseURL(origin);
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin) return origin;
  return undefined;
}

/** Bind every scoped URL to the configured Ether origin, its reverse-proxy prefix and one ticket. */
export function parseGameLaunch(value: unknown, server: string, titleId: string, now = Date.now()): GameLaunch {
  const invalid = () => new Error('Invalid game launch');
  const launch = record(value);
  const runtime = record(launch.runtime);
  const saves = record(launch.saves);
  const controller = record(launch.controller);
  const options = record(launch.coreOptions);
  const expiry = typeof launch.expiresAt === 'string' ? Date.parse(launch.expiresAt) : NaN;
  if (launch.version !== 1 || launch.titleId !== titleId || !(expiry > now) ||
      typeof launch.system !== 'string' || !identifier.test(launch.system) ||
      typeof launch.core !== 'string' || !identifier.test(launch.core) ||
      runtime.version !== '4.2.3' || runtime.threads !== false) throw invalid();

  const base = new URL(server);
  const origin = base.origin;
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw invalid();
  const prefix = base.pathname.replace(/\/$/, '') + '/vela/v0/launch/';
  function path(url: unknown): string {
    if (typeof url !== 'string' || url.length > 4096 || /[\x00-\x20\\]/.test(url)) throw invalid();
    const parsed = parseURL(url);
    if (!parsed || parsed.origin !== origin || parsed.username || parsed.password || parsed.hash ||
        !parsed.pathname.startsWith(prefix) || /%2f|%5c/i.test(parsed.pathname)) throw invalid();
    return parsed.pathname.slice(prefix.length);
  }
  const playerPath = path(runtime.playerUrl);
  const ticket = playerPath.split('/')[0] ?? '';
  if (!ticketPath.test(ticket) || ticket === '.' || ticket === '..' || playerPath !== ticket + '/player/') throw invalid();
  const matches = (url: unknown, suffix: string) => path(url) === ticket + '/' + suffix;
  const asset = (url: unknown, kind: string) => matches(url, kind) || path(url).startsWith(ticket + '/' + kind + '/');
  if (!asset(launch.romUrl, 'rom') || !matches(runtime.dataUrl, 'data/') || !matches(runtime.loaderUrl, 'data/loader.js') ||
      !matches(saves.sramUrl, 'sram') || !matches(saves.statesUrl, 'states') ||
      typeof saves.stateUrlTemplate !== 'string' || !saves.stateUrlTemplate.includes('/states/{slot}') ||
      !matches(saves.stateUrlTemplate.replace('{slot}', '1'), 'states/1') ||
      !positive(saves.firstSlot, 10) || !positive(saves.lastSlot, 10) || saves.firstSlot > saves.lastSlot ||
      !positive(saves.maxSramBytes, 2 * 1024 * 1024) || !positive(saves.maxStateBytes, 32 * 1024 * 1024) ||
      typeof saves.compatibilityKey !== 'string' || !saves.compatibilityKey || saves.compatibilityKey.length > 512) throw invalid();

  if (!Array.isArray(launch.bios) || launch.bios.length > 20) throw invalid();
  for (const entry of launch.bios) {
    const bios = record(entry);
    if (typeof bios.name !== 'string' || !/^[^/\\\x00-\x1f]{1,255}$/.test(bios.name) || bios.name === '.' || bios.name === '..' ||
        typeof bios.required !== 'boolean' || (bios.url === null ? bios.required : !asset(bios.url, 'bios'))) throw invalid();
  }
  if (!positive(controller.players, 4) || typeof controller.analog !== 'boolean' || typeof controller.touchscreen !== 'boolean' ||
      !Array.isArray(controller.buttons) || controller.buttons.length > 40 ||
      controller.buttons.some(button => typeof button !== 'string' || !button || button.length > 40) ||
      Object.values(options).some(option => !['string', 'number', 'boolean'].includes(typeof option) ||
        typeof option === 'number' && !Number.isFinite(option))) throw invalid();
  return value as GameLaunch;
}

function parseURL(value: string): URL | null {
  try { return new URL(value); } catch { return null; }
}
