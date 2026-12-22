import { anyFile } from './files.ts';
import type { DirHandle } from './project/folder.ts';

/** The File System Access API (Chromium-based browsers): write a file back where it was opened. Elsewhere these are undefined. */

export interface FileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  isSameEntry(other: FileHandle): Promise<boolean>;
  queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
  createWritable(): Promise<{ write(data: string | BufferSource | Blob): Promise<void>; close(): Promise<void> }>;
}

interface PickerType { description: string; accept: Record<string, string[]> }

type Picker = {
  showOpenFilePicker?: (o: { types?: PickerType[]; multiple?: boolean }) => Promise<FileHandle[]>;
  showSaveFilePicker?: (o: { suggestedName?: string; types?: PickerType[] }) => Promise<FileHandle>;
  showDirectoryPicker?: (o: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<DirHandle>;
};

export const SCRIPT_TYPES: PickerType[] = [{ description: 'MC Command Simulator script', accept: { 'text/plain': ['.mcsim', '.txt', '.mcfunction'] } }];

export const canOpen = () => typeof (window as Picker).showOpenFilePicker === 'function';
export const canPickFolder = () => typeof (window as Picker).showDirectoryPicker === 'function';
export const canSave = () => typeof (window as Picker).showSaveFilePicker === 'function';

const aborted = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** The picked file, or null when the picker was closed. */
export async function openPicker(): Promise<FileHandle | null> {
  try {
    const [h] = await (window as Picker).showOpenFilePicker!(anyFile() ? {} : { types: SCRIPT_TYPES });
    return h ?? null;
  } catch (e) {
    if (aborted(e)) return null;
    throw e;
  }
}

/**
 * Where to save, or null when the picker was closed. The browser opens it only shortly after a click or key press; when that has run
 * out (a permission prompt uses it up), `askClick` must get a new click from the user (false: cancelled) and the picker is tried once more.
 */
export const savePicker = (suggestedName: string, askClick: () => Promise<boolean>): Promise<FileHandle | null> =>
  withClick(() => (window as Picker).showSaveFilePicker!({ suggestedName, types: SCRIPT_TYPES }), askClick);

/** A project folder to read and write, or a resource pack folder to read; null when the picker was closed (`askClick` as above). */
export const folderPicker = (askClick: () => Promise<boolean>, what: 'project' | 'pack' = 'project'): Promise<DirHandle | null> =>
  withClick(() => (window as Picker).showDirectoryPicker!({ id: `mccs-${what}`, mode: what === 'project' ? 'readwrite' : 'read' }), askClick);

async function withClick<T>(pick: () => Promise<T>, askClick: () => Promise<boolean>): Promise<T | null> {
  try {
    try {
      return await pick();
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'SecurityError')) throw e;
      return (await askClick()) ? await pick() : null;
    }
  } catch (e) {
    if (aborted(e)) return null;
    throw e;
  }
}

/** Writes the text; asks for permission first when the browser needs it (a reloaded page must ask again). False when refused. */
export async function writeText(h: FileHandle, text: string): Promise<boolean> {
  if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    if (!h.requestPermission || (await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return false;
  }
  const w = await h.createWritable();
  await w.write(text);
  await w.close();
  return true;
}
