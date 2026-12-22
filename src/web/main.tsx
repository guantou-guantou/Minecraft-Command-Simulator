import { installPlatform } from '../ui/platform.ts';
import { createCommonHost } from '../plugins/common.ts';
import { mount } from '../ui/mount.tsx';
import { createWebPlatform } from './platform.ts';

// The web build: the common plugins only (no importer), the browser shell instead of the desktop preload.
installPlatform(createWebPlatform());
// iOS zooms the page into every field with small text. This stops only that: iOS still lets the user zoom by hand.
if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
  const meta = document.querySelector<HTMLMetaElement>('meta[name=viewport]');
  if (meta) meta.content += ', maximum-scale=1';
}
mount(createCommonHost());
