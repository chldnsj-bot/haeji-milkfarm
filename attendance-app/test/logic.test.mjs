// 실행: npm test  (Node 22.18+ 의 TypeScript 타입 제거 기능 사용)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  decide, distanceMeters, parseHHMM, parseLatLng, parseLooseNumber, placeIssue, preScheduledRepeatCount,
  repeatTimes, windowInstances, pruneInstances,
} from '../src/logic.ts';

const FARM = { id: 'farm', name: '해지목장', latitude: 37.0, longitude: 127.0, radius: 150 };
const W_IN = { id: 'win', kind: 'in', start: '07:30', end: '09:00', days: [1, 2, 3, 4, 5], enabled: true };
const W_NIGHT = { id: 'night', kind: 'out', start: '22:00', end: '02:00', days: [5], enabled: true };
const settings = (over = {}) => ({
  language: 'vi', uiLanguage: 'ko', places: [FARM], windows: [W_IN],
  monitoring: true, repeatMinutes: 1, ...over,
});
const empty = () => ({ instances: {}, log: [] });
// 2026-12-07 은 월요일
const at = (h, m, day = 7) => new Date(2026, 11, day, h, m);
const inside = { kind: 'coords', coords: { latitude: 37.0005, longitude: 127.0, accuracy: 10 } }; // 약 55m
const outside = { kind: 'coords', coords: { latitude: 37.01, longitude: 127.0, accuracy: 10 } }; // 약 1.1km

test('parseHHMM', () => {
  assert.equal(parseHHMM('07:30'), 450);
  assert.equal(parseHHMM('7:05'), 425);
  assert.equal(parseHHMM('24:00'), null);
  assert.equal(parseHHMM('ab'), null);
});

test('distanceMeters ≈ 111m per 0.001° latitude', () => {
  const d = distanceMeters({ latitude: 37, longitude: 127 }, { latitude: 37.001, longitude: 127 });
  assert.ok(Math.abs(d - 111.2) < 1, String(d));
});

test('시간 범위 안 + 장소 안 → 즉시 알림', () => {
  const a = decide(settings(), empty(), inside, at(8, 0));
  assert.equal(a.length, 1);
  assert.equal(a[0].type, 'notify');
  assert.equal(a[0].key, 'win@2026-12-07');
});

test('이미 알림을 보낸 시간 범위는 다시 보내지 않음', () => {
  const st = { instances: { 'win@2026-12-07': { status: 'notified', at: 0, endAt: 0, notificationIds: [] } }, log: [] };
  assert.deepEqual(decide(settings(), st, inside, at(8, 10)), []);
});

test('장소 밖이면 알림 없음', () => {
  assert.deepEqual(decide(settings(), empty(), outside, at(8, 0)), []);
});

test('시간 범위 밖(끝난 뒤)이면 알림 없음', () => {
  assert.deepEqual(decide(settings(), empty(), inside, at(9, 30)), []);
});

test('지정 요일이 아니면 알림 없음 (일요일)', () => {
  assert.deepEqual(decide(settings(), empty(), inside, at(8, 0, 6)), []);
});

test('감시가 꺼져 있으면 아무것도 안 함', () => {
  assert.deepEqual(decide(settings({ monitoring: false }), empty(), inside, at(8, 0)), []);
});

test('시간 범위 시작 전에 이미 장소 안 → 시작 시각에 예약', () => {
  const a = decide(settings(), empty(), inside, at(6, 50));
  assert.equal(a.length, 1);
  assert.equal(a[0].type, 'schedule');
  assert.equal(a[0].at, at(7, 30).getTime());
});

test('예약 후 장소를 벗어나면 예약 취소', () => {
  const st = { instances: { 'win@2026-12-07': { status: 'scheduled', at: at(7, 30).getTime(), endAt: at(9, 0).getTime(), notificationIds: ['x'] } }, log: [] };
  const a = decide(settings(), st, outside, at(7, 0));
  assert.deepEqual(a, [{ type: 'cancel', key: 'win@2026-12-07' }]);
});

test('위치 정확도가 나쁘면(>300m) 밖으로 판정하지 않아 예약 유지', () => {
  const st = { instances: { 'win@2026-12-07': { status: 'scheduled', at: at(7, 30).getTime(), endAt: at(9, 0).getTime(), notificationIds: [] } }, log: [] };
  const fuzzy = { kind: 'coords', coords: { ...outside.coords, accuracy: 800 } };
  assert.deepEqual(decide(settings(), st, fuzzy, at(7, 0)), []);
});

test('GPS 오차(최대 50m)를 반경에 더해 판정', () => {
  // 중심에서 약 178m, 반경 150m, 정확도 40m → 안으로 판정
  const edge = { kind: 'coords', coords: { latitude: 37.0016, longitude: 127.0, accuracy: 40 } };
  assert.equal(decide(settings(), empty(), edge, at(8, 0))[0]?.type, 'notify');
});

