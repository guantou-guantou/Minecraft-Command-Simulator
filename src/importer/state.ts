/**
 * Where the importer keeps small state files, and the risk-control cooldown that both the command line and
 * the app respect. The app points `NC_STATE_DIR` at its user-data folder; a plain command line run falls back
 * to a folder in the user's home directory. Nothing here is a path of one particular machine.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const stateDir = (): string => process.env.NC_STATE_DIR || join(homedir(), '.mcsim-importer');

const ensureDir = (): string => {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  return dir;
};

export const RISK_FILE = 'importer-risk-blocked';
export const riskMarkerPath = (): string => join(stateDir(), RISK_FILE);
export const riskCooldownMs = (): number => Number(process.env.NC_RISK_COOLDOWN_MS ?? 30 * 60 * 1000);

/** Milliseconds of cooldown left after the last risk-control hit, or 0. */
export const riskRemainingMs = (now = Date.now()): number => {
  try {
    return Math.max(0, riskCooldownMs() - (now - statSync(riskMarkerPath()).mtimeMs));
  } catch {
    return 0;
  }
};

export const recordRiskHit = (detail: string): void => {
  try {
    ensureDir();
    writeFileSync(riskMarkerPath(), `${new Date().toISOString()}\t${detail.slice(0, 300)}\n`, { mode: 0o600 });
  } catch {
    /* 写不进去也不影响主流程 */
  }
};

export const clearRisk = (): void => rmSync(riskMarkerPath(), { force: true });

/** The command line keeps its device and key in plain files (it is a developer tool); the app never uses these. */
export const cliFile = (name: string): string => join(ensureDir(), name);
export const readCliJson = <T>(name: string): T | null => {
  try {
    return existsSync(cliFile(name)) ? (JSON.parse(readFileSync(cliFile(name), 'utf8')) as T) : null;
  } catch {
    return null;
  }
};
export const writeCliJson = (name: string, value: unknown): void => {
  writeFileSync(cliFile(name), JSON.stringify(value, null, 2), { mode: 0o600 });
  try {
    chmodSync(cliFile(name), 0o600);
  } catch {
    /* Windows */
  }
};
