import { Notice } from '../ui/notice';
import { feedback } from '../core/feedback';
import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Browser } from '../core/browser';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import { ApiError, OwnerApi } from '../core/owner-api.service';

const MESSAGES: Readonly<Record<string, string>> = {
  not_owner: 'That account is not one of the owner accounts.',
  excess_scopes: 'The instance granted more than good_bot may hold. Nothing was saved.',
  missing_scopes: 'The instance granted less than these capabilities need. Nothing was saved.',
  scopes_unverifiable:
    'That instance cannot say what good_bot would be allowed to do (it needs Mastodon 4.3 or newer). Nothing was saved.',
  already_connected: 'That account is already connected.',
  label_taken: 'Another account already uses that label.',
  not_a_local_account: 'That is not an account on this instance.',
  upstream_unauthorized: 'The instance did not accept the token.',
};

/** Where the instance sends the browser back: finishes sign-in or connect. */
@Component({
  selector: 'app-callback',
  imports: [RouterLink, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as message) {
      <h2>That didn't work</h2>
      <app-notice kind="error">{{ message }}</app-notice>
      <a class="usa-link" routerLink="/">Back</a>
    } @else {
      <p role="status">Finishing with your instance…</p>
    }
  `,
})
export class CallbackPage implements OnInit {
  private readonly oauth = inject(MastodonOAuth);
  private readonly api = inject(OwnerApi);
  private readonly router = inject(Router);
  private readonly browser = inject(Browser);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    void this.finish();
  }

  async finish(): Promise<void> {
    const params = new URLSearchParams(this.browser.search());
    try {
      const done = await this.oauth.complete(params);
      if (done.purpose === 'courier') {
        try {
          await this.api.courier({ instance: done.instance.host, access_token: done.accessToken });
        } catch (err) {
          await this.oauth.revoke(done.instance, done.client, done.accessToken);
          throw err;
        }
        await this.router.navigateByUrl('/courier');
        return;
      }
      if (done.purpose === 'sign-in') {
        await this.api.createSession(done.instance.host, done.accessToken);
        await this.oauth.revoke(done.instance, done.client, done.accessToken);
      } else {
        await this.api.connectAccount({
          instance: done.instance.host,
          access_token: done.accessToken,
          label: done.connect.label,
          purpose: done.connect.purpose,
          capabilities: done.connect.capabilities,
          client_id: done.client.client_id,
          client_secret: done.client.client_secret,
        });
      }
      const pending = this.browser.session.getItem('pending_mcp');
      this.browser.session.removeItem('pending_mcp');
      await this.router.navigateByUrl(
        done.purpose === 'sign-in' && pending ? '/authorize?' + pending : '/accounts',
      );
    } catch (err) {
      this.error.set(
        err instanceof ApiError ? (MESSAGES[err.code] ?? `Error: ${err.code}`) : feedback(err),
      );
    }
  }
}
