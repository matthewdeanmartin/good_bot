/**
 * Worker secrets, set with `make secrets` (never in wrangler.toml), so
 * `wrangler types` can't see them. Declared optional: readOwnerConfig() treats a
 * missing one as "owner API unconfigured" and answers 503 instead of crashing.
 *
 * Both the global `Env` and `Cloudflare.Env` are augmented, because the
 * generated file declares them separately.
 */
interface Env {
  OWNER_ACTORS?: string;
  TOKEN_MASTER_KEY?: string;
}

declare namespace Cloudflare {
  interface Env {
    OWNER_ACTORS?: string;
    TOKEN_MASTER_KEY?: string;
  }
}
