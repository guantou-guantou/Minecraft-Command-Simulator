import { createContext } from 'react';
import type { ImportArtifact } from '../project/preview.ts';

/** One-shot file selection scoped to a document. Never starts an import. */
export const ImportTransfer = createContext<{
  pending?: ImportArtifact;
  send: (artifact: ImportArtifact) => void;
  finish: () => void;
} | null>(null);