test('지오펜스 진입 이벤트 → 알림', () => {
  const a = decide(settings(), empty(), { kind: 'enter', placeId: 'farm' }, at(8, 0));
  assert.equal(a[0]?.type, 'notify');
});

test('지오펜스 이탈(장소 1곳) → 시작 전 예약 취소', () => {
  const st = { instances: { 'win@2026-12-07': { status: 'scheduled', at: at(7, 30).getTime(), endAt: at(9, 0).getTime(), notificationIds: [] } }, log: [] };
  assert.equal(decide(settings(), st, { kind: 'exit', placeId: 'farm' }, at(7, 0))[0]?.type, 'cancel');
});

test('자정을 넘기는 시간 범위(금 22:00~토 02:00): 토요일 01:00 에도 금요일 범위로 알림', () => {
  // 2026-12-12 토요일 01:00
  const a = decide(settings({ windows: [W_NIGHT] }), empty(), inside, at(1, 0, 12));
  assert.equal(a.length, 1);
  assert.equal(a[0].key, 'night@2026-12-11');
  assert.equal(a[0].end, at(2, 0, 12).getTime());
});

test('windowInstances: 비활성/잘못된 시간 범위는 무시', () => {
  assert.deepEqual(windowInstances({ ...W_IN, enabled: false }, at(8, 0)), []);
  assert.deepEqual(windowInstances({ ...W_IN, start: '25:00' }, at(8, 0)), []);
});

test('repeatTimes', () => {
  assert.deepEqual(repeatTimes(0, 5, 3), [300000, 600000, 900000]);
  assert.deepEqual(repeatTimes(0, 0, 3), []);
});

test('parseLatLng: 붙여넣은 "위도, 경도" 처리(여러 형식)', () => {
  assert.deepEqual(parseLatLng('37.123456, 127.654321'), { latitude: 37.123456, longitude: 127.654321 });
  assert.deepEqual(parseLatLng('37.5665° N, 126.9780° E'), { latitude: 37.5665, longitude: 126.978 });
  assert.deepEqual(parseLatLng('37.1 127.2'), { latitude: 37.1, longitude: 127.2 });
  assert.deepEqual(parseLatLng('３７．１２３，１２７．４５６'), { latitude: 37.123, longitude: 127.456 });
  assert.equal(parseLatLng('37.1'), null);
  assert.equal(parseLatLng('37,5'), null); // 쉼표 소수는 쌍이 아님
  assert.equal(parseLatLng('137.1, 127.1'), null);
});

test('parseLooseNumber: 기호·단위가 섞여도 숫자를 읽음', () => {
  assert.equal(parseLooseNumber('37.123456'), 37.123456);
  assert.equal(parseLooseNumber(' 37.5° N '), 37.5);
  assert.equal(parseLooseNumber('150m'), 150);
  assert.equal(parseLooseNumber('37,5'), 37.5);
  assert.equal(parseLooseNumber('33.9° S'), -33.9);
  assert.ok(Number.isNaN(parseLooseNumber('')));
  assert.ok(Number.isNaN(parseLooseNumber('abc')));
});

test('placeIssue: 무엇이 잘못됐는지 구분', () => {
  assert.equal(placeIssue(FARM), null);
  assert.equal(placeIssue({ ...FARM, latitude: NaN, longitude: NaN }), 'noCoords');
  assert.equal(placeIssue({ ...FARM, latitude: null, longitude: null }), 'noCoords'); // 저장 후 null 이 된 경우
  assert.equal(placeIssue({ ...FARM, latitude: 95 }), 'lat');
  assert.equal(placeIssue({ ...FARM, longitude: NaN }), 'lng');
  assert.equal(placeIssue({ ...FARM, radius: 10 }), 'radius');
  assert.equal(placeIssue({ ...FARM, radius: NaN }), 'radius');
});

test('좌표가 없는 장소는 판정에서 무시(다른 정상 장소는 동작)', () => {
  const broken = { id: 'x', name: '빈 장소', latitude: NaN, longitude: NaN, radius: 150 };
  const a = decide(settings({ places: [broken, FARM] }), empty(), inside, at(8, 0));
  assert.equal(a[0]?.type, 'notify');
  assert.equal(a[0]?.place.id, 'farm');
});

test('preScheduledRepeatCount: 2시간분, 최대 30개', () => {
  assert.equal(preScheduledRepeatCount(1), 30);
  assert.equal(preScheduledRepeatCount(5), 24);
  assert.equal(preScheduledRepeatCount(0), 0);
});

test('pruneInstances: 3일 지난 기록 삭제', () => {
  const now = at(8, 0);
  const old = { status: 'acked', endAt: now.getTime() - 4 * 86400000 };
  const recent = { status: 'acked', endAt: now.getTime() - 86400000 };
  assert.deepEqual(Object.keys(pruneInstances({ old, recent }, now)), ['recent']);
});
