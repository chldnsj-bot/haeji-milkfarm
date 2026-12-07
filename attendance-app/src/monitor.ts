import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { NOTIFY, notifyText } from './i18n';
import {
  type Action,
  type Observation,
  STOP_RINGING_AFTER_END_MS,
  decide,
  nearestPlace,
  placeIssue,
  preScheduledRepeatCount,
  repeatTimes,
} from './logic';
import { addLog, loadSettings, loadState, saveState, withStateLock } from './storage';
import type { InstanceState, RuntimeState, Settings } from './types';

export const LOCATION_TASK = 'attendance-location-task';
export const GEOFENCE_TASK = 'attendance-geofence-task';
/** 안드로이드 채널 설정(소리 등)은 만든 뒤 바꿀 수 없어서, 알람음으로 바꾸며 새 채널 id 사용 */
export const CHANNEL_ID = 'attendance-alarm-v2';
const OLD_CHANNEL_IDS = ['attendance-reminder'];
/** assets/sounds/attendance_alarm.wav (약 25초 알람음) */
export const ALARM_SOUND = 'attendance_alarm.wav';
export const CATEGORY_ID = 'attendance';
export const ACK_ACTION = 'ack';

/* ───────────── 알림 기본 설정 ───────────── */

/** 앱이 켜져 있을 때도 알림 배너와 소리를 냄 */
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** 안드로이드 알림 채널(알람음·긴 진동)과 "인식 완료" 버튼(언어별)을 등록 */
export async function setupNotifications(settings: Settings): Promise<void> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Attendance reader alarm',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 800, 400, 800, 400, 800, 400, 800],
      enableVibrate: true,
      lightColor: '#1B7F5C',
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      sound: ALARM_SOUND,
      audioAttributes: {
        usage: Notifications.AndroidAudioUsage.ALARM,
        contentType: Notifications.AndroidAudioContentType.SONIFICATION,
      },
    });
    for (const id of OLD_CHANNEL_IDS) {
      await Notifications.deleteNotificationChannelAsync(id).catch(() => undefined);
    }
  }
  await Notifications.setNotificationCategoryAsync(CATEGORY_ID, [
    {
      identifier: ACK_ACTION,
      buttonTitle: NOTIFY[settings.language].done,
      options: { opensAppToForeground: true },
    },
  ]);
}

/** now: 즉시, at: 지정 시각 1회, everyMinutes: 지정 간격으로 계속 반복 */
type When = { now: true } | { at: number } | { everyMinutes: number };

function trigger(when: When): Notifications.NotificationTriggerInput {
  if ('everyMinutes' in when) {
    return {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: Math.max(60, Math.round(when.everyMinutes * 60)),
      repeats: true,
      channelId: CHANNEL_ID,
    };
  }
  if ('at' in when && when.at > Date.now() + 1000) {
    return { type: Notifications.SchedulableTriggerInputTypes.DATE, date: when.at, channelId: CHANNEL_ID };
  }
  return Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null;
}

async function sendNotification(
  settings: Settings,
  kind: 'in' | 'out' | 'other',
  placeName: string,
  key: string,
  when: When,
  isReminder: boolean,
): Promise<string> {
  const { title, body } = notifyText(settings.language, kind, placeName, isReminder);
  return Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      data: { key },
      sound: ALARM_SOUND,
      categoryIdentifier: CATEGORY_ID,
      priority: Notifications.AndroidNotificationPriority.MAX,
      interruptionLevel: 'timeSensitive',
      // "인식 완료"를 누르기 전에는 밀어서 지울 수 없고, 눌러서 앱을 열어도 남아 있음
      sticky: key !== 'test',
      autoDismiss: key === 'test',
      vibrate: [0, 800, 400, 800, 400, 800],
    },
    trigger: trigger(when),
  });
}

async function cancelAll(ids: string[], dismiss = false): Promise<void> {
  for (const id of ids) {
    await Notifications.cancelScheduledNotificationAsync(id).catch(() => undefined);
    if (dismiss) await Notifications.dismissNotificationAsync(id).catch(() => undefined);
  }
}

/* ───────────── 위치 관측 처리 ───────────── */

/**
 * 1) 예약 시각이 지난 'scheduled' 는 OS가 이미 첫 알림을 띄운 것 → 'notified' 로 바꾸고,
 *    미리 걸어 둔 몇 개의 다시 알림 대신 "확인할 때까지 계속" 반복 트리거로 전환
 * 2) 시간 범위 끝 + 3시간이 지나도록 확인이 없으면 울림 자동 중지
 */
