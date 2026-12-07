import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { NOTIFY, UI, fmt, type UiStrings } from './src/i18n';
import { isValidWindow, newId, placeIssue } from './src/logic';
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
import type { Place, RuntimeState, Settings, TimeWindow } from './src/types';
import { LanguagePicker, PlaceEditor, WindowEditor, issueText } from './src/ui/editors';
import { Button, C, Chip, Section, s } from './src/ui/kit';

type Msg = { text: string; kind: 'ok' | 'err'; openSettings?: boolean };

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
    </SafeAreaProvider>
  );
}

/** 설정 검사: 문제가 있으면 무엇이 문제인지 구체적인 문구를 돌려줌 */
function validate(d: Settings, t: UiStrings): string | null {
  if (d.places.length === 0) return t.needPlace;
  for (const p of d.places) {
    const issue = placeIssue(p);
    if (issue) return issueText(t, issue, p.name || '?');
  }
  if (!d.windows.some((w) => w.enabled)) return t.needWindow;
  const bad = d.windows.findIndex((w) => w.enabled && !isValidWindow(w));
  if (bad >= 0) return fmt(t.invalidTime, { n: bad + 1 });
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
  const [showIssues, setShowIssues] = useState(false);
  // 휴대폰 하단 내비게이션 바(제스처 바) 높이만큼 여백을 줌
  const insets = useSafeAreaInsets();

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
        setMsg(resultMessage(r, UI[st.language]));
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
    const app = AppState.addEventListener('change', (st) => st === 'active' && refreshState());
    const timer = setInterval(refreshState, 15000);
    return () => {
      sub.remove();
      app.remove();
      clearInterval(timer);
    };
  }, [refreshState]);

  const dirty = useMemo(() => JSON.stringify(saved) !== JSON.stringify(draft), [saved, draft]);

  if (!draft || !saved) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={C.primary} />
      </View>
    );
  }

  const t = UI[draft.language];
  const n = NOTIFY[draft.language];
  const pending = pendingInstances(state);
  const lc = state.lastCheck;

  // 항상 "최신 상태"에 합쳐서 바꿈(위치 확인처럼 기다리는 동안 다른 입력이 사라지지 않게)
  // 입력을 고치면 이전 안내 문구는 지움(칸별 빨간 표시는 계속 보임)
  const edit = (fn: (d: Settings) => Settings) => {
    setMsg(null);
    setDraft((d) => (d ? fn(d) : d));
  };
  const patchSettings = (patch: Partial<Settings>) => edit((d) => ({ ...d, ...patch }));
  const patchPlace = (id: string, patch: Partial<Place>) =>
    edit((d) => ({ ...d, places: d.places.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  const patchWindow = (id: string, patch: Partial<TimeWindow>) =>
    edit((d) => ({ ...d, windows: d.windows.map((w) => (w.id === id ? { ...w, ...patch } : w)) }));

  const persist = async (next: Settings): Promise<boolean> => {
    const nt = UI[next.language];
    if (next.monitoring) {
      const err = validate(next, nt);
      if (err) {
        setShowIssues(true);
        setMsg({ text: err, kind: 'err' });
        Alert.alert(nt.appTitle, err);
        return false;
      }
    }
    setBusy(true);
    try {
      await saveSettings(next);
      await setupNotifications(next).catch(() => undefined);
      const r = await syncMonitoring(next);
      const m = resultMessage(r, nt);
      if (m) {
        // 시작 실패 시 꺼짐 상태로 되돌림
        const off = { ...next, monitoring: false };
        await saveSettings(off);
        await syncMonitoring(off);
        setSaved(off);
        setDraft(off);
        setMsg(m);
        Alert.alert(nt.appTitle, m.text);
        return false;
      }
      setSaved(next);
      setDraft(next);
      setShowIssues(false);
      setMsg({ text: nt.saved, kind: 'ok' });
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
    } catch (e) {
      if (String(e).includes('fg')) setMsg({ text: t.permFgDenied, kind: 'err', openSettings: true });
      throw e;
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }} edges={['top', 'left', 'right']}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 16, paddingBottom: dirty ? 24 : 24 + insets.bottom }}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={{ fontSize: 24, fontWeight: '800', color: C.text }}>{t.appTitle}</Text>
          <Text style={[s.hint, { marginBottom: 14, marginTop: 4 }]}>{t.subtitle}</Text>

          {/* 인식 확인 대기: 울리고 있는 알림을 멈추는 큰 버튼 */}
          {pending.length > 0 ? (
            <View style={[s.section, { backgroundColor: C.warnSoft, borderWidth: 2, borderColor: C.warn }]}>
              <Text style={{ fontSize: 20, fontWeight: '800', color: C.text }}>🔔 {n.ask}</Text>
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

          {/* 언어(화면 + 알림) */}
          <Section title={`🌐 ${t.language}`} hint={t.languageHint}>
            <LanguagePicker value={draft.language} t={t} onChange={(language) => patchSettings({ language })} />
            <View style={[s.item, { backgroundColor: '#FAFCFB' }]}>
              <Text style={{ fontWeight: '700', color: C.text }}>{n.title}</Text>
              <Text style={{ color: C.text }}>{n.in.replace('{place}', draft.places[0]?.name || t.defaultPlace)}</Text>
            </View>
          </Section>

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

          {/* 장소 */}
          <Section title={t.places}>
            {draft.places.map((p) => (
              <PlaceEditor key={p.id} place={p} t={t} issue={placeIssue(p)} showIssue={showIssues}
                onUseCurrent={useCurrent}
                onPatch={(patch) => patchPlace(p.id, patch)}
                onRemove={() => edit((d) => ({ ...d, places: d.places.filter((x) => x.id !== p.id) }))} />
            ))}
            <Button variant="outline" title={t.addPlace}
              onPress={() => edit((d) => ({
                ...d,
                places: [...d.places, {
                  id: newId(),
                  name: d.places.length ? `${t.defaultPlace} ${d.places.length + 1}` : t.defaultPlace,
                  latitude: NaN, longitude: NaN, radius: 150,
                }],
              }))} />
          </Section>

          {/* 시간 범위 */}
          <Section title={t.windows} hint={t.windowsHint}>
            {draft.windows.map((w, idx) => (
              <WindowEditor key={w.id} w={w} t={t} index={idx} showIssue={showIssues}
                onPatch={(patch) => patchWindow(w.id, patch)}
                onRemove={() => edit((d) => ({ ...d, windows: d.windows.filter((x) => x.id !== w.id) }))} />
            ))}
            <Button variant="outline" title={t.addWindow}
              onPress={() => edit((d) => ({
                ...d,
                windows: [...d.windows, { id: newId(), kind: 'other', start: '12:00', end: '13:00', days: [1, 2, 3, 4, 5], enabled: true }],
              }))} />
          </Section>

          {/* 계속 울림 간격 */}
          <Section title={`🔔 ${t.repeat}`} hint={fmt(t.repeatHint, { n: draft.repeatMinutes, done: n.done })}>
            <View style={[s.row, { gap: 6 }]}>
              {[1, 2, 3, 5].map((m) => (
                <Chip key={m} small selected={draft.repeatMinutes === m}
                  label={fmt(t.repeatEvery, { n: m })} onPress={() => patchSettings({ repeatMinutes: m })} />
              ))}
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

        {/* 저장 바: 내용 위에 겹치지 않도록 스크롤 영역 아래에 따로 자리 잡음 */}
        {dirty ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom: 12 + insets.bottom,
              backgroundColor: C.card,
              borderTopWidth: 1,
              borderColor: C.line,
              elevation: 8,
              shadowColor: '#000',
              shadowOpacity: 0.08,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: -2 },
            }}
          >
            <Text style={[s.hint, { flex: 1 }]}>{t.unsaved}</Text>
            <View style={{ minWidth: 120 }}>
              <Button title={t.save} onPress={() => persist(draft)} disabled={busy} />
            </View>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
