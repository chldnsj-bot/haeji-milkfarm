import type { LangCode, UiLang } from './i18n';

/** 근태 리더기가 있는 장소(지오펜스) */
export interface Place {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  /** 반경(m) */
  radius: number;
}

/** in: 출근, out: 퇴근, other: 기타(점심 등) */
export type WindowKind = 'in' | 'out' | 'other';

/** 알림을 보낼 시간 범위 */
export interface TimeWindow {
  id: string;
  kind: WindowKind;
  /** "HH:MM" (24시간). start > end 이면 자정을 넘기는 범위 */
  start: string;
  end: string;
  /** 0=일 ... 6=토 */
  days: number[];
  enabled: boolean;
}

export interface Settings {
  /** 알림(근무자용) 언어 */
  language: LangCode;
  /** 설정 화면(관리자용) 언어 */
  uiLanguage: UiLang;
  places: Place[];
  windows: TimeWindow[];
  /** 감시 켜짐 여부 */
  monitoring: boolean;
  /** 다시 알림 간격(분). 0 = 끔 */
  repeatMinutes: number;
  /** 다시 알림 최대 횟수 */
  maxRepeats: number;
}

export type InstanceStatus = 'scheduled' | 'notified' | 'acked';

/** 시간 범위 1회(특정 날짜의 출근 시간대 등)에 대한 알림 상태 */
export interface InstanceState {
  status: InstanceStatus;
  windowId: string;
  kind: WindowKind;
  placeId: string;
  placeName: string;
  /** 첫 알림이 (예정)발송되는 시각, epoch ms */
  at: number;
  /** 시간 범위 종료 시각, epoch ms */
  endAt: number;
  /** OS에 예약된 알림 id 목록(첫 알림 + 다시 알림) */
  notificationIds: string[];
}

export interface LogEntry {
  at: number;
  type: 'notified' | 'scheduled' | 'cancelled' | 'acked' | 'test' | 'error';
  message: string;
}

export interface LastCheck {
  at: number;
  /** 가장 가까운 장소 이름과 거리(m) */
  nearestPlace?: string;
  distance?: number;
  inside: boolean;
  source: 'location' | 'geofence' | 'manual';
}

export interface RuntimeState {
  instances: Record<string, InstanceState>;
  log: LogEntry[];
  lastCheck?: LastCheck;
}

export interface Coords {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
}
