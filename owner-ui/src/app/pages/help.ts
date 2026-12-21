import { Notice } from '../ui/notice';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { API_BASE } from '../core/config';

@Component({
  selector: 'app-help',
  imports: [RouterLink, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article>
      <a class="usa-link" routerLink="/">← Back to Good Bot</a>
      <h2>Deploy Good Bot to Cloudflare</h2>
      <p>
        The admin site stays on this computer. Cloudflare runs the Worker, stores account data in D1
        and queues inbox checks every 15 minutes.
      </p>
      <app-notice>
        <p>
          <strong>This site currently uses</strong> <code>{{ api }}</code>
        </p>
        <p>
          You can read this guide while signed out or while the Worker is offline. No commands run
          from this page.
        </p>
      </app-notice>
      <h3>1. Prepare locally</h3>
      <p>
        For a personal installation, use Bash (Git Bash on Windows), Node 26, npm 12, Git, GNU Make
        and mkcert. Run <code>make personal-install</code>, then <code>make cf-login</code>. For the
        full contributor checks below, add Go and uv and run <code>make install</code>.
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
      <fieldset class="usa-fieldset">
        <legend>Show commands for</legend>
        <div class="usa-radio">
          <input
            class="usa-radio__input"
            id="Staging"
            type="radio"
            name="destination"
            [checked]="!production()"
            (change)="production.set(false)"
          /><label class="usa-radio__label" for="Staging">Staging</label>
        </div>
        <div class="usa-radio">
          <input
            class="usa-radio__input"
            id="Production"
            type="radio"
            name="destination"
            [checked]="production()"
            (change)="production.set(true)"
          /><label class="usa-radio__label" for="Production">Production</label>
        </div>
      </fieldset>
      @let flag = production() ? '' : ' ENV=staging';

      <p aria-live="polite">
        Worker <code>{{ production() ? 'good-bot' : 'good-bot-staging' }}</code> · Database
        <code>{{ production() ? 'good_bot' : 'good_bot_staging' }}</code> · Queue
        <code>{{ production() ? 'good-bot-prep' : 'good-bot-prep-staging' }}</code>
      </p>
      <app-notice kind="warning">
        <strong>Omitting ENV selects production.</strong> This selector changes the examples only.
        Use separate databases, queues and keys for each environment.
      </app-notice>
      <h3>3. Create the resources once</h3>
      <p>The next commands change your Cloudflare account. Skip resources that already exist.</p>
      @if (!production()) {
        <p>
          For a new installation run <code>make provision ENV=staging</code>. This creates the
          database and queue and saves an ignored local profile. Skip the manual steps below.
        </p>
      }
      <p>
        For manual setup create only missing resources. Use the database UUID when configuring the
        profile.
      </p>
      <pre>
make setup-db{{ flag }}
make setup-queue{{ flag }}
make configure{{ flag }}</pre>
      <p>
        Use <code>https://goodbot.localhost:8843</code> for the portable console or
        <code>https://goodbot.local</code> for the named site. Register each client ID with its
        exact HTTPS OAuth callback. Leave the client list empty to disable agent authorization. Use
        <code>make configure{{ flag }}</code> and redeploy to change it.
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
      @if (!production()) {
        <p>
          For a personal installation run <code>make personal-deploy ENV=staging</code>. For a full
          contributor installation use the following command instead.
        </p>
      }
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
        trust your local mkcert CA, run <code>make site-cert</code> and start
        <code>make portable</code> for https://goodbot.localhost:8843 or <code>make site</code> for
        the named site. Sign in at the origin you configured. Enroll accounts separately in each
        environment. Start read-only and verify search and grant revocation before allowing Dot to
        send messages.
      </p>
      <p>
        Connect once using <code>/mcp/look</code> on the Worker origin. Use the full endpoint as the
        OAuth resource, your registered client ID (for example <code>good_bot_dot</code>) and S256
        PKCE. New connections start with Look. In Dot connections, choose Secretary for notification
        review or Courier for private messages and save the role. Keep the same URL. Configure
        approved recipients separately under Courier account.
      </p>

      <h3>Later changes and troubleshooting</h3>
      <details>
        <summary>ChatGPT reports “No tools available”</summary>
        <p>
          Open Good Bot in ChatGPT Plugins and select Refresh. For Look, the server URL and OAuth
          resource both end in <code>/mcp/look</code>. Choose User-Defined OAuth Client, your
          registered ID, no secret and token endpoint authentication <code>none</code>. Leave the
          scope fields blank.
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
        <a class="usa-link" href="https://developers.cloudflare.com/workers/wrangler/environments/"
          >Environments</a
        >
        ·
        <a class="usa-link" href="https://developers.cloudflare.com/workers/configuration/secrets/"
          >Secrets</a
        >
        ·
        <a class="usa-link" href="https://developers.cloudflare.com/d1/reference/migrations/"
          >D1 migrations</a
        >
        ·
        <a class="usa-link" href="https://developers.cloudflare.com/queues/get-started/">Queues</a>
      </p>
    </article>
  `,
})
export class HelpPage {
  protected readonly api = inject(API_BASE);
  protected readonly production = signal(false);
}
