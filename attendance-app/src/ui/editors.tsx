import { useState } from 'react';
import { FlatList, Linking, Modal, Pressable, Switch, Text, View } from 'react-native';

import { LANGUAGES, type LangCode, type UiStrings, fmt } from '../i18n';
import { type PlaceIssue, RADIUS_MAX, RADIUS_MIN, isValidWindow, parseLatLng, parseLooseNumber } from '../logic';
import type { Place, TimeWindow, WindowKind } from '../types';
import { Button, C, Chip, Field, s } from './kit';

const show = (n: number) => (typeof n === 'number' && Number.isFinite(n) ? String(n) : '');

/** 장소 문제를 화면 문구로 */
export function issueText(t: UiStrings, issue: PlaceIssue, place: string): string {
  return fmt(t[`issue_${issue}`], { place, min: RADIUS_MIN, max: RADIUS_MAX });
}

export function PlaceEditor({ place, t, issue, showIssue, onPatch, onRemove, onUseCurrent }: {
  place: Place;
  t: UiStrings;
  issue: PlaceIssue | null;
  showIssue: boolean;
  /** 바뀐 칸만 전달(최신 상태에 합쳐짐) */
  onPatch: (patch: Partial<Place>) => void;
  onRemove: () => void;
  onUseCurrent: () => Promise<{ latitude: number; longitude: number }>;
}) {
  const [lat, setLat] = useState(show(place.latitude));
  const [lng, setLng] = useState(show(place.longitude));
  const [radius, setRadius] = useState(show(place.radius));
  const [busy, setBusy] = useState(false);
  const [locateError, setLocateError] = useState(false);

  const setLatText = (text: string) => {
    // "37.12, 127.34" 처럼 붙여넣으면 위도·경도를 함께 채움
    const both = parseLatLng(text);
    if (both) {
      setLat(String(both.latitude));
      setLng(String(both.longitude));
      onPatch(both);
    } else {
      setLat(text);
      onPatch({ latitude: parseLooseNumber(text) });
    }
  };

  const setLngText = (text: string) => {
    const both = parseLatLng(text);
    if (both) {
      setLat(String(both.latitude));
      setLng(String(both.longitude));
      onPatch(both);
    } else {
      setLng(text);
      onPatch({ longitude: parseLooseNumber(text) });
    }
  };

  const useCurrent = async () => {
    setBusy(true);
    setLocateError(false);
    try {
      const c = await onUseCurrent();
      setLat(String(c.latitude));
      setLng(String(c.longitude));
      onPatch(c);
    } catch {
      setLocateError(true);
    } finally {
      setBusy(false);
    }
  };

  const bad = (field: 'lat' | 'lng' | 'radius') =>
    showIssue && (issue === field || (issue === 'noCoords' && field !== 'radius'));
  const badStyle = { borderColor: C.danger, borderWidth: 2, backgroundColor: C.dangerSoft };

  return (
    <View style={[s.item, showIssue && issue ? { borderColor: C.danger } : null]}>
      <Field label={t.placeName} value={place.name} onChangeText={(name) => onPatch({ name })} />
      <Button title={busy ? t.locating : `📍 ${t.useCurrent}`} onPress={useCurrent} disabled={busy} />
      {locateError ? <Text style={{ color: C.danger, fontSize: 13 }}>{t.locateFailed}</Text> : null}
      <View style={s.row}>
        <Field label={t.latitude} value={lat} onChangeText={setLatText} placeholder="37.123456"
          inputStyle={bad('lat') ? badStyle : undefined} />
        <Field label={t.longitude} value={lng} onChangeText={setLngText} placeholder="127.123456"
          inputStyle={bad('lng') ? badStyle : undefined} />
        <Field label={t.radius} value={radius} keyboardType="number-pad" style={{ flex: 0.7 }}
          inputStyle={bad('radius') ? badStyle : undefined}
          onChangeText={(v) => { setRadius(v); onPatch({ radius: parseLooseNumber(v) }); }} />
      </View>
      {showIssue && issue ? (
        <Text style={{ color: C.danger, fontSize: 13, fontWeight: '600' }}>{issueText(t, issue, place.name)}</Text>
      ) : (
        <Text style={s.hint}>{t.coordHint}</Text>
      )}
      <View style={[s.row, { justifyContent: 'space-between' }]}>
        {!issue ? (
          <Button title={t.openMap} variant="ghost"
            onPress={() => Linking.openURL(`https://maps.google.com/?q=${place.latitude},${place.longitude}`)} />
        ) : <View />}
        <Button title={t.remove} variant="ghost" onPress={onRemove} />
      </View>
    </View>
  );
}

