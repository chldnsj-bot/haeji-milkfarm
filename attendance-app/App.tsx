import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { LANGUAGES, NOTIFY, UI, fmt, type UiStrings } from './src/i18n';
import { isValidWindow, newId } from './src/logic';
import {
  ACK_ACTION,
  acknowledge,
  checkNow,
  getCurrentCoords,
  pendingInstances,
  sendTestNotification,
  setupNotifications,
  syncMonitoring,
  type StartResult,
} from './src/monitor';
import { loadSettings, loadState, saveSettings } from './src/storage';
import type { RuntimeState, Settings } from './src/types';
import { PlaceEditor, WindowEditor } from './src/ui/editors';
import { Button, C, Chip, Section, s } from './src/ui/kit';

type Msg = { text: string; kind: 'ok' | 'err'; openSettings?: boolean };

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

function validate(d: Settings, t: UiStrings): string | null {
  if (d.places.length === 0) return t.needPlace;
  for (const p of d.places) {
    if (
      !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude) ||
      Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180 ||
      !Number.isFinite(p.radius) || p.radius < 30 || p.radius > 5000
    ) return t.invalidPlace;
  }
  if (!d.windows.some((w) => w.enabled)) return t.needWindow;
  if (d.windows.some((w) => w.enabled && !isValidWindow(w))) return t.invalidTime;
  return null;
}

function resultMessage(r: StartResult, t: UiStrings): Msg | null {
  if (r.ok) return null;
  switch (r.reason) {
    case 'notif': return { text: t.permNotifDenied, kind: 'err', openSettings: true };
    case 'fg': return { text: t.permFgDenied, kind: 'err', openSettings: true };
    case 'bg': return { text: t.permBgDenied, kind: 'err', openSettings: true };
    case 'noPlace': return { text: t.needPlace, kind: 'err' };
    case 'noWindow': return { text: t.needWindow, kind: 'err' };
    default: return { text: r.message ?? 'Error', kind: 'err' };
  }
}

