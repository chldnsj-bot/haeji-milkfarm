/**
 * 순수 로직(네이티브 모듈 의존 없음) — 단위 테스트 대상.
 * 이 파일은 타입 import 외에는 아무것도 import 하지 않아야 합니다.
 */
import type {
  Coords,
  InstanceState,
  Place,
  RuntimeState,
  Settings,
  TimeWindow,
} from './types';

/** 위치 정확도 오차를 반경에 얹어 줄 최대값(m) */
export const ACCURACY_TOLERANCE_MAX = 50;
/** 이보다 부정확한 위치로는 "밖에 있음"을 판정하지 않음(m) */
export const OUTSIDE_MIN_ACCURACY = 300;
/** 장소 안에 있을 때 미리 예약해 두는 시간 범위의 최대 선행 시간 */
export const LOOKAHEAD_MS = 6 * 60 * 60 * 1000;
/** 기록 보관 기간 */
export const KEEP_INSTANCES_MS = 3 * 24 * 60 * 60 * 1000;
export const MAX_LOG = 50;

const MINUTE = 60 * 1000;

/** "HH:MM" → 자정부터의 분. 잘못된 값이면 null */
export function parseHHMM(value: string): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function isValidWindow(w: TimeWindow): boolean {
  const s = parseHHMM(w.start);
  const e = parseHHMM(w.end);
  return s !== null && e !== null && s !== e && w.days.length > 0;
}

/** 두 좌표 사이 거리(m), 하버사인 공식 */
export function distanceMeters(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 로컬 날짜 키 YYYY-MM-DD */
export function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function atMinutes(base: Date, dayOffset: number, minutes: number): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset);
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d;
}

export interface WindowInstance {
  key: string;
  window: TimeWindow;
  start: number;
  end: number;
}

/**
 * 어제·오늘·내일 시작하는 시간 범위 인스턴스 목록.
 * 자정을 넘기는 범위(예: 22:00~02:00)는 시작한 날짜를 기준으로 합니다.
 */
export function windowInstances(w: TimeWindow, now: Date): WindowInstance[] {
  if (!w.enabled || !isValidWindow(w)) return [];
  const s = parseHHMM(w.start)!;
  const e = parseHHMM(w.end)!;
  const out: WindowInstance[] = [];
  for (const offset of [-1, 0, 1]) {
    const startDate = atMinutes(now, offset, s);
    if (!w.days.includes(startDate.getDay())) continue;
    const endDate = atMinutes(now, e <= s ? offset + 1 : offset, e);
    out.push({
      key: `${w.id}@${dateKey(startDate)}`,
      window: w,
      start: startDate.getTime(),
      end: endDate.getTime(),
    });
  }
  return out;
}

/** 지금 진행 중인 시간 범위 인스턴스 */
export function activeInstances(windows: TimeWindow[], now: Date): WindowInstance[] {
  const t = now.getTime();
  return windows.flatMap((w) => windowInstances(w, now)).filter((i) => i.start <= t && t < i.end);
}

export function nearestPlace(
  places: Place[],
  coords: Coords,
): { place: Place; distance: number } | null {
  let best: { place: Place; distance: number } | null = null;
  for (const place of places) {
    if (placeIssue(place)) continue;
    const distance = distanceMeters(place, coords);
    if (!best || distance < best.distance) best = { place, distance };
  }
  return best;
}

/** 좌표가 들어 있는 장소(여러 곳이면 가장 가까운 곳) */
export function containingPlace(places: Place[], coords: Coords): Place | null {
  const tol = Math.min(Math.max(coords.accuracy ?? 0, 0), ACCURACY_TOLERANCE_MAX);
  let best: { place: Place; distance: number } | null = null;
  for (const place of places) {
    if (placeIssue(place)) continue;
    const distance = distanceMeters(place, coords);
    if (distance <= place.radius + tol && (!best || distance < best.distance)) {
      best = { place, distance };
    }
  }
  return best?.place ?? null;
}

/** 위치 판정 입력: GPS 좌표 또는 지오펜스 이벤트 */
export type Observation =
  | { kind: 'coords'; coords: Coords }
  | { kind: 'enter'; placeId: string }
  | { kind: 'exit'; placeId: string };

export type Action =
  | { type: 'notify'; key: string; window: TimeWindow; place: Place; at: number; end: number }
  | { type: 'schedule'; key: string; window: TimeWindow; place: Place; at: number; end: number }
  | { type: 'cancel'; key: string };

/**
 * 관측된 위치와 현재 시각으로 해야 할 일을 결정합니다.
 * - 진행 중인 시간 범위 + 장소 안 + 아직 알림 안 함 → 즉시 알림
 * - 곧(6시간 이내) 시작할 시간 범위 + 장소 안 → 시작 시각에 알림 예약
 *   (장소에 미리 도착해 가만히 있으면 위치 이벤트가 안 올 수 있으므로)
 * - 장소 밖으로 확인됨 + 아직 시작 전인 예약 → 예약 취소
 */