export function WindowEditor({ w, t, index, showIssue, onPatch, onRemove }: {
  w: TimeWindow; t: UiStrings; index: number; showIssue: boolean;
  onPatch: (patch: Partial<TimeWindow>) => void; onRemove: () => void;
}) {
  const kinds: WindowKind[] = ['in', 'out', 'other'];
  const toggleDay = (d: number) =>
    onPatch({ days: w.days.includes(d) ? w.days.filter((x) => x !== d) : [...w.days, d].sort() });
  const invalid = showIssue && w.enabled && !isValidWindow(w);

  return (
    <View style={[s.item, !w.enabled && { opacity: 0.55 }, invalid && { borderColor: C.danger }]}>
      <View style={[s.row, { justifyContent: 'space-between', alignItems: 'center' }]}>
        <View style={s.row}>
          {kinds.map((k) => (
            <Chip key={k} small label={t[`kind_${k}`]} selected={w.kind === k} onPress={() => onPatch({ kind: k })} />
          ))}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ color: C.sub, fontSize: 13 }}>{t.enabled}</Text>
          <Switch value={w.enabled} onValueChange={(enabled) => onPatch({ enabled })} trackColor={{ true: C.primary }} />
        </View>
      </View>
      <View style={s.row}>
        <Field label={t.startTime} value={w.start} placeholder="07:30" keyboardType="numbers-and-punctuation"
          maxLength={5} onChangeText={(start) => onPatch({ start })} />
        <Text style={{ paddingBottom: 12, color: C.sub }}>~</Text>
        <Field label={t.endTime} value={w.end} placeholder="09:00" keyboardType="numbers-and-punctuation"
          maxLength={5} onChangeText={(end) => onPatch({ end })} />
      </View>
      <View style={[s.row, { gap: 6 }]}>
        {t.days.map((label, d) => (
          <Chip key={d} small label={label} selected={w.days.includes(d)} onPress={() => toggleDay(d)} />
        ))}
      </View>
      {invalid ? (
        <Text style={{ color: C.danger, fontSize: 13, fontWeight: '600' }}>{fmt(t.invalidTime, { n: index + 1 })}</Text>
      ) : null}
      <View style={{ alignItems: 'flex-end' }}>
        <Button title={t.remove} variant="ghost" onPress={onRemove} />
      </View>
    </View>
  );
}

/** 언어 드롭다운: 누르면 목록 창이 열림 */
export function LanguagePicker({ value, t, onChange }: {
  value: LangCode; t: UiStrings; onChange: (code: LangCode) => void;
}) {
  const [open, setOpen] = useState(false);
  const cur = LANGUAGES.find((l) => l.code === value) ?? LANGUAGES[0];
  const label = (l: (typeof LANGUAGES)[number]) => (l.code === 'ko' ? l.native : `${l.native} (${l.korean})`);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        style={({ pressed }) => [s.input, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 14 }, pressed && { opacity: 0.7 }]}
      >
        <Text style={{ fontSize: 16, color: C.text, fontWeight: '600' }}>{label(cur)}</Text>
        <Text style={{ fontSize: 14, color: C.sub }}>▼</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 24 }} onPress={() => setOpen(false)}>
          <Pressable style={{ backgroundColor: C.card, borderRadius: 16, maxHeight: '80%', overflow: 'hidden' }} onPress={() => undefined}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: C.text, padding: 16, borderBottomWidth: 1, borderColor: C.line }}>
              {t.selectLanguage}
            </Text>
            <FlatList
              data={LANGUAGES}
              keyExtractor={(l) => l.code}
              renderItem={({ item }) => {
                const selected = item.code === value;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => { onChange(item.code); setOpen(false); }}
                    style={({ pressed }) => [
                      { paddingVertical: 14, paddingHorizontal: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
                      selected && { backgroundColor: C.primarySoft },
                      pressed && { opacity: 0.6 },
                    ]}
                  >
                    <Text style={{ fontSize: 16, color: C.text, fontWeight: selected ? '700' : '400' }}>{label(item)}</Text>
                    {selected ? <Text style={{ color: C.primary, fontSize: 16, fontWeight: '700' }}>✓</Text> : null}
                  </Pressable>
                );
              }}
            />
            <View style={{ padding: 12, borderTopWidth: 1, borderColor: C.line }}>
              <Button title={t.close} variant="outline" onPress={() => setOpen(false)} />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}
