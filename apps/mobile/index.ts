import { registerRootComponent } from 'expo';

import App from './App';
import NativeSmokeApp from './NativeSmokeApp';

registerRootComponent(process.env.EXPO_PUBLIC_NATIVE_SMOKE === '1' ? NativeSmokeApp : App);