function fmtTime(ms: number) {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function Main() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [state, setState] = useState<RuntimeState>({ instances: {}, log: [] });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg | null>(null);

  const refreshState = useCallback(async () => setState(await loadState()), []);

  // 최초 실행: 설정 불러오기 + (재부팅 등으로 멈췄을 수 있는) 감시 재등록
  useEffect(() => {
    (async () => {
      const st = await loadSettings();
      setSaved(st);
      setDraft(st);
      await refreshState();
      if (st.monitoring) {
        const r = await syncMonitoring(st);
        setMsg(resultMessage(r, UI[st.uiLanguage]));
      }
      // 앱이 꺼진 상태에서 알림의 "인식 완료" 버튼으로 열렸을 때
      const last = await Notifications.getLastNotificationResponseAsync();
      if (last?.actionIdentifier === ACK_ACTION) {
        const key = last.notification.request.content.data?.key;
        await acknowledge(typeof key === 'string' && key !== 'test' ? key : undefined);
        await Notifications.clearLastNotificationResponseAsync();
        await refreshState();
      }
    })();
  }, [refreshState]);

  // 알림 버튼 응답 + 화면 복귀 시/주기적으로 상태 갱신
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener(async (res) => {
      if (res.actionIdentifier === ACK_ACTION) {
        const key = res.notification.request.content.data?.key;
        await acknowledge(typeof key === 'string' && key !== 'test' ? key : undefined);
      }
      await refreshState();
    });
    const app = AppState.addEventListener('change', (s) => s === 'active' && refreshState());
    const timer = setInterval(refreshState, 15000);
    return () => {
      sub.remove();
      app.remove();
      clearInterval(timer);
    };
  }, [refreshState]);

  const t = UI[draft?.uiLanguage ?? 'ko'];
  const dirty = useMemo(() => JSON.stringify(saved) !== JSON.stringify(draft), [saved, draft]);
  const pending = pendingInstances(state);

  if (!draft || !saved) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={C.primary} />
      </View>
    );
  }

  const update = (patch: Partial<Settings>) => setDraft({ ...draft, ...patch });

  const persist = async (next: Settings): Promise<boolean> => {
    if (next.monitoring) {
      const err = validate(next, t);
      if (err) {
        setMsg({ text: err, kind: 'err' });
        return false;
      }
    }
    setBusy(true);
    try {
      await saveSettings(next);
      await setupNotifications(next).catch(() => undefined);
      const r = await syncMonitoring(next);
      const m = resultMessage(r, UI[next.uiLanguage]);
      if (m) {
        // 시작 실패 시 꺼짐 상태로 되돌림
        const off = { ...next, monitoring: false };
        await saveSettings(off);
        await syncMonitoring(off);
        setSaved(off);
        setDraft(off);
        setMsg(m);
        return false;
      }
      setSaved(next);
      setDraft(next);
      setMsg({ text: UI[next.uiLanguage].saved, kind: 'ok' });
      return true;
    } finally {
      setBusy(false);
      refreshState();
    }
  };

  const toggleMonitoring = () => persist({ ...draft, monitoring: !draft.monitoring });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setMsg(null);
    } catch (e) {
      const m = String(e);
      setMsg({
        text: m.includes('notif') ? t.permNotifDenied : m.includes('fg') ? t.permFgDenied : m,
        kind: 'err',
        openSettings: m.includes('notif') || m.includes('fg'),
      });
    } finally {
      setBusy(false);
      refreshState();
    }
  };

  const useCurrent = async () => {
    try {
      return await getCurrentCoords();
    } catch {
      setMsg({ text: t.permFgDenied, kind: 'err', openSettings: true });
      return null;
    }
  };

  const n = NOTIFY[draft.language];
  const lc = state.lastCheck;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }} edges={['top', 'left', 'right']}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 120 }} keyboardShouldPersistTaps="handled">
          <Text style={{ fontSize: 24, fontWeight: '800', color: C.text }}>{t.appTitle}</Text>
          <Text style={[s.hint, { marginBottom: 14, marginTop: 4 }]}>{t.subtitle}</Text>

          {/* 근무자용: 인식 확인 대기 카드(알림 언어로 표시) */}
          {pending.length > 0 ? (
            <View style={[s.section, { backgroundColor: C.warnSoft, borderWidth: 1.5, borderColor: C.warn }]}>
              <Text style={{ fontSize: 20, fontWeight: '800', color: C.text }}>{n.ask}</Text>
              {pending.map(([k, i]) => (
                <Text key={k} style={{ fontSize: 15, color: C.text }}>
                  • {n[i.kind].replace('{place}', i.placeName)}
                </Text>
              ))}
              <Button big title={`✓ ${n.done}`} onPress={() => run(() => acknowledge())} disabled={busy} />
            </View>
          ) : null}

          {msg ? (
            <View style={[s.section, { backgroundColor: msg.kind === 'ok' ? C.primarySoft : C.dangerSoft, paddingVertical: 12 }]}>
              <Text style={{ color: msg.kind === 'ok' ? C.primary : C.danger, fontWeight: '600' }}>{msg.text}</Text>
              {msg.openSettings ? <Button title={t.openSettings} variant="outline" onPress={() => Linking.openSettings()} /> : null}
            </View>
          ) : null}

          {/* 상태 */}
          <Section
            title={t.status}
            right={
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: saved.monitoring ? C.primary : '#B0BAB5' }} />
                <Text style={{ fontWeight: '700', color: saved.monitoring ? C.primary : C.sub }}>
                  {saved.monitoring ? t.monitoringOn : t.monitoringOff}
                </Text>
              </View>
            }
          >
            <Text style={s.hint}>
              {t.lastCheck}:{' '}
              {lc
                ? `${fmtTime(lc.at)} · ${lc.inside ? t.inside : t.outside}` +
                  (lc.nearestPlace && lc.distance != null ? ` · ${fmt(t.distanceTo, { place: lc.nearestPlace, m: lc.distance })}` : '')
                : t.never}
            </Text>
            <Button big variant={saved.monitoring ? 'danger' : 'primary'} title={saved.monitoring ? t.stop : t.start}
              onPress={toggleMonitoring} disabled={busy} />
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Button variant="outline" title={t.checkNow} onPress={() => run(checkNow)} disabled={busy || !saved.monitoring} />
              </View>
              <View style={{ flex: 1 }}>
                <Button variant="outline" title={t.testNotify} onPress={() => run(() => sendTestNotification(draft))} disabled={busy} />
              </View>
            </View>
          </Section>

          {/* 알림 언어 */}
          <Section title={t.language} hint={t.languageHint}>
            <View style={[s.row, { gap: 6 }]}>
              {LANGUAGES.map((l) => (
                <Chip key={l.code} small selected={draft.language === l.code}
                  label={l.code === 'ko' ? l.native : `${l.native} · ${draft.uiLanguage === 'ko' ? l.korean : l.code.toUpperCase()}`}
                  onPress={() => update({ language: l.code })} />
              ))}
            </View>
            <View style={[s.item, { backgroundColor: '#FAFCFB' }]}>
              <Text style={{ fontWeight: '700', color: C.text }}>{n.title}</Text>
              <Text style={{ color: C.text }}>{n.in.replace('{place}', draft.places[0]?.name || 'OO')}</Text>
            </View>
          </Section>

          {/* 장소 */}
          <Section title={t.places}>
            {draft.places.map((p, idx) => (
              <PlaceEditor key={p.id} place={p} t={t} onUseCurrent={useCurrent}
                onChange={(np) => update({ places: draft.places.map((x, i) => (i === idx ? np : x)) })}
                onRemove={() => update({ places: draft.places.filter((_, i) => i !== idx) })} />
            ))}
            <Button variant="outline" title={t.addPlace}
              onPress={() => update({
                places: [...draft.places, {
                  id: newId(), name: draft.places.length ? `${t.places} ${draft.places.length + 1}` : (draft.uiLanguage === 'ko' ? '농장' : 'Farm'),
                  latitude: NaN, longitude: NaN, radius: 150,
                }],
              })} />
          </Section>

          {/* 시간 범위 */}
          <Section title={t.windows} hint={t.windowsHint}>
            {draft.windows.map((w, idx) => (
              <WindowEditor key={w.id} w={w} t={t}
                onChange={(nw) => update({ windows: draft.windows.map((x, i) => (i === idx ? nw : x)) })}
                onRemove={() => update({ windows: draft.windows.filter((_, i) => i !== idx) })} />
            ))}
            <Button variant="outline" title={t.addWindow}
              onPress={() => update({
                windows: [...draft.windows, { id: newId(), kind: 'other', start: '12:00', end: '13:00', days: [1, 2, 3, 4, 5], enabled: true }],
              })} />
          </Section>

          {/* 다시 알림 */}
          <Section title={t.repeat} hint={t.repeatHint}>
            <View style={[s.row, { gap: 6 }]}>
              {[0, 3, 5, 10, 15].map((m) => (
                <Chip key={m} small selected={draft.repeatMinutes === m}
                  label={m === 0 ? t.repeatOff : fmt(t.repeatEvery, { n: m })} onPress={() => update({ repeatMinutes: m })} />
              ))}
            </View>
            {draft.repeatMinutes > 0 ? (
              <View style={[s.row, { gap: 6, alignItems: 'center' }]}>
                <Text style={s.hint}>{t.maxRepeats}</Text>
                {[1, 2, 3, 5].map((m) => (
                  <Chip key={m} small selected={draft.maxRepeats === m} label={String(m)} onPress={() => update({ maxRepeats: m })} />
                ))}
              </View>
            ) : null}
          </Section>

          {/* 설정 화면 언어 */}
          <Section title={t.uiLanguage}>
            <View style={s.row}>
              <Chip label="한국어" selected={draft.uiLanguage === 'ko'} onPress={() => update({ uiLanguage: 'ko' })} />
              <Chip label="English" selected={draft.uiLanguage === 'en'} onPress={() => update({ uiLanguage: 'en' })} />
            </View>
          </Section>

          {/* 안내 */}
          <Section title={t.tipsTitle}>
            {t.tips.map((tip) => (
              <Text key={tip} style={s.hint}>• {tip}</Text>
            ))}
          </Section>

          {/* 기록 */}
          <Section title={t.log}>
            {state.log.length === 0 ? <Text style={s.hint}>{t.noLog}</Text> : null}
            {state.log.slice(0, 20).map((l, i) => (
              <Text key={`${l.at}-${i}`} style={{ fontSize: 13, color: l.type === 'error' ? C.danger : C.text }}>
                {fmtTime(l.at)}  [{t[`log_${l.type}`]}]  {l.message
                  .replace('(in)', `(${t.kind_in})`).replace('(out)', `(${t.kind_out})`).replace('(other)', `(${t.kind_other})`)}
              </Text>
            ))}
          </Section>
        </ScrollView>

        {dirty ? (
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, backgroundColor: 'rgba(243,246,244,0.96)', borderTopWidth: 1, borderColor: C.line }}>
            <Text style={[s.hint, { marginBottom: 8, textAlign: 'center' }]}>{t.unsaved}</Text>
            <Button big title={t.save} onPress={() => persist(draft)} disabled={busy} />
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
