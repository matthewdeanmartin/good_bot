import { tickCourier } from './courier';
import { app } from './app';
import { enqueueTick, poll } from './cron/prep';
import type { Job } from './cron/pages';
import { pollingState } from './cron/window';
import { notify } from './mcp/events';

/** Sent after a tick's polls, to tell the agent once about all of them. */
interface Notify {
  notify: number;
}

/**
 * The Worker entry module. It must export only handlers: workerd treats every
 * named export here as an entrypoint (test/entry.spec.ts guards this).
 */
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env) {
    const now = Math.floor(event.scheduledTime / 1000);
    // Without someone to wake, or at night, only clean up. Tools fetch on demand.
    const polling = (await pollingState(env, now)) === 'on';
    if (polling) await tickCourier(env, { fetch: (url, init) => fetch(url, init), now: () => now });
    await enqueueTick(
      env.DB,
      (jobs) => env.PREP_QUEUE.sendBatch(jobs.map((body) => ({ body }))),
      now,
      polling,
    );
    if (polling) await env.PREP_QUEUE.send({ notify: now }, { delaySeconds: 60 });
  },
  async queue(batch: MessageBatch<Job | Notify>, env: Env) {
    const deps = {
      fetch: (url: string, init?: RequestInit) => fetch(url, init),
      now: () => Math.floor(Date.now() / 1000),
    };
    for (const message of batch.messages) {
      if (!('notify' in message.body)) await poll(env, message.body, deps);
      else if ((await pollingState(env, deps.now())) === 'on') await notify(env, deps);
      message.ack();
    }
  },
} satisfies ExportedHandler<Env, Job | Notify>;
