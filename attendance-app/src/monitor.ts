import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { NOTIFY, notifyText } from './i18n';
import { type Action, type Observation, decide, nearestPlace, repeatTimes } from './logic';
import { addLog, loadSettings, loadState, saveState, withStateLock } from './storage';
import type { InstanceState, RuntimeState, Settings } from './types';

export const LOCATION_TASK = 'attendance-location-task';
export const GEOFENCE_TASK = 'attendance-geofence-task';
export const CHANNEL_ID = 'attendance-reminder';
export const CATEGORY_ID = 'attendance';
export const ACK_ACTION = 'ack';

/* ───────────── 알림 기본 설정 ───────────── */

/** 앱이 켜져 있을 때도 알림 배너를 표시 */
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** 안드로이드 알림 채널과 "인식 완료" 버튼(언어별)을 등록 */
export async function setupNotifications(settings: Settings): Promise<void> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Attendance reader reminder',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 400, 200, 400],
      lightColor: '#1B7F5C',
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      sound: 'default',
    });
  }
  await Notifications.setNotificationCategoryAsync(CATEGORY_ID, [
    {
      identifier: ACK_ACTION,
      buttonTitle: NOTIFY[settings.language].done,
      options: { opensAppToForeground: true },
    },
  ]);
}

function trigger(at: number | null): Notifications.NotificationTriggerInput {
  if (at === null || at <= Date.now() + 1000) {
    return Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null;
  }
  return {
    type: Notifications.SchedulableTriggerInputTypes.DATE,
    date: at,
    channelId: CHANNEL_ID,
  };
}

async function sendNotification(
  settings: Settings,
  kind: 'in' | 'out' | 'other',
  placeName: string,
  key: string,
  at: number | null,
  isReminder: boolean,
): Promise<string> {
  const { title, body } = notifyText(settings.language, kind, placeName, isReminder);
  return Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      data: { key },
      sound: 'default',
      categoryIdentifier: CATEGORY_ID,
      priority: Notifications.AndroidNotificationPriority.MAX,
      interruptionLevel: 'timeSensitive',
    },
    trigger: trigger(at),
  });
}

/* ───────────── 위치 관측 처리 ───────────── */

/** 예약 시각이 지난 'scheduled' 는 OS가 이미 알림을 띄운 것이므로 'notified' 로 정리 */
function settleScheduled(state: RuntimeState, now: number): void {
  for (const inst of Object.values(state.instances)) {
    if (inst.status === 'scheduled' && inst.at <= now) inst.status = 'notified';
  }
}

async function applyAction(settings: Settings, state: RuntimeState, a: Action): Promise<void> {
  if (a.type === 'cancel') {
    const inst = state.instances[a.key];
    if (!inst) return;
    await Promise.all(inst.notificationIds.map((id) => Notifications.cancelScheduledNotificationAsync(id)));
    delete state.instances[a.key];
    addLog(state, 'cancelled', `${inst.placeName} (${inst.kind})`);
    return;
  }

  const firstAt = a.type === 'notify' ? null : a.at;
  const ids: string[] = [];
  ids.push(await sendNotification(settings, a.window.kind, a.place.name, a.key, firstAt, false));
  for (const at of repeatTimes(a.at, settings.repeatMinutes, settings.maxRepeats)) {
    ids.push(await sendNotification(settings, a.window.kind, a.place.name, a.key, at, true));
  }
  const inst: InstanceState = {
    status: a.type === 'notify' ? 'notified' : 'scheduled',
    windowId: a.window.id,
    kind: a.window.kind,
    placeId: a.place.id,
    placeName: a.place.name,
    at: a.at,
    endAt: a.end,
    notificationIds: ids,
  };
  state.instances[a.key] = inst;
  addLog(
    state,
    a.type === 'notify' ? 'notified' : 'scheduled',
    `${a.place.name} (${a.window.kind}) ${a.window.start}~${a.window.end}`,
  );
}

/** 백그라운드 태스크와 "지금 확인" 버튼이 공통으로 호출 */
export function processObservation(
  obs: Observation,
  source: 'location' | 'geofence' | 'manual',
): Promise<void> {
  return withStateLock(async () => {
    const settings = await loadSettings();
    const state = await loadState();
    const now = new Date();
    settleScheduled(state, now.getTime());

    if (obs.kind === 'coords') {
      const near = nearestPlace(settings.places, obs.coords);
      const inside = !!near && near.distance <= near.place.radius;
      state.lastCheck = {
        at: now.getTime(),
        nearestPlace: near?.place.name,
        distance: near ? Math.round(near.distance) : undefined,
        inside,
        source,
      };
    } else {
      const place = settings.places.find((p) => p.id === obs.placeId);
      state.lastCheck = {
        at: now.getTime(),
        nearestPlace: place?.name,
        inside: obs.kind === 'enter',
        source,
      };
    }

    for (const action of decide(settings, state, obs, now)) {
      try {
        await applyAction(settings, state, action);
      } catch (e) {
        addLog(state, 'error', String(e));
      }
    }
    await saveState(state);
  });
}

/* ───────────── 인식 완료 처리 ───────────── */

