import { Notice } from '../ui/notice';
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { API_BASE } from '../core/config';

@Component({
  selector: 'app-help-topic',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'usa-accordion usa-accordion--bordered' },
  styles: ':host { display:block; }',
  template: `
    <h4 class="usa-accordion__heading">
      <button
        type="button"
        class="usa-accordion__button"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="panel()"
        (click)="open.set(!open())"
      >
        {{ question() }}
      </button>
    </h4>
    <div class="usa-accordion__content" [id]="panel()" [hidden]="!open()"><ng-content /></div>
  `,
})
class HelpTopic {
  readonly question = input.required<string>();
  readonly panel = input.required<string>();
  readonly open = signal(false);
}

@Component({
  selector: 'app-help',
  imports: [Notice, HelpTopic],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Deploy Good Bot to Cloudflare</h2>
    <p>
      Run these commands in Bash from the repository root. The console runs locally. Cloudflare
      hosts the Worker, D1 database and queue.
    </p>
    <app-notice heading="Current Worker">
      <code>{{ api }}</code>
      <p>This guide works offline while the console is running. No sign-in required.</p>
    </app-notice>
    <h3>1. Prepare locally</h3>
    <p>Install Git, Node 26, npm 12, GNU Make and mkcert. Use Git Bash on Windows.</p>
    <pre>
make personal-install
make cf-login
make cf-whoami</pre>
    <p>
      Check the Cloudflare account before continuing. Contributors also need Go and uv. Run
      <code>make install</code> for full checks.
    </p>
    <section class="panel">
      <h3>2. Choose a destination</h3>
      <fieldset class="usa-fieldset">
        <legend class="usa-legend">Show commands for</legend>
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
    </section>
    <h3>3. Create resources and save your settings</h3>
    @if (!production()) {
      <p>
        New installation? Run <code>make provision ENV=staging</code> to create D1 and the queue.
        The wizard also saves your settings. Skip the manual commands below.
      </p>
    }
    <p>For manual setup, create only missing resources. Configure with the database UUID.</p>
    <pre>
make setup-db{{ flag }}
make setup-queue{{ flag }}
make configure{{ flag }}</pre>
    <p>
      Choose https://goodbot.localhost:8843 or https://goodbot.local. Register each client ID and
      its exact HTTPS callback. Leave the list empty to disable agent access. Reconfigure and
      redeploy to add clients later.
    </p>

    <h3>4. Set secrets once</h3>
    <p>
      Run <code>make master-key</code> privately and save the key in a password manager. Replacing
      it makes stored credentials unreadable. Skip this step for updates.
    </p>
    <pre>
make secrets{{ flag }}
make secrets-list{{ flag }}</pre>
    <p>
      For OWNER_ACTORS enter your handle, such as me&#64;example.social. For TOKEN_MASTER_KEY enter
      the saved key. Wrangler may create a Worker or publish a version.
    </p>

    <h3>5. Publish and verify</h3>
    @if (!production()) {
      <p>
        Personal setup uses <code>make personal-deploy ENV=staging</code>. For the full contributor
        checks and deployment use the command below.
      </p>
    }
    <pre>make deploy{{ flag }}</pre>
    <p>
      After checks and migrations, open <code>/health</code> on the printed Worker URL. Verify
      status <strong>ok</strong> and environment
      <strong>{{ production() ? 'production' : 'staging' }}</strong>.
    </p>

    <h3>6. Connect the console</h3>
    <p>Sign out before switching Workers. Replace the example with your HTTPS origin.</p>
    <pre>make site-build WORKER_ORIGIN=https://your-worker.example</pre>
    <p>
      Reload a running console. For first use trust the local mkcert CA, run
      <code>make site-cert</code>, then <code>make portable</code> for port 8843 or
      <code>make site</code> for goodbot.local. Sign in and link an account.
    </p>
    <p>
      Connect your agent at <code>/mcp/look</code> on the Worker. Start read-only. Change roles in
      Dot connections. Review recipients under Courier account.
    </p>

    <h3>Troubleshooting</h3>
    <app-help-topic panel="missing-tools" question="ChatGPT reports “No tools available”">
      <p>
        Refresh the plugin. Use the full Worker URL ending in /mcp/look for both server and
        resource. Choose User-Defined OAuth Client with your registered ID, S256 PKCE, token
        authentication none and empty secret and scopes. Verify accounts succeeds in Audit.
      </p>
    </app-help-topic>
    <app-help-topic panel="redeploy" question="When should I redeploy?">
      <p>
        Redeploy Worker code, migrations or configuration together. For console edits repeat the
        site build and reload. Account and role changes apply immediately.
      </p>
    </app-help-topic>
    <app-help-topic panel="owner-login" question="Mastodon returned the wrong owner">
      <p>
        Check the current Worker and sign in with your owner account instead of the courier. Verify
        OWNER_ACTORS in Cloudflare or in worker/.dev.vars for local development.
      </p>
    </app-help-topic>
    <app-help-topic panel="local-development" question="How do I return to local development?">
      <p>
        Sign out, run <code>make site-build</code> without a remote origin and start
        <code>make site-api</code>. Reload and verify http://127.0.0.1:8787.
      </p>
    </app-help-topic>
    <h3>Cloudflare documentation</h3>
    <p>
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
  `,
})
export class HelpPage {
  protected readonly api = inject(API_BASE);
  protected readonly production = signal(false);
}
