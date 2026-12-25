import { createHost } from '../plugins/builtin.ts';
import { mount } from './mount.tsx';
import { UpdateBar } from './UpdateBar.tsx';

mount(createHost(), <UpdateBar />);
