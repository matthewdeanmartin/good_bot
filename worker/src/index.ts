import { courierMail } from './courier';
import { app } from './app';
import { enqueueTick, poll } from './cron/prep';
import type { Job } from './cron/pages';
import { pollingState } from './cron/window';
import { notify } from './mcp/events';
import { answerBell, syncBells } from './push';
import type { Ring, Sync } from './push';

/** Sent after a tick's polls, to tell the agent once about all of them. */
interface Notify {
  notify: number;
}
type Task = Job | Notify | Ring | Sync;

/**
 * The Worker entry module. It must export only handlers: workerd treats every
 * named export here as an entrypoint (test/entry.spec.ts guards this).
 */
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env) {
    const now = Math.floor(event.scheduledTime / 1000);
    const deps = {
      fetch: (url: string, init?: RequestInit) => fetch(url, init),
      now: () => now,
    };
    const state = await pollingState(env, now);
    const polling = state === 'on';
    if (polling) await courierMail(env, deps);
    await enqueueTick(
      env.DB,
      (jobs) => env.PREP_QUEUE.sendBatch(jobs.map((body) => ({ body }))),
      now,
      polling,
    );
    if (state === 'paused') return;
    // Renews and removes push registrations. Mostly local reads.
    await syncBells(env, deps);
    // Retries a failed callback, polling or not.
    const owed = await env.DB.prepare(
      'SELECT 1 FROM event_subscriptions WHERE pending IS NOT NULL AND retry_at<=? AND expires_at>? LIMIT 1',
    )
      .bind(now, now)
      .first();
    if (polling || owed)
      await env.PREP_QUEUE.send({ notify: now }, { delaySeconds: polling ? 60 : 0 });
  },
  async queue(batch: MessageBatch<Task>, env: Env) {
    const deps = {
      fetch: (url: string, init?: RequestInit) => fetch(url, init),
      now: () => Math.floor(Date.now() / 1000),
    };
    for (const message of batch.messages) {
      const task = message.body;
      if ('ring' in task) await answerBell(env, deps, task);
      else if ('sync' in task) await syncBells(env, deps);
      else if (!('notify' in task)) await poll(env, task, deps);
      else if ((await pollingState(env, deps.now())) !== 'paused') await notify(env, deps);
      message.ack();
    }
  },
} satisfies ExportedHandler<Env, Task>;
