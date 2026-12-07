import AsyncStorage from '@react-native-async-storage/async-storage';
import { getLocales } from 'expo-localization';

import { isLangCode } from './i18n';
import { MAX_LOG, newId, pruneInstances } from './logic';
import type { LogEntry, RuntimeState, Settings } from './types';

const SETTINGS_KEY = 'attendance.settings.v1';
const STATE_KEY = 'attendance.state.v1';

function deviceLanguage() {
  try {
    const code = getLocales()[0]?.languageCode;
    return isLangCode(code) ? code : 'ko';
  } catch {
    return 'ko';
  }
}

export function defaultSettings(): Settings {
  return {
    language: deviceLanguage(),
    places: [],
    windows: [
      { id: newId(), kind: 'in', start: '07:30', end: '09:00', days: [1, 2, 3, 4, 5], enabled: true },
      { id: newId(), kind: 'out', start: '17:30', end: '19:00', days: [1, 2, 3, 4, 5], enabled: true },
    ],
    monitoring: false,
    repeatMinutes: 1,
  };
}

export async function loadSettings(): Promise<Settings> {
  const raw = await AsyncStorage.getItem(SETTINGS_KEY);
  if (!raw) return defaultSettings();
  try {
    const saved = JSON.parse(raw) as Partial<Settings> & { maxRepeats?: number; uiLanguage?: string };
    delete saved.maxRepeats;
    delete saved.uiLanguage;
    const merged = { ...defaultSettings(), ...saved };
    // 예전 버전: 다시 알림 "끔"(0) → 이제는 항상 확인할 때까지 울림
    if (!(merged.repeatMinutes >= 1)) merged.repeatMinutes = 1;
    // 목록에서 빠진 언어로 저장돼 있었으면 한국어로
    if (!isLangCode(merged.language)) merged.language = 'ko';
    // JSON 에 저장되며 null 이 된 좌표는 NaN 으로 되돌림
    merged.places = (merged.places ?? []).map((p) => ({
      ...p,
      latitude: typeof p.latitude === 'number' ? p.latitude : NaN,
      longitude: typeof p.longitude === 'number' ? p.longitude : NaN,
      radius: typeof p.radius === 'number' ? p.radius : NaN,
    }));
    return merged;
  } catch {
    return defaultSettings();
  }
}

export async function saveSettings(s: Settings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export async function loadState(): Promise<RuntimeState> {
  const raw = await AsyncStorage.getItem(STATE_KEY);
  if (!raw) return { instances: {}, log: [] };
  try {
    const s = JSON.parse(raw) as RuntimeState;
    return { instances: s.instances ?? {}, log: s.log ?? [], lastCheck: s.lastCheck };
  } catch {
    return { instances: {}, log: [] };
  }
}

export async function saveState(s: RuntimeState): Promise<void> {
  const trimmed: RuntimeState = {
    ...s,
    instances: pruneInstances(s.instances, new Date()),
    log: s.log.slice(0, MAX_LOG),
  };
  await AsyncStorage.setItem(STATE_KEY, JSON.stringify(trimmed));
}

export function addLog(state: RuntimeState, type: LogEntry['type'], message: string): void {
  state.log.unshift({ at: Date.now(), type, message });
}

/**
 * 위치 업데이트와 지오펜스 이벤트가 동시에 들어와 알림이 두 번 가지 않도록
 * 상태 읽기-수정-쓰기를 순서대로 실행합니다(같은 JS 런타임 안에서).
 */
let chain: Promise<unknown> = Promise.resolve();
export function withStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}
