import { useLocalSearchParams, useNavigation, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { VelaError, type ClientLaunch, type ClientLaunchAction } from '@vela/core';
import { canLaunchPluginApp, canListenForCompanions, VelaEmbedView } from '@vela/player';
import { CompanionPairingCode } from '@vela/skin';
import { quietPlayback } from '@vela/skin/src/quiet-playback';
import { useScreenAwake } from '@vela/skin/src/widgets/player/wake-lock';
import { clientLaunchParentOrigin } from '../../../src/data/platform';
import { readCompanionBundle, useCompanions } from '../../../src/interactive/companions';
import { router } from '../../../src/router';
import { useVela } from '../../../src/vela';

const protocol = 'ether.clientLaunch';
type Command = 'init' | 'pause' | 'resume' | 'invoke' | 'renew' | 'quit' | 'reserveController' | 'revokeController';
type Pending = {
  id: string;
  type: Command;
  payload?: { actionId?: string; value?: number; confirmationToken?: string; slot?: number; background?: boolean };
  after?: () => void;
};

export default function PluginApp() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <InteractiveAppSurface key={id} id={id} />;
}

function InteractiveAppSurface({ id }: { id: string }) {
  const { store } = useVela();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [launch, setLaunch] = useState<ClientLaunch>();
  const [revision, setRevision] = useState(0);
  const [command, setCommand] = useState<string>();
  const [awaitingStart, setAwaitingStart] = useState(false);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(false);
  const [menu, setMenu] = useState(false);
  const [suspended, setSuspended] = useState(AppState.currentState === 'background' || AppState.currentState === 'inactive');
  const visibilityState = useRef(suspended);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [confirmation, setConfirmation] = useState<{ request: Pending; label: string; token: string }>();
  const [pairing, setPairing] = useState(false);
  const { slots, clear: clearCompanion, reset: resetCompanions, message: companionMessage } = useCompanions();
  const [parameters, setParameters] = useState<Record<string, number>>({});
  const [companionBundle, setCompanionBundle] = useState<string>();
  const [loadingCompanion, setLoadingCompanion] = useState(false);
  useEffect(() => {
    if (!pairing || !launch?.companion || !canListenForCompanions()) return;
    const request = new AbortController();
    setLoadingCompanion(true);
    void readCompanionBundle(current.current?.companion ?? launch.companion, request.signal).then(bundle => { if (!request.signal.aborted) setCompanionBundle(bundle); }, () => {
      if (!request.signal.aborted) setCompanionBundle(undefined);
    }).finally(() => { if (!request.signal.aborted) setLoadingCompanion(false); });
    return () => { request.abort(); setLoadingCompanion(false); };
  }, [launch, pairing]);
  const sequence = useRef(0);
  const pending = useRef<Pending | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exit = useRef<(() => void) | undefined>(undefined);
  const current = useRef<ClientLaunch | undefined>(undefined);
  const didInit = useRef(false);
  const nonce = useMemo(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''), [revision]);
  const pauseInBackground = useRef(false);
  const parentOrigin = clientLaunchParentOrigin();

  const clear = useCallback(() => {
    clearTimeout(timer.current);
    pending.current = undefined;
    setBusy(false);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const send = useCallback((type: Command, payload?: unknown, after?: () => void) => {
    if (pending.current) return false;
    const id = String(++sequence.current);
    pending.current = { id, type, payload: payload as Pending['payload'], after };
    setBusy(type !== 'init');
    setCommand(JSON.stringify({ protocol, version: 1, type, nonce, id, payload }));
    timer.current = setTimeout(() => {
      clear();
      if (type === 'init') setFailed(true);
      setMessage('The app did not respond.');
      setMenu(true);
    }, type === 'init' ? 90_000 : 15_000);
    return true;
  }, [clear, nonce]);

  useEffect(() => {
    if (!canLaunchPluginApp()) {
      setFailed(true);
      setMessage('Interactive apps are unavailable on this device.');
      return;
    }
    if (!id) {
      setFailed(true);
      setMessage('App unavailable.');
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
        if (detail?.playTarget !== `${id}|app` || !detail.canPlay) throw new Error('App unavailable');
        const descriptor = await store.catalogue.launchClientApp(id, parentOrigin, signal);
        if (signal.aborted) return;
        didInit.current = false;
        current.current = descriptor;
        setParameters({});
        setCompanionBundle(undefined);
        setLaunch(descriptor);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setFailed(true);
          setMessage('The app player did not open.');
        }, 20_000);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof VelaError && error.status === 503 && error.detail.code === 'preparing' && attempts++ < 30) {
          setMessage('Preparing the app…');
          const seconds = Number(error.retryAfter) || 2;
          retry = setTimeout(start, 1000 * Math.min(10, Math.max(1, seconds)));
          return;
        }
        setFailed(true);
        setMessage('This app could not be started.');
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
    const plan = (descriptor: ClientLaunch) => {
      timer = setTimeout(renew, Math.max(1000, Date.parse(descriptor.expiresAt) - Date.now() - 60_000));
    };
    async function renew() {
      if (pending.current) {
        timer = setTimeout(renew, 2000);
        return;
      }
      try {
        const renewed = await store.catalogue.launchClientApp(id, parentOrigin, controller.signal);
        if (controller.signal.aborted) return;
        if (send('renew', renewed.payload, () => { current.current = renewed; plan(renewed); })) return;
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
    if (current.current && companionMessage(reply.type, reply.payload, current.current)) return;
    if (reply.type === 'startRequired' && pending.current?.type === 'init') {
      clearTimeout(timer.current);
      setAwaitingStart(true);
      return;
    }
    if (reply.type === 'ready') {
      if (visibilityState.current) pauseInBackground.current = true;
      setAwaitingStart(false);
      setReady(true);
      setMessage('');
      return;
    }
    const request = pending.current;
    if (reply.type === 'error' && (request?.id === reply.id || reply.id === undefined)) {
      if (request?.id === reply.id) clear();
      if (request?.type === 'init') setFailed(true);
      const option = reply.payload?.confirmation;
      if (request && request.id === reply.id && typeof option?.label === 'string' && option.label.length <= 160 &&
          typeof option.token === 'string' && option.token.length > 0 && option.token.length <= 512) {
        setConfirmation({ request, label: option.label, token: option.token });
      }
      setMessage(typeof reply.payload?.message === 'string' ? reply.payload.message.slice(0, 400) : 'The operation failed.');
      setMenu(true);
      return;
    }
    if (reply.type !== 'ack' || !request || reply.id !== request.id) return;
    clear();
    if (request.type === 'pause' || request.type === 'resume') setPaused(request.type === 'pause');
    if (request.type === 'invoke') {
      const action = current.current?.menuActions?.find(item => item.id === request.payload?.actionId);
      setMessage(action?.successLabel ?? '');
    }
    if (request.type === 'revokeController' && request.payload?.slot) clearCompanion(request.payload.slot);
    if (request.payload?.confirmationToken) setConfirmation(undefined);
    request.after?.();
  }, [clear, clearCompanion, nonce, companionMessage, send]);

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
    if (confirmation) {
      setMenu(true);
      return;
    }
    if (!send('quit', undefined, close)) setMenu(true);
  }, [confirmation, launch, ready, send]);
  usePreventRemove(!!launch, ({ data }) => {
    if (ready && !menu) { setMenu(true); return; }
    finish(() => navigation.dispatch(data.action));
  });
  useEffect(() => {
    if (launch || !exit.current) return;
    const navigate = exit.current;
    exit.current = undefined;
    navigate();
  }, [launch]);
  useEffect(() => {
    const visibility = (hidden: boolean) => {
      if (visibilityState.current === hidden) return;
      visibilityState.current = hidden;
      setSuspended(hidden);
      if (hidden && ready) {
        pauseInBackground.current = !send('pause', { background: true });
        setMenu(true);
        setPairing(false);
        resetCompanions();
      }
    };
    const subscription = AppState.addEventListener('change', state => visibility(state === 'background' || state === 'inactive'));
    const browserVisibility = () => visibility(document.hidden);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', browserVisibility);
    return () => {
      subscription.remove();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', browserVisibility);
    };
  }, [ready, resetCompanions, send]);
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
    setConfirmation(undefined);
    setCompanionBundle(undefined);
    setRevision(value => value + 1);
  };
  const actions = launch?.menuActions ?? [];
  const parameterKey = (parameter: NonNullable<ClientLaunchAction['parameter']>) =>
    JSON.stringify([parameter.label, parameter.min, parameter.max, parameter.default]);
  const actionParameters = new Map(actions.flatMap(action => action.parameter ? [[parameterKey(action.parameter), action.parameter] as const] : []));
  const companion = launch?.companion;

  return (
    <View style={styles.root} testID="interactive-surface">
      {launch && !failed && (
        <VelaEmbedView interactive playerUrl={launch.playerUrl} page="" pageOrigin=""
          handshake="" command={command} companionBundle={companionBundle} onMessage={receive}
          inputActive={ready && !paused && !menu && !suspended} suspended={suspended}
          onMenuRequest={() => { if (ready) setMenu(open => !open); }}
          onFailure={() => { clear(); setReady(false); setAwaitingStart(false); setFailed(true); setMessage('The app player closed.'); }}
          accessibilityLabel="Interactive app" style={StyleSheet.absoluteFill} testID="interactive-display" />
      )}
      <View style={[styles.controls, { paddingTop: insets.top + 12, paddingRight: insets.right + 12 }]}>
        {ready && <Button label="App menu" onPress={() => setMenu(open => !open)} preferred={!menu} />}
        {!ready && <Button label="Back" onPress={() => finish(back)} preferred />}
        {failed && canLaunchPluginApp() && <Button label="Retry" onPress={retry} />}
      </View>
      {((!ready && !awaitingStart) || menu) && (
        <View style={styles.panel}>
          {message ? <Text accessibilityRole="text" style={styles.text} testID="interactive-status">{message}</Text>
            : !ready && <Text style={styles.text} testID="interactive-status">Opening app…</Text>}
          {ready && launch && <>
            <Button label={paused ? 'Resume' : 'Pause'} disabled={busy} onPress={() => send(paused ? 'resume' : 'pause')} preferred />
            {[...actionParameters].map(([key, parameter]) => {
              const value = parameters[key] ?? parameter.default;
              return <Button key={key} label={`${parameter.label} ${value}`} disabled={busy}
                onPress={() => setParameters(previous => ({ ...previous, [key]: value < parameter.max ? value + 1 : parameter.min }))} />;
            })}
            {actions.map(action => <Button key={action.id} label={action.label} disabled={busy}
              onPress={() => send('invoke', { actionId: action.id, value: action.parameter
                ? parameters[parameterKey(action.parameter)] ?? action.parameter.default : undefined })} />)}
            {confirmation && <Button label={confirmation.label} disabled={busy}
              onPress={() => send(confirmation.request.type, { ...confirmation.request.payload, confirmationToken: confirmation.token }, confirmation.request.after)} />}
            {companion && <Button label={pairing ? 'Hide companions' : 'Companions'}
              onPress={() => setPairing(open => !open)} />}
            {pairing && companion && Array.from({ length: companion.lastSlot - companion.firstSlot + 1 }, (_, index) => companion.firstSlot + index).map(player => {
              const controller = slots[player];
              return <View key={player} style={styles.controller}>
                <Text style={styles.text}>{`Companion ${player}: ${controller?.joined ? 'Connected' : controller?.url ? 'Waiting' : 'Free'}`}</Text>
                {controller?.url && <CompanionPairingCode url={controller.url} />}
                <Button label={controller?.joined || controller?.url ? `Remove companion ${player}` : `Pair companion ${player}`}
                  disabled={busy || loadingCompanion} onPress={() => send(controller?.joined || controller?.url ? 'revokeController' : 'reserveController', { slot: player })} />
              </View>;
            })}
            <Button label="Quit app" disabled={busy} onPress={() => finish(back)} />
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