/** 알림이 갔고 아직 인식 완료가 안 된 항목 */
export function pendingInstances(state: RuntimeState, now = Date.now()): [string, InstanceState][] {
  return Object.entries(state.instances).filter(
    ([, i]) =>
      (i.status === 'notified' || (i.status === 'scheduled' && i.at <= now)) &&
      now < i.endAt + 3 * 60 * 60 * 1000,
  );
}

/** key 를 주면 해당 항목만, 없으면 대기 중인 모든 항목을 인식 완료 처리하고 다시 알림을 취소 */
export function acknowledge(key?: string): Promise<void> {
  return withStateLock(async () => {
    const state = await loadState();
    const targets = key
      ? Object.entries(state.instances).filter(([k]) => k === key)
      : pendingInstances(state);
    for (const [, inst] of targets) {
      if (inst.status === 'acked') continue;
      for (const id of inst.notificationIds) {
        await Notifications.cancelScheduledNotificationAsync(id).catch(() => undefined);
        await Notifications.dismissNotificationAsync(id).catch(() => undefined);
      }
      inst.status = 'acked';
      addLog(state, 'acked', `${inst.placeName} (${inst.kind})`);
    }
    await saveState(state);
  });
}

/* ───────────── 감시 시작/중지 ───────────── */

export type StartResult =
  | { ok: true }
  | { ok: false; reason: 'notif' | 'fg' | 'bg' | 'noPlace' | 'noWindow' | 'error'; message?: string };

export async function requestPermissions(): Promise<StartResult> {
  const notif = await Notifications.requestPermissionsAsync();
  if (!notif.granted) return { ok: false, reason: 'notif' };
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return { ok: false, reason: 'fg' };
  const bg = await Location.requestBackgroundPermissionsAsync();
  if (bg.status !== 'granted') return { ok: false, reason: 'bg' };
  return { ok: true };
}

async function stopTasks(): Promise<void> {
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  }
  if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false)) {
    await Location.stopGeofencingAsync(GEOFENCE_TASK);
  }
}

/** 설정에 맞게 백그라운드 위치 감시를 (재)시작하거나 중지 */
export async function syncMonitoring(settings: Settings): Promise<StartResult> {
  if (!settings.monitoring) {
    await stopTasks();
    await clearFutureSchedules();
    return { ok: true };
  }
  if (settings.places.length === 0) return { ok: false, reason: 'noPlace' };
  if (!settings.windows.some((w) => w.enabled)) return { ok: false, reason: 'noWindow' };

  const perm = await requestPermissions();
  if (!perm.ok) return perm;

  try {
    await setupNotifications(settings);
    const s = NOTIFY[settings.language];

    // 1) 지오펜스: 장소에 들어가는 순간 OS가 앱을 깨워 줌(앱이 종료돼 있어도 동작)
    await Location.startGeofencingAsync(
      GEOFENCE_TASK,
      settings.places.map((p) => ({
        identifier: p.id,
        latitude: p.latitude,
        longitude: p.longitude,
        radius: Math.max(p.radius, 100),
        notifyOnEnter: true,
        notifyOnExit: true,
      })),
    );

    // 2) 주기적 위치 확인: 시간 범위 시작 전에 이미 장소 안에 있는 경우 등을 처리
    await Location.startLocationUpdatesAsync(LOCATION_TASK, {
      accuracy: Location.Accuracy.Balanced,
      timeInterval: 60 * 1000,
      distanceInterval: Platform.OS === 'android' ? 0 : 25,
      deferredUpdatesInterval: 60 * 1000,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: false,
      activityType: Location.ActivityType.Other,
      foregroundService: {
        notificationTitle: s.serviceTitle,
        notificationBody: s.serviceBody,
        notificationColor: '#1B7F5C',
        killServiceOnDestroy: false,
      },
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'error', message: String(e) };
  }
}

/** 감시 중지 시: 아직 시작 전인 예약 알림을 모두 취소 */
async function clearFutureSchedules(): Promise<void> {
  await withStateLock(async () => {
    const state = await loadState();
    const now = Date.now();
    for (const [k, inst] of Object.entries(state.instances)) {
      if (inst.status === 'scheduled' && inst.at > now) {
        await Promise.all(
          inst.notificationIds.map((id) => Notifications.cancelScheduledNotificationAsync(id)),
        );
        delete state.instances[k];
      }
    }
    await saveState(state);
  });
}

/** "지금 위치 확인" 버튼 */
export async function checkNow(): Promise<void> {
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  await processObservation(
    {
      kind: 'coords',
      coords: {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      },
    },
    'manual',
  );
}

export async function sendTestNotification(settings: Settings): Promise<void> {
  const perm = await Notifications.requestPermissionsAsync();
  if (!perm.granted) throw new Error('notif');
  await setupNotifications(settings);
  const place = settings.places[0]?.name ?? 'OO';
  await sendNotification(settings, 'in', place, 'test', null, false);
  await withStateLock(async () => {
    const state = await loadState();
    addLog(state, 'test', `${settings.language} / ${place}`);
    await saveState(state);
  });
}

export async function getCurrentCoords(): Promise<{ latitude: number; longitude: number }> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') throw new Error('fg');
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
  return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
}