async function settle(settings: Settings, state: RuntimeState, now: number): Promise<void> {
  for (const [key, inst] of Object.entries(state.instances)) {
    if (inst.status === 'scheduled' && inst.at <= now) {
      inst.status = 'notified';
      if (!inst.repeating) {
        const [first, ...rest] = inst.notificationIds;
        await cancelAll(rest);
        const rep = await sendNotification(
          settings, inst.kind, inst.placeName, key, { everyMinutes: settings.repeatMinutes }, true,
        );
        inst.notificationIds = [first, rep];
        inst.repeating = true;
      }
    }
    if (inst.status === 'notified' && now > inst.endAt + STOP_RINGING_AFTER_END_MS) {
      await cancelAll(inst.notificationIds, true);
      inst.status = 'expired';
      addLog(state, 'expired', `${inst.placeName} (${inst.kind})`);
    }
  }
}

async function applyAction(settings: Settings, state: RuntimeState, a: Action): Promise<void> {
  if (a.type === 'cancel') {
    const inst = state.instances[a.key];
    if (!inst) return;
    await cancelAll(inst.notificationIds);
    delete state.instances[a.key];
    addLog(state, 'cancelled', `${inst.placeName} (${inst.kind})`);
    return;
  }

  const { kind } = a.window;
  const ids: string[] = [];
  let repeating = false;
  if (a.type === 'notify') {
    // 지금 울리고, "인식 완료"를 누를 때까지 N분마다 계속
    ids.push(await sendNotification(settings, kind, a.place.name, a.key, { now: true }, false));
    ids.push(await sendNotification(settings, kind, a.place.name, a.key, { everyMinutes: settings.repeatMinutes }, true));
    repeating = true;
  } else {
    // 시작 시각에 울리도록 예약 + 그 뒤 2시간분 다시 알림을 미리 걸어 둠
    // (시작 후 위치 확인이 한 번이라도 되면 "계속 반복"으로 전환됨)
    ids.push(await sendNotification(settings, kind, a.place.name, a.key, { at: a.at }, false));
    const n = preScheduledRepeatCount(settings.repeatMinutes);
    for (const at of repeatTimes(a.at, settings.repeatMinutes, n)) {
      ids.push(await sendNotification(settings, kind, a.place.name, a.key, { at }, true));
    }
  }
  const inst: InstanceState = {
    status: a.type === 'notify' ? 'notified' : 'scheduled',
    windowId: a.window.id,
    kind,
    placeId: a.place.id,
    placeName: a.place.name,
    at: a.at,
    endAt: a.end,
    notificationIds: ids,
    repeating,
  };
  state.instances[a.key] = inst;
  addLog(
    state,
    a.type === 'notify' ? 'notified' : 'scheduled',
    `${a.place.name} (${kind}) ${a.window.start}~${a.window.end}`,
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
    await settle(settings, state, now.getTime());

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
      now <= i.endAt + STOP_RINGING_AFTER_END_MS,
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
      if (inst.status === 'acked' || inst.status === 'expired') continue;
      await cancelAll(inst.notificationIds, true);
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
      settings.places.filter((p) => !placeIssue(p)).map((p) => ({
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

/** 감시 중지 시: 시작 전 예약 알림을 취소하고, 울리고 있는 알림도 멈춤 */
async function clearFutureSchedules(): Promise<void> {
  await withStateLock(async () => {
    const state = await loadState();
    const now = Date.now();
    for (const [k, inst] of Object.entries(state.instances)) {
      if (inst.status === 'scheduled' && inst.at > now) {
        await cancelAll(inst.notificationIds);
        delete state.instances[k];
      } else if (inst.status === 'notified' || inst.status === 'scheduled') {
        await cancelAll(inst.notificationIds, true);
        inst.status = 'expired';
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
  await sendNotification(settings, 'in', place, 'test', { now: true }, false);
  await withStateLock(async () => {
    const state = await loadState();
    addLog(state, 'test', `${settings.language} / ${place}`);
    await saveState(state);
  });
}

export async function getCurrentCoords(): Promise<{ latitude: number; longitude: number }> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') throw new Error('fg');
  // 실내에서 GPS가 오래 걸릴 수 있어 20초 제한, 실패하면 최근 위치(5분 이내)를 사용
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 20000));
  const pos = await Promise.race([
    Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(() => null),
    timeout,
  ]);
  const p =
    pos ??
    (await Location.getLastKnownPositionAsync({ maxAge: 5 * 60 * 1000, requiredAccuracy: 200 }).catch(() => null));
  if (!p) throw new Error('locate');
  return {
    latitude: Number(p.coords.latitude.toFixed(6)),
    longitude: Number(p.coords.longitude.toFixed(6)),
  };
}
