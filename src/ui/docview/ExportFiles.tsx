import { exportAllCommands, exportAllManifest, exportFunctionFiles } from '../../export.ts';
import { platform } from '../platform.ts';
import type { FileActions } from '../DocView.tsx';
import { guardFunctions } from '../functionsGuard.ts';
import { useT } from '../I18n.tsx';
import type { SimState } from './useSimulation.ts';

export function ExportFiles({ s, files }: { s: SimState; files: FileActions }) {
  const t = useT();
  const { program, checked } = s;
  const commands = () => checked.flatMap((c) => c.nodes.map((n) => n.command));
  return (
    <div className="exportbar">
      <button disabled={!checked.length} onClick={async () => { if (await guardFunctions(program, commands(), t)) files.exportText(checked.length === 1 ? `${checked[0].name}.txt` : 'chains.txt', exportAllCommands(checked)); }}>{t('tb.exportCommands')}</button>
      <button disabled={!checked.length} onClick={async () => { if (await guardFunctions(program, commands(), t)) files.exportText(checked.length === 1 ? `${checked[0].name}.manifest.txt` : 'chains.manifest.txt', exportAllManifest(checked)); }}>{t('tb.exportManifest')}</button>
      {platform?.caps.exportFolder && <button disabled={!program.functions.length} onClick={() => void platform?.exportFolder(exportFunctionFiles(program))}>{t('tb.exportFunctions')}</button>}
    </div>
  );
}