export function decide(
  settings: Settings,
  state: RuntimeState,
  obs: Observation,
  now: Date,
): Action[] {
  if (!settings.monitoring) return [];
  const t = now.getTime();

  let inside: Place | null = null;
  let confirmedOutside = false;
  if (obs.kind === 'coords') {
    inside = containingPlace(settings.places, obs.coords);
    confirmedOutside =
      !inside && (obs.coords.accuracy == null || obs.coords.accuracy <= OUTSIDE_MIN_ACCURACY);
  } else if (obs.kind === 'enter') {
    inside = settings.places.find((p) => p.id === obs.placeId) ?? null;
  } else {
    // 지오펜스 이탈: 다른 장소 안에 있을 수도 있으니 장소가 하나뿐일 때만 밖으로 확정
    confirmedOutside = settings.places.length === 1;
  }

  const actions: Action[] = [];
  for (const w of settings.windows) {
    for (const inst of windowInstances(w, now)) {
      const existing = state.instances[inst.key];
      const active = inst.start <= t && t < inst.end;
      const upcoming = t < inst.start && inst.start - t <= LOOKAHEAD_MS;
      if (inside) {
        if (existing) continue;
        if (active) {
          actions.push({ type: 'notify', key: inst.key, window: w, place: inside, at: t, end: inst.end });
        } else if (upcoming) {
          actions.push({
            type: 'schedule',
            key: inst.key,
            window: w,
            place: inside,
            at: inst.start,
            end: inst.end,
          });
        }
      } else if (confirmedOutside && existing?.status === 'scheduled' && existing.at > t) {
        actions.push({ type: 'cancel', key: inst.key });
      }
    }
  }
  return actions;
}

/** 첫 알림 이후 다시 알림 시각 목록 */
export function repeatTimes(firstAt: number, repeatMinutes: number, maxRepeats: number): number[] {
  if (repeatMinutes <= 0 || maxRepeats <= 0) return [];
  return Array.from({ length: maxRepeats }, (_, i) => firstAt + (i + 1) * repeatMinutes * MINUTE);
}

/** 오래된 인스턴스 기록 정리 */
export function pruneInstances(
  instances: Record<string, InstanceState>,
  now: Date,
): Record<string, InstanceState> {
  const limit = now.getTime() - KEEP_INSTANCES_MS;
  const out: Record<string, InstanceState> = {};
  for (const [k, v] of Object.entries(instances)) {
    if (v.endAt >= limit) out[k] = v;
  }
  return out;
}

/** 전각 숫자·기호를 반각으로 바꾸고 앞뒤 공백 제거 */
function normalizeInput(text: string): string {
  return text
    .replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\uFF0C\u3001]/g, ',')
    .replace(/[\uFF0E\u3002]/g, '.')
    .replace(/[\uFF0D\u2212]/g, '-')
    .trim();
}

/**
 * 숫자 하나를 너그럽게 읽음: "37.123", "37,123", "37.123° N", "150m", " 150 " 등.
 * S/W 가 붙으면 음수. 숫자가 없으면 NaN.
 */
export function parseLooseNumber(text: string): number {
  const t = normalizeInput(text);
  const m = /-?\d+(?:[.,]\d+)?/.exec(t);
  if (!m) return NaN;
  let n = Number(m[0].replace(',', '.'));
  if (/[SsWw]\s*$/.test(t) || /^[SsWw]/.test(t)) n = -Math.abs(n);
  return n;
}

/**
 * "위도, 경도" 두 값을 한 번에 붙여넣은 경우를 인식.
 * 예) "37.123456, 127.123456"  "37.5665° N, 126.9780° E"  "37.1 127.2"
 * 두 값 모두 소수점이 있어야 쌍으로 봄("37,5" 같은 쉼표 소수와 구분).
 */
export function parseLatLng(text: string): { latitude: number; longitude: number } | null {
  const t = normalizeInput(text);
  const nums = t.match(/-?\d+\.\d+/g);
  if (!nums || nums.length !== 2) return null;
  let latitude = Number(nums[0]);
  let longitude = Number(nums[1]);
  if (/\d\s*°?\s*S/i.test(t)) latitude = -Math.abs(latitude);
  if (/\d\s*°?\s*W/i.test(t)) longitude = -Math.abs(longitude);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

export const RADIUS_MIN = 30;
export const RADIUS_MAX = 5000;

export type PlaceIssue = 'noCoords' | 'lat' | 'lng' | 'radius';

/** 장소 설정의 문제점(없으면 null) */
export function placeIssue(p: Place): PlaceIssue | null {
  const hasLat = typeof p.latitude === 'number' && Number.isFinite(p.latitude);
  const hasLng = typeof p.longitude === 'number' && Number.isFinite(p.longitude);
  if (!hasLat && !hasLng) return 'noCoords';
  if (!hasLat || Math.abs(p.latitude) > 90) return 'lat';
  if (!hasLng || Math.abs(p.longitude) > 180) return 'lng';
  if (!Number.isFinite(p.radius) || p.radius < RADIUS_MIN || p.radius > RADIUS_MAX) return 'radius';
  return null;
}

/** 시작 전 예약 알림에서 미리 걸어 두는 반복 알림 개수(최대 2시간, 30개) */
export function preScheduledRepeatCount(repeatMinutes: number): number {
  if (repeatMinutes <= 0) return 0;
  return Math.min(30, Math.ceil(120 / repeatMinutes));
}

/** 확인 안 된 알림을 자동으로 멈추는 시점: 시간 범위 끝 + 3시간 */
export const STOP_RINGING_AFTER_END_MS = 3 * 60 * 60 * 1000;

export function formatHHMM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
