import { registerSW } from 'virtual:pwa-register';
// Updates install in the background and apply on the next launch.
registerSW({ immediate: true });
