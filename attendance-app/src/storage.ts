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
  const lang = deviceLanguage();
  return {
    language: lang,
    uiLanguage: lang === 'ko' ? 'ko' : 'en',
    places: [],
    windows: [
      { id: newId(), kind: 'in', start: '07:30', end: '09:00', days: [1, 2, 3, 4, 5], enabled: true },
      { id: newId(), kind: 'out', start: '17:30', end: '19:00', days: [1, 2, 3, 4, 5], enabled: true },
    ],
    monitoring: false,
    repeatMinutes: 5,
    maxRepeats: 3,
  };
}

export async function loadSettings(): Promise<Settings> {
  const raw = await AsyncStorage.getItem(SETTINGS_KEY);
  if (!raw) return defaultSettings();
  try {
    return { ...defaultSettings(), ...(JSON.parse(raw) as Partial<Settings>) };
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
