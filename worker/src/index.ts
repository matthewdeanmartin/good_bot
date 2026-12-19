import { tickCourier } from './courier';
import { app } from './app';
import { enqueueTick, poll } from './cron/prep';
import type { Job } from './cron/pages';

/**
 * The Worker entry module. It must export only handlers: workerd treats every
 * named export here as an entrypoint (test/entry.spec.ts guards this).
 */
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env) {
    await tickCourier(env, {
      fetch: (url, init) => fetch(url, init),
      now: () => Math.floor(event.scheduledTime / 1000),
    });
    await enqueueTick(
      env.DB,
      (jobs) => env.PREP_QUEUE.sendBatch(jobs.map((body) => ({ body }))),
      Math.floor(event.scheduledTime / 1000),
    );
  },
  async queue(batch: MessageBatch<Job>, env: Env) {
    for (const message of batch.messages) {
      await poll(env, message.body, {
        fetch: (url, init) => fetch(url, init),
        now: () => Math.floor(Date.now() / 1000),
      });
      message.ack();
    }
  },
} satisfies ExportedHandler<Env, Job>;
