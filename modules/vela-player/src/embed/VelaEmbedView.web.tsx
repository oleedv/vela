// VelaEmbedView on the web and the desktop apps (Electron, WebView2): an iframe of the player URL. The
// sandbox lets the player run as its own origin but never navigate this page or open windows.
import { createElement, useEffect, useRef } from 'react';
import { View } from 'react-native';
import type { VelaEmbedViewProps } from './types';

export type { VelaEmbedViewProps } from './types';

interface DesktopGamePads {
  canListen: boolean;
  call(method: 'reserve' | 'revoke' | 'close', slot?: number, hints?: unknown): Promise<string | boolean | null>;
  subscribe(listener: (event: unknown) => void): () => void;
}

/** Browsers and the desktop hosts can embed. */
export function canEmbed(): boolean {
  return typeof document !== 'undefined';
}

export function canPlayGames(): boolean {
  return canEmbed() && typeof WebAssembly !== 'undefined';
}

export function VelaEmbedView({ playerUrl, handshake, game, command, controllerHints, onMessage, onFailure, accessibilityLabel, testID, style }: VelaEmbedViewProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const phoneHost = typeof window === 'undefined' ? undefined :
    (window as Window & { __VELA_GAME_PADS__?: DesktopGamePads }).__VELA_GAME_PADS__;
  const localPhones = useRef(false);
  const nonce = useRef('');
  const handlers = useRef({ onMessage, onFailure });
  handlers.current = { onMessage, onFailure };
  useEffect(() => {
    let origin: string;
    try { origin = new URL(playerUrl).origin; } catch {
      handlers.current.onFailure('invalid-url');
      return;
    }
    let heard = false;
    const receive = (event: MessageEvent) => {
      // Only the player's own frame, from the player's origin.
      if (event.origin !== (game ? 'null' : origin) || event.source !== frame.current?.contentWindow || typeof event.data !== 'string') return;
      heard = true;
      handlers.current.onMessage(event.data);
    };
    window.addEventListener('message', receive);
    const timer = game ? undefined : setInterval(() => {
      if (heard) { clearInterval(timer); return; }
      try { frame.current?.contentWindow?.postMessage(handshake, origin); } catch { /* the frame is still loading */ }
    }, 250);
    return () => {
      clearInterval(timer);
      window.removeEventListener('message', receive);
    };
  }, [playerUrl, handshake, game]);
  useEffect(() => {
    if (!game || !phoneHost?.canListen) return;
    const unsubscribe = phoneHost.subscribe(payload => {
      if (!nonce.current || !localPhones.current) return;
      frame.current?.contentWindow?.postMessage(JSON.stringify({
        protocol: 'ether.games', version: 1, type: 'controllerInput', nonce: nonce.current, payload,
      }), '*');
    });
    return () => {
      unsubscribe();
      localPhones.current = false;
      nonce.current = '';
      void phoneHost.call('close').catch(() => undefined);
    };
  }, [game, phoneHost, playerUrl]);
  useEffect(() => {
    if (!game || !command) return;
    const pass = () => frame.current?.contentWindow?.postMessage(command, '*');
    if (!phoneHost?.canListen) { pass(); return; }
    const message = JSON.parse(command) as { type: string; nonce: string; id: string; payload?: { slot?: number; background?: boolean } };
    nonce.current = message.nonce;
    if (message.type === 'quit' || (message.type === 'pause' && message.payload?.background)) {
      void phoneHost.call('close').catch(() => undefined);
      localPhones.current = false;
    }
    if (message.type !== 'reserveController' && message.type !== 'revokeController') { pass(); return; }
    const slot = message.payload?.slot;
    const method = message.type === 'reserveController' ? 'reserve' : 'revoke';
    let stopped = false;
    void phoneHost.call(method, slot, controllerHints ? JSON.parse(controllerHints) : undefined).then(result => {
      if (stopped) return;
      if (!result) { pass(); return; }
      const reply = { protocol: 'ether.games', version: 1, nonce: message.nonce };
      if (typeof result === 'string') {
        localPhones.current = true;
        handlers.current.onMessage(JSON.stringify({ ...reply, type: 'controllerReserved', payload: { slot, url: result, transport: 'lan' } }));
      }
      handlers.current.onMessage(JSON.stringify({ ...reply, type: 'ack', id: message.id }));
    }).catch(() => { if (!stopped) pass(); });
    return () => { stopped = true; };
  }, [command, controllerHints, game, phoneHost]);
  return (
    <View style={style} testID={testID}>
      {createElement('iframe', {
        ref: frame,
        src: playerUrl,
        title: accessibilityLabel,
        allow: game ? 'gamepad *; fullscreen *; autoplay *' : 'autoplay; encrypted-media; picture-in-picture; fullscreen',
        allowFullScreen: game ? undefined : true,
        referrerPolicy: game ? 'no-referrer' : 'strict-origin-when-cross-origin',
        sandbox: game ? 'allow-scripts' : 'allow-scripts allow-same-origin allow-presentation',
        'data-testid': testID ? `${testID}-frame` : undefined,
        style: { border: 0, width: '100%', height: '100%', display: 'block', backgroundColor: '#000' },
      })}
    </View>
  );
}
