import { createSystemWorker, redisConnection } from './queues';

const worker = createSystemWorker(redisConnection());
worker.on('failed', (job, err) => console.error(JSON.stringify({ level: 'error', job: job?.id, err: err.message })));
console.log(JSON.stringify({ level: 'info', msg: 'worker started' }));

const stop = async () => {
  await worker.close();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
