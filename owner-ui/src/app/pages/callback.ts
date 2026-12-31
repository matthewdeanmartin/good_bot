import { SessionStore } from '../core/session.store';
import { followPlan, repairPlan, courierProblem } from '../core/courier-setup';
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
  'unknown_field:courier_ok':
    'This Worker needs an update to enable DMs at connection. You can also clear Allow messages from Dot and connect this account for reading.',
  already_connected: 'That account is already connected.',
  different_account:
    'You signed in as a different Mastodon account. Nothing was changed. Sign out on that instance, then reconnect again.',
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
    @if (followResult(); as result) {
      <h2>Courier account</h2>
      <app-notice>{{ result }}</app-notice>
      <p>You don’t need to follow Dot back. You still choose who Dot can message.</p>
      <a class="usa-link" routerLink="/courier">Check the Courier account again</a>
    } @else if (error(); as message) {
      <h2>That didn't work</h2>
      <app-notice kind="error">{{ message }}</app-notice>
      @if (isCourier()) {
        <a class="usa-link" routerLink="/courier">Back to Courier account</a>
      } @else {
        <a class="usa-link" routerLink="/">Back</a>
      }
    } @else {
      <p role="status">Finishing with your instance…</p>
    }
  `,
})
export class CallbackPage implements OnInit {
  private readonly sessions = inject(SessionStore);
  private readonly oauth = inject(MastodonOAuth);
  private readonly api = inject(OwnerApi);
  private readonly router = inject(Router);
  private readonly browser = inject(Browser);
  protected readonly followResult = signal('');
  protected readonly isCourier = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    void this.finish();
  }

  async finish(): Promise<void> {
    const params = new URLSearchParams(this.browser.search());
    try {
      const done = await this.oauth.complete(params);
      if (done.purpose === 'follow') {
        this.isCourier.set(true);
        try {
          const current = followPlan(await this.api.courier(), {
            handle: done.follow.target,
            uri: done.follow.uri,
          });
          this.followResult.set(await this.oauth.follow(done, current));
        } catch (err) {
          this.error.set(
            feedback(
              err,
              'Could not confirm whether Dot followed this account. Check the Courier account again before retrying.',
            ),
          );
        } finally {
          await this.oauth.revoke(done.instance, done.client, done.accessToken);
        }
        return;
      }
      if (done.purpose === 'repair') {
        this.isCourier.set(true);
        try {
          await this.oauth.repair(done, repairPlan(await this.api.courier()));
        } catch (err) {
          this.error.set(
            feedback(
              err,
              'Setup could not finish. Some settings may have changed. Return to the Courier account page to check before retrying.',
            ),
          );
          return;
        } finally {
          await this.oauth.revoke(done.instance, done.client, done.accessToken);
        }
        await this.router.navigateByUrl('/courier');
        return;
      }
      if (done.purpose === 'courier') {
        this.isCourier.set(true);
        try {
          await this.api.courier({
            instance: done.instance.host,
            access_token: done.accessToken,
            ...(done.upgrade ? { upgrade: true } : {}),
            ...(done.approvals ? { approvals: true } : {}),
          });
        } catch (err) {
          await this.oauth.revoke(done.instance, done.client, done.accessToken);
          throw err;
        }
        await this.router.navigateByUrl('/courier');
        return;
      }
      if (done.purpose === 'sign-in') {
        try {
          await this.api.createSession(done.instance.host, done.accessToken);
        } catch (err) {
          if (err instanceof ApiError && err.code === 'not_owner') {
            const current = this.sessions.session();
            this.error.set(
              current
                ? 'Mastodon returned an account without admin access. Your existing Good Bot session is still active as ' +
                    current.owner +
                    '.'
                : 'Mastodon returned an account without admin access. Try again with your owner account instead of the courier account.',
            );
            return;
          }
          throw err;
        } finally {
          await this.oauth.revoke(done.instance, done.client, done.accessToken);
        }
      } else {
        await this.api.connectAccount({
          instance: done.instance.host,
          access_token: done.accessToken,
          label: done.connect.label,
          purpose: done.connect.purpose,
          capabilities: done.connect.capabilities,
          client_id: done.client.client_id,
          client_secret: done.client.client_secret,
          ...(done.connect.courier_ok ? { courier_ok: true } : {}),
          ...(done.connect.reconnect ? { reconnect: done.connect.reconnect } : {}),
        });
      }
      const pending = this.browser.session.getItem('pending_mcp');
      this.browser.session.removeItem('pending_mcp');
      await this.router.navigateByUrl(
        done.purpose === 'sign-in' && pending ? '/authorize?' + pending : '/accounts',
      );
    } catch (err) {
      this.error.set(
        err instanceof ApiError
          ? (MESSAGES[err.code] ??
              (this.isCourier() ? courierProblem(err.code) : `Error: ${err.code}`))
          : feedback(err),
      );
    }
  }
}
