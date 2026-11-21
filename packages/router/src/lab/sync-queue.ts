import type { JobQueue, JobSpec } from '../ports.ts';

export function createSyncJobQueue(): JobQueue & { take(): JobSpec[] } {
  const jobs: JobSpec[] = [];
  return {
    async enqueue(job) {
      jobs.push({ ...job });
    },
    take() {
      return jobs.splice(0);
    },
  };
}
