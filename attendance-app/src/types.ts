import type { LangCode } from './i18n';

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
  /** 화면과 알림에 함께 쓰는 언어 */
  language: LangCode;
  places: Place[];
  windows: TimeWindow[];
  /** 감시 켜짐 여부 */
  monitoring: boolean;
  /** "인식 완료"를 누를 때까지 다시 울리는 간격(분) */
  repeatMinutes: number;
}

/** expired: 확인 없이 시간 범위 끝 + 3시간이 지나 자동으로 울림을 멈춤 */
export type InstanceStatus = 'scheduled' | 'notified' | 'acked' | 'expired';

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
  /** 반복 트리거(확인할 때까지 계속)로 전환됐는지 */
  repeating?: boolean;
}

export interface LogEntry {
  at: number;
  type: 'notified' | 'scheduled' | 'cancelled' | 'acked' | 'expired' | 'test' | 'error';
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
