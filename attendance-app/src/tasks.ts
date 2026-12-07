/**
 * 백그라운드 태스크 정의.
 * 앱이 백그라운드/종료 상태에서 깨어날 때는 화면 컴포넌트가 없으므로
 * 반드시 앱 진입점(index.ts)에서 가장 먼저 import 되어야 합니다.
 */
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

import { GEOFENCE_TASK, LOCATION_TASK, processObservation } from './monitor';

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(
  LOCATION_TASK,
  async ({ data, error }) => {
    if (error || !data?.locations?.length) return;
    // 여러 개가 한꺼번에 오면 가장 최근 위치만 사용
    const latest = data.locations.reduce((a, b) => (b.timestamp > a.timestamp ? b : a));
    await processObservation(
      {
        kind: 'coords',
        coords: {
          latitude: latest.coords.latitude,
          longitude: latest.coords.longitude,
          accuracy: latest.coords.accuracy,
        },
      },
      'location',
    );
  },
);

TaskManager.defineTask<{ eventType: Location.GeofencingEventType; region: Location.LocationRegion }>(
  GEOFENCE_TASK,
  async ({ data, error }) => {
    if (error || !data?.region?.identifier) return;
    const placeId = data.region.identifier;
    if (data.eventType === Location.GeofencingEventType.Enter) {
      await processObservation({ kind: 'enter', placeId }, 'geofence');
    } else if (data.eventType === Location.GeofencingEventType.Exit) {
      await processObservation({ kind: 'exit', placeId }, 'geofence');
    }
  },
);
