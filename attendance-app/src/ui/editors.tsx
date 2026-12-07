import { useState } from 'react';
import { Linking, Switch, Text, View } from 'react-native';

import type { UiStrings } from '../i18n';
import { parseLatLng } from '../logic';
import type { Place, TimeWindow, WindowKind } from '../types';
import { Button, C, Chip, Field, s } from './kit';

const num = (t: string) => (t.trim() === '' ? NaN : Number(t.trim()));

export function PlaceEditor({ place, t, onChange, onRemove, onUseCurrent }: {
  place: Place;
  t: UiStrings;
  onChange: (p: Place) => void;
  onRemove: () => void;
  onUseCurrent: () => Promise<{ latitude: number; longitude: number } | null>;
}) {
  const [lat, setLat] = useState(Number.isFinite(place.latitude) ? String(place.latitude) : '');
  const [lng, setLng] = useState(Number.isFinite(place.longitude) ? String(place.longitude) : '');
  const [radius, setRadius] = useState(String(place.radius));
  const [busy, setBusy] = useState(false);

  const setLatText = (text: string) => {
    // "37.12, 127.34" 처럼 붙여넣으면 위도·경도를 함께 채움
    const both = text.includes(',') ? parseLatLng(text) : null;
    if (both) {
      setLat(String(both.latitude));
      setLng(String(both.longitude));
      onChange({ ...place, ...both });
    } else {
      setLat(text);
      onChange({ ...place, latitude: num(text) });
    }
  };

  const useCurrent = async () => {
    setBusy(true);
    try {
      const c = await onUseCurrent();
      if (c) {
        const latitude = Number(c.latitude.toFixed(6));
        const longitude = Number(c.longitude.toFixed(6));
        setLat(String(latitude));
        setLng(String(longitude));
        onChange({ ...place, latitude, longitude });
      }
    } finally {
      setBusy(false);
    }
  };

  const valid = Number.isFinite(place.latitude) && Number.isFinite(place.longitude);

  return (
    <View style={s.item}>
      <Field label={t.placeName} value={place.name} onChangeText={(name) => onChange({ ...place, name })} />
      <View style={s.row}>
        <Field label={t.latitude} value={lat} onChangeText={setLatText} keyboardType="numbers-and-punctuation" placeholder="37.000000" />
        <Field label={t.longitude} value={lng} keyboardType="numbers-and-punctuation" placeholder="127.000000"
          onChangeText={(v) => { setLng(v); onChange({ ...place, longitude: num(v) }); }} />
        <Field label={t.radius} value={radius} keyboardType="number-pad" style={{ flex: 0.7 }}
          onChangeText={(v) => { setRadius(v); onChange({ ...place, radius: num(v) }); }} />
      </View>
      <View style={[s.row, { justifyContent: 'space-between' }]}>
        <View style={s.row}>
          <Button title={t.useCurrent} variant="outline" onPress={useCurrent} disabled={busy} />
          {valid ? (
            <Button title={t.openMap} variant="ghost"
              onPress={() => Linking.openURL(`https://maps.google.com/?q=${place.latitude},${place.longitude}`)} />
          ) : null}
        </View>
        <Button title={t.remove} variant="ghost" onPress={onRemove} />
      </View>
    </View>
  );
}

export function WindowEditor({ w, t, onChange, onRemove }: {
  w: TimeWindow; t: UiStrings; onChange: (w: TimeWindow) => void; onRemove: () => void;
}) {
  const kinds: WindowKind[] = ['in', 'out', 'other'];
  const toggleDay = (d: number) =>
    onChange({ ...w, days: w.days.includes(d) ? w.days.filter((x) => x !== d) : [...w.days, d].sort() });

  return (
    <View style={[s.item, !w.enabled && { opacity: 0.55 }]}>
      <View style={[s.row, { justifyContent: 'space-between', alignItems: 'center' }]}>
        <View style={s.row}>
          {kinds.map((k) => (
            <Chip key={k} small label={t[`kind_${k}`]} selected={w.kind === k} onPress={() => onChange({ ...w, kind: k })} />
          ))}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ color: C.sub, fontSize: 13 }}>{t.enabled}</Text>
          <Switch value={w.enabled} onValueChange={(enabled) => onChange({ ...w, enabled })}
            trackColor={{ true: C.primary }} />
        </View>
      </View>
      <View style={s.row}>
        <Field label={t.startTime} value={w.start} placeholder="07:30" keyboardType="numbers-and-punctuation"
          maxLength={5} onChangeText={(start) => onChange({ ...w, start })} />
        <Text style={{ paddingBottom: 12, color: C.sub }}>~</Text>
        <Field label={t.endTime} value={w.end} placeholder="09:00" keyboardType="numbers-and-punctuation"
          maxLength={5} onChangeText={(end) => onChange({ ...w, end })} />
      </View>
      <View style={[s.row, { justifyContent: 'space-between', alignItems: 'center' }]}>
        <View style={[s.row, { gap: 6 }]}>
          {t.days.map((label, d) => (
            <Chip key={d} small label={label} selected={w.days.includes(d)} onPress={() => toggleDay(d)} />
          ))}
        </View>
        <Button title={t.remove} variant="ghost" onPress={onRemove} />
      </View>
    </View>
  );
}
