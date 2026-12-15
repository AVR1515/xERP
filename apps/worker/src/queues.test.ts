import { QueueEvents } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_QUEUE, createSystemQueue, createSystemWorker, redisConnection } from './queues';

const connection = redisConnection();
const queue = createSystemQueue(connection);
const worker = createSystemWorker(connection);
const events = new QueueEvents(SYSTEM_QUEUE, { connection });

beforeAll(async () => {
  await Promise.all([worker.waitUntilReady(), events.waitUntilReady()]);
});

afterAll(async () => {
  await worker.close();
  await events.close();
  await queue.close();
});

describe('system queue', () => {
  it('enqueues and processes a job', async () => {
    const job = await queue.add('ping', { message: 'hello' });
    const result = await job.waitUntilFinished(events, 10000);
    expect(result).toEqual({ pong: 'hello' });
  }, 30000);
});
