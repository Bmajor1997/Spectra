import { invoke } from '@tauri-apps/api/core';
import type { CiReport } from './types';

export function read_ci(repoId: string, query?: { pr?: number; run?: number; polling: boolean }) {
  return invoke<CiReport>('ci_failures', { repoId, query });
}

export function view_job(repoId: string, job: number) {
  return invoke<void>('ci_open_job', { repoId, job });
}
