import { useLocalSearchParams, useNavigation, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { VelaError, type GameLaunch } from '@vela/core';
import { canPlayGames, VelaEmbedView } from '@vela/player';
import { GamePairingCode } from '@vela/skin';
import { quietPlayback } from '@vela/skin/src/quiet-playback';
import { useScreenAwake } from '@vela/skin/src/widgets/player/wake-lock';
import { gameParentOrigin } from '../../../src/data/platform';
import { useGamePhones } from '../../../src/game/phones';
import { router } from '../../../src/router';
import { useVela } from '../../../src/vela';

const protocol = 'ether.games';
type Command = 'init' | 'pause' | 'resume' | 'captureState' | 'loadState' | 'renew' | 'quit' | 'reserveController' | 'revokeController';
type Pending = {
  id: string;
  type: Command;
  payload?: { overwrite?: boolean; slot?: number; background?: boolean };
  after?: () => void;
};

export default function Game() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <GameSurface key={id} id={id} />;
}

function GameSurface({ id }: { id: string }) {
  const { store } = useVela();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [launch, setLaunch] = useState<GameLaunch>();
  const [revision, setRevision] = useState(0);
  const [command, setCommand] = useState<string>();
  const [awaitingStart, setAwaitingStart] = useState(false);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(false);
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState<Pending>();
  const [pairing, setPairing] = useState(false);
  const { slots, clear: clearPhone, reset: resetPhones, message: phoneMessage } = useGamePhones();
  const [slot, setSlot] = useState(1);
  const sequence = useRef(0);
  const pending = useRef<Pending | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exit = useRef<(() => void) | undefined>(undefined);
  const current = useRef<GameLaunch | undefined>(undefined);
  const didInit = useRef(false);
  const nonce = useMemo(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''), [revision]);
  const pauseInBackground = useRef(false);
  const parentOrigin = gameParentOrigin();

  const clear = useCallback(() => {
    clearTimeout(timer.current);
    pending.current = undefined;
    setBusy(false);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const send = useCallback((type: Command, payload?: Pending['payload'] | GameLaunch | { muted: boolean }, after?: () => void) => {
    if (pending.current) return false;
    const id = String(++sequence.current);
    pending.current = { id, type, payload: payload as Pending['payload'], after };
    setBusy(type !== 'init');
    setCommand(JSON.stringify({ protocol, version: 1, type, nonce, id, payload }));
    timer.current = setTimeout(() => {
      clear();
      if (type === 'init') setFailed(true);
      setMessage('The game did not respond.');
      setMenu(true);
    }, type === 'init' ? 90_000 : 15_000);
    return true;
  }, [clear, nonce]);

  useEffect(() => {
    if (!canPlayGames()) {
      setFailed(true);
      setMessage('Game playback is unavailable on this device.');
      return;
    }
    if (!id) {
      setFailed(true);
      setMessage('Game unavailable.');
      return;
    }
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const start = async () => {
      const signal = controller.signal;
      try {
        // Deep links go through the same capability and title checks as the Play button.
        await store.catalogue.title(id, false, signal);
        const detail = store.getState().titles[id]?.value;
        if (detail?.title[0]?.videoRole !== 'game' || !detail.canPlay) throw new Error('Game unavailable');
        const descriptor = await store.catalogue.launchGame(id, parentOrigin, signal);
        if (signal.aborted) return;
        didInit.current = false;
        current.current = descriptor;
        setSlot(descriptor.saves.firstSlot);
        setLaunch(descriptor);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setFailed(true);
          setMessage('The game player did not open.');
        }, 20_000);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof VelaError && error.status === 503 && error.detail.code === 'preparing' && attempts++ < 30) {
          setMessage('Preparing the game player…');
          const seconds = Number(error.retryAfter) || 2;
          retry = setTimeout(start, 1000 * Math.min(10, Math.max(1, seconds)));
          return;
        }
        setFailed(true);
        setMessage('This game could not be started.');
      }
    };
    void start();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [id, parentOrigin, revision, store]);

  useScreenAwake(!!launch);
  useEffect(() => {
    if (!ready || !launch) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const plan = (descriptor: GameLaunch) => {
      timer = setTimeout(renew, Math.max(1000, Date.parse(descriptor.expiresAt) - Date.now() - 60_000));
    };
    async function renew() {
      if (pending.current) {
        timer = setTimeout(renew, 2000);
        return;
      }
      try {
        const renewed = await store.catalogue.launchGame(id, parentOrigin, controller.signal);
        if (controller.signal.aborted) return;
        if (send('renew', renewed, () => { current.current = renewed; plan(renewed); })) return;
      } catch {
        if (controller.signal.aborted) return;
      }
      timer = setTimeout(renew, 5000);
    }
    plan(current.current ?? launch);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, launch, parentOrigin, ready, send, store]);

  const receive = useCallback((raw: string) => {
    let reply;
    try { reply = JSON.parse(raw); } catch { return; }
    if (reply?.protocol !== protocol || reply.version !== 1) return;
    if (reply.type === 'hello') {
      if (!didInit.current && send('init', { muted: quietPlayback() })) didInit.current = true;
      return;
    }
    if (reply.nonce !== nonce) return;
    if (reply.type === 'menu') {
      setMenu(open => !open);
      return;
    }
    if (current.current && phoneMessage(reply.type, reply.payload, current.current)) return;
    if (reply.type === 'startRequired' && pending.current?.type === 'init') {
      clearTimeout(timer.current);
      setAwaitingStart(true);
      return;
    }
    if (reply.type === 'ready') {
      setAwaitingStart(false);
      setReady(true);
      setMessage('');
      return;
    }
    const request = pending.current;
    if (reply.type === 'error' && (request?.id === reply.id || reply.id === undefined)) {
      if (request?.id === reply.id) clear();
      if (request?.type === 'init') setFailed(true);
      if (reply.payload?.code === 'save_conflict') {
        const key = reply.payload.key;
        if (key === 'sram') setConflict(request?.type === 'quit' ? request : { id: '', type: 'pause' });
        else if (request?.type === 'captureState') setConflict(request);
        setPaused(true);
        setMessage('Another device updated this save. Your local copy is still open.');
      } else {
        setMessage(request?.type === 'loadState' ? 'Could not load this state.' : 'The game operation failed.');
      }
      setMenu(true);
      return;
    }
    if (reply.type !== 'ack' || !request || reply.id !== request.id) return;
    clear();
    if (request.type === 'pause' || request.type === 'resume') setPaused(request.type === 'pause');
    if (request.type === 'captureState') setMessage('State saved.');
    if (request.type === 'loadState') setMessage('State loaded.');
    if (request.type === 'revokeController' && request.payload?.slot) clearPhone(request.payload.slot);
    if (request.payload?.overwrite) setConflict(undefined);
    request.after?.();
  }, [clear, clearPhone, nonce, phoneMessage, send]);

  const back = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/title/[id]', params: { id } });
  }, [id]);
  const finish = useCallback((navigate: () => void) => {
    if (!launch) { navigate(); return; }
    const close = () => {
      exit.current = navigate;
      setReady(false);
      setLaunch(undefined);
    };
    if (!ready) { close(); return; }
    if (conflict) {
      setMenu(true);
      return;
    }
    if (!send('quit', undefined, close)) setMenu(true);
  }, [conflict, launch, ready, send]);
  usePreventRemove(!!launch, ({ data }) => finish(() => navigation.dispatch(data.action)));
  useEffect(() => {
    if (launch || !exit.current) return;
    const navigate = exit.current;
    exit.current = undefined;
    navigate();
  }, [launch]);
  useEffect(() => {
    if (!ready) return;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background' || state === 'inactive') {
        pauseInBackground.current = !send('pause', { background: true });
        setMenu(true);
        setPairing(false);
        resetPhones();
      }
    });
    return () => subscription.remove();
  }, [ready, resetPhones, send]);
  useEffect(() => {
    if (ready && !busy && pauseInBackground.current && send('pause', { background: true })) pauseInBackground.current = false;
  }, [busy, ready, send]);

  const retry = () => {
    clear();
    setReady(false);
    setAwaitingStart(false);
    setFailed(false);
    setMessage('');
    current.current = undefined;
    setLaunch(undefined);
    setRevision(value => value + 1);
  };
  const changeSlot = (descriptor: GameLaunch) => setSlot(value => value < descriptor.saves.lastSlot ? value + 1 : descriptor.saves.firstSlot);

  return (
    <View style={styles.root} testID="game-surface">
      {launch && !failed && (
        <VelaEmbedView game playerUrl={launch.runtime.playerUrl} page="" pageOrigin=""
          handshake="" command={command} controllerHints={JSON.stringify(launch.controller)} onMessage={receive}
          onFailure={() => { clear(); setReady(false); setAwaitingStart(false); setFailed(true); setMessage('The game player closed.'); }}
          accessibilityLabel="Game display" style={StyleSheet.absoluteFill} testID="game-display" />
      )}
      <View style={[styles.controls, { paddingTop: insets.top + 12, paddingRight: insets.right + 12 }]}>
        {ready && <Button label="Game menu" onPress={() => setMenu(open => !open)} preferred={!menu} />}
        {!ready && <Button label="Back" onPress={() => finish(back)} preferred />}
        {failed && canPlayGames() && <Button label="Retry" onPress={retry} />}
      </View>
      {((!ready && !awaitingStart) || menu) && (
        <View style={styles.panel}>
          {message ? <Text accessibilityRole="text" style={styles.text} testID="game-status">{message}</Text>
            : !ready && <Text style={styles.text} testID="game-status">Opening game…</Text>}
          {ready && launch && <>
            <Button label={paused ? 'Resume' : 'Pause'} disabled={busy} onPress={() => send(paused ? 'resume' : 'pause')} preferred />
            <Button label={`Save slot ${slot}`} disabled={busy} onPress={() => changeSlot(launch)} />
            <Button label="Save state" disabled={busy} onPress={() => send('captureState', { slot })} />
            <Button label="Load state" disabled={busy} onPress={() => send('loadState', { slot })} />
            {conflict && <Button label="Overwrite remote save" disabled={busy}
              onPress={() => send(conflict.type, { ...conflict.payload, overwrite: true }, conflict.after)} />}
            {launch.controller.players > 1 && <Button label={pairing ? 'Hide phone controllers' : 'Phone controllers'}
              onPress={() => setPairing(open => !open)} />}
            {pairing && Array.from({ length: launch.controller.players - 1 }, (_, index) => index + 2).map(player => {
              const controller = slots[player];
              return <View key={player} style={styles.controller}>
                <Text style={styles.text}>{`Player ${player}: ${controller?.joined ? 'Connected' : controller?.url ? 'Waiting' : 'Free'}`}</Text>
                {controller?.url && <GamePairingCode url={controller.url} />}
                <Button label={controller?.joined || controller?.url ? `Remove player ${player}` : `Pair player ${player}`}
                  disabled={busy} onPress={() => send(controller?.joined || controller?.url ? 'revokeController' : 'reserveController', { slot: player })} />
              </View>;
            })}
            <Button label="Quit game" disabled={busy} onPress={() => finish(back)} />
          </>}
        </View>
      )}
    </View>
  );
}

function Button({ label, onPress, preferred, disabled }: { label: string; onPress(): void; preferred?: boolean; disabled?: boolean }) {
  const [focused, setFocused] = useState(false);
  return <Pressable disabled={disabled} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    hasTVPreferredFocus={preferred} style={[styles.button, focused && styles.focused, disabled && styles.disabled]} accessibilityRole="button">
    <Text style={styles.text}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000', justifyContent: 'center', alignItems: 'center' },
  controls: { position: 'absolute', top: 0, right: 0, flexDirection: 'row', gap: 8, zIndex: 1 },
  controller: { gap: 4 },
  panel: { backgroundColor: '#17191f', borderRadius: 12, padding: 16, minWidth: 210, gap: 8 },
  button: { backgroundColor: '#262a35', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, borderWidth: 2, borderColor: 'transparent' },
  focused: { borderColor: '#fff' },
  disabled: { opacity: 0.5 },
  text: { color: '#fff', fontSize: 16 },
});
