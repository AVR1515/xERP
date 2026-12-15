import { Queue, Worker, type Job, type ConnectionOptions } from 'bullmq';

export const SYSTEM_QUEUE = 'system';

export type SystemJobs = { ping: { message: string } };

export function redisConnection(url = process.env.REDIS_URL ?? 'redis://localhost:6379'): ConnectionOptions {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || 6379), maxRetriesPerRequest: null };
}

export function createSystemQueue(connection: ConnectionOptions) {
  return new Queue<SystemJobs['ping']>(SYSTEM_QUEUE, { connection });
}

/** Job handlers live here; later phases register their own queues (reports, mail, posting...). */
export function createSystemWorker(connection: ConnectionOptions) {
  return new Worker<SystemJobs['ping'], { pong: string }>(
    SYSTEM_QUEUE,
    async (job: Job<SystemJobs['ping']>) => ({ pong: job.data.message }),
    { connection },
  );
}
