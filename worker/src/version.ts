export const SERVICE = 'good_bot';
export const VERSION = '0.14.0';

export function buildInfo(env: Env) {
  return {
    service: SERVICE,
    version: VERSION,
    environment: env.ENVIRONMENT,
    build_id: env.WORKER_VERSION.id,
    built_at: env.WORKER_VERSION.timestamp,
  };
}
