// 백그라운드 태스크는 반드시 가장 먼저 정의되어야 합니다.
import './src/tasks';

import { registerRootComponent } from 'expo';

import App from './App';

registerRootComponent(App);
