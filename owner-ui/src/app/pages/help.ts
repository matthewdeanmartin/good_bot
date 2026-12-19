import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { API_BASE } from '../core/config';

@Component({
  selector: 'app-help',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    article {
      max-width: 48rem;
      margin: auto;
    }
    h3 {
      margin-top: 2rem;
    }
    pre {
      background: #153143;
      color: #f1faf8;
      padding: 1rem;
      border-radius: 0.5rem;
      overflow: auto;
    }
    code {
      overflow-wrap: anywhere;
    }
    aside {
      border-left: 0.3rem solid #11635e;
      background: #eef7f5;
      padding: 0.75rem 1rem;
    }
    aside p {
      margin: 0.3rem 0;
    }
    fieldset {
      display: flex;
      gap: 1rem;
      flex-wrap: wrap;
    }
    summary {
      cursor: pointer;
      font-weight: 600;
      padding: 0.5rem 0;
    }
    .warning {
      color: #902338;
    }
  `,
  template: `
    <article>
      <a routerLink="/">← Back to Good Bot</a>
      <h2>Deploy Good Bot to Cloudflare</h2>
      <p>
        The admin site stays on this computer. Cloudflare runs the Worker, stores account data in D1
        and queues inbox checks every 15 minutes.
      </p>
      <aside>
        <p>
          <strong>This site currently uses</strong> <code>{{ api }}</code>
        </p>
        <p>
          You can read this guide while signed out or while the Worker is offline. No commands run
          from this page.
        </p>
      </aside>
      <h3>1. Prepare locally</h3>
      <p>
        Open Git Bash at the repository root. Use Node 26, npm 12, GNU Make, Go and uv. On a fresh
        checkout, run <code>make install</code> first.
      </p>
      <pre>
make check
make test-integration
make audit</pre>
      <p>
        These checks include deployment dry runs and local Mastodon mocks. They do not publish the
        Worker. Run <code>make cf-login</code> to authorize Wrangler in your browser, then
        <code>make cf-whoami</code> to confirm the Cloudflare account.
      </p>

      <h3>2. Choose a destination</h3>
      <fieldset>
        <legend>Show commands for</legend>
        <label
          ><input
            type="radio"
            name="destination"
            [checked]="!production()"
            (change)="production.set(false)"
          />
          Staging</label
        >
        <label
          ><input
            type="radio"
            name="destination"
            [checked]="production()"
            (change)="production.set(true)"
          />
          Production</label
        >
      </fieldset>
      @let flag = production() ? '' : ' ENV=staging';
      @let prefix = production() ? '' : 'env.staging.';
      <p aria-live="polite">
        Worker <code>{{ production() ? 'good-bot' : 'good-bot-staging' }}</code> · Database
        <code>{{ production() ? 'good_bot' : 'good_bot_staging' }}</code> · Queue
        <code>{{ production() ? 'good-bot-prep' : 'good-bot-prep-staging' }}</code>
      </p>
      <p class="warning">
        <strong>Omitting ENV selects production.</strong> This selector changes the examples only.
        Use separate databases, queues and keys for each environment.
      </p>
      <h3>3. Create the resources once</h3>
      <p>The next commands change your Cloudflare account. Skip resources that already exist.</p>
      <pre>
make setup-db{{ flag }}
make setup-queue{{ flag }}</pre>
      <p>
        In <code>worker/wrangler.toml</code>, replace the all-zero <code>database_id</code> under
        <code>[[{{ prefix }}d1_databases]]</code> with the ID Cloudflare printed.
      </p>
      <p>
        Under <code>[{{ prefix }}vars]</code>, set <code>MCP_REDIRECT_URI</code> to the exact HTTPS
        OAuth callback provided by your agent client. Good Bot accepts one registered callback.
        Leave it blank to keep agent authorization disabled until you have it.
      </p>
      <p>
        Keep <code>OWNER_UI_ORIGIN</code> set to <code>https://goodbot.local</code> and
        <code>ALLOW_HTTP_LOOPBACK</code> set to <code>false</code>. The admin sign-in callback at
        <code>/callback</code> is separate from the agent callback.
      </p>

      <h3>4. Set the Worker secrets once</h3>
      <p>
        Run <code>make master-key</code> in a private terminal. Save the generated key in your
        password manager. Replacing it makes existing encrypted account credentials unreadable.
      </p>
      <pre>
make secrets{{ flag }}
make secrets-list{{ flag }}</pre>
      <p>
        At the first prompt enter <code>OWNER_ACTORS</code> as your full Mastodon handle, for
        example <code>me&#64;example.social</code>. At the second enter the saved
        <code>TOKEN_MASTER_KEY</code>. The list command verifies the names. Local
        <code>.dev.vars</code> values stay on your computer.
      </p>
      <p>
        Wrangler can publish a new Worker version with each secret update. Skip this step on routine
        releases. Keep secret values out of source files, chat and screenshots.
      </p>

      <h3>5. Deploy and check the Worker</h3>
      <pre>make deploy{{ flag }}</pre>
      <p>
        This runs the checks, applies remote D1 migrations and publishes the Worker. Save the HTTPS
        origin Wrangler prints. Open <code>/health</code> on that origin and verify the status is
        <code>ok</code>, the environment is
        <strong>{{ production() ? 'production' : 'staging' }}</strong> and the schema has a version.
      </p>

      <h3>6. Connect the local admin site</h3>
      <p>
        Sign out before switching Workers. Replace the example URL below with the printed origin,
        without a path. Run the build on this computer.
      </p>
      <pre>make site-build WORKER_ORIGIN=https://your-worker.example</pre>
      <p>
        If the site is already running, reload this page and check the API address above. Otherwise
        start it with <code>make site</code>. Open <code>https://goodbot.local</code> and sign in.
        Enroll accounts separately in each environment. Start read-only and verify search and grant
        revocation before enabling Courier.
      </p>
      <p>
        For an MCP client use <code>/mcp/look</code>, <code>/mcp/secretary</code> or
        <code>/mcp/courier</code> on the Worker origin. Use the full endpoint as the OAuth resource,
        client ID <code>good_bot_dot</code> and S256 PKCE. Authorize each connection separately.
      </p>

      <h3>Later changes and troubleshooting</h3>
      <details>
        <summary>ChatGPT reports “No tools available”</summary>
        <p>
          Open Good Bot in ChatGPT Plugins and select Refresh. For Look, the server URL and OAuth
          resource both end in <code>/mcp/look</code>. Choose User-Defined OAuth Client, ID
          <code>good_bot_dot</code>, no secret and token endpoint authentication <code>none</code>.
          Leave the scope fields blank.
        </p>
        <p>
          Look should list accounts, read, thread, who and search. Check Audit for
          <code>mcp.initialize</code> and <code>mcp.tools.list</code>. Anonymous discovery does not
          increase the connection count. A successful <code>mcp.tools.call</code> for accounts
          confirms an authenticated call.
        </p>
      </details>
      <details>
        <summary>When do I need another deployment?</summary>
        <p>
          Batch Worker code, migration and configuration changes into one
          <code>make deploy{{ flag }}</code
          >. For admin-only edits repeat the site build with the same Worker origin. Account
          connections, grant revocation and recipient review happen in the UI.
        </p>
      </details>
      <details>
        <summary>“That account is not one of the owner accounts”</summary>
        <p>
          Check the API address above. For a local Worker, update <code>OWNER_ACTORS</code> in
          <code>worker/.dev.vars</code> and restart <code>make site-api</code>. For Cloudflare,
          check the selected Worker's owner secret. Use the account’s actual username and sign-in
          server. Preserve the existing master key.
        </p>
      </details>
      <details>
        <summary>How do I switch back to local development?</summary>
        <p>
          Sign out, run <code>make site-build</code> with no remote origin set, start
          <code>make site-api</code> if needed and reload the site. The local API should be
          <code>http://127.0.0.1:8787</code>.
        </p>
      </details>
      <p>
        Cloudflare documentation ·
        <a href="https://developers.cloudflare.com/workers/wrangler/environments/">Environments</a>
        · <a href="https://developers.cloudflare.com/workers/configuration/secrets/">Secrets</a> ·
        <a href="https://developers.cloudflare.com/d1/reference/migrations/">D1 migrations</a> ·
        <a href="https://developers.cloudflare.com/queues/get-started/">Queues</a>
      </p>
    </article>
  `,
})
export class HelpPage {
  protected readonly api = inject(API_BASE);
  protected readonly production = signal(false);
}
