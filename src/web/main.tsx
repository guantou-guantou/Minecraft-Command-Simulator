import { installPlatform } from '../ui/platform.ts';
import { createCommonHost } from '../plugins/common.ts';
import { mount } from '../ui/mount.tsx';
import { createWebPlatform } from './platform.ts';

// The web build: the common plugins only (no importer), the browser shell instead of the desktop preload.
installPlatform(createWebPlatform());
mount(createCommonHost());
