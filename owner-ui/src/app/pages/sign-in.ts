import { OwnerApi } from '../core/owner-api.service';
import { SessionStore } from '../core/session.store';
import { Router } from '@angular/router';
import { Notice } from '../ui/notice';
import { feedback } from '../core/feedback';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MastodonOAuth } from '../core/mastodon-oauth.service';

/** "I'm me, because Mastodon says so": sign in with one of your own accounts. */
@Component({
  selector: 'app-sign-in',
  imports: [ReactiveFormsModule, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="narrow panel">
      <h2>Sign in</h2>
      @if (api.unavailable()) {
        <app-notice kind="warning"
          >Good Bot could not check your saved sign-in. Your cookie may still be valid.</app-notice
        >
        <button class="usa-button" type="button" [disabled]="busy()" (click)="retry()">
          Check again
        </button>
      } @else {
        <p>
          Use your owner account or an approved administrator. If Mastodon opens the courier
          account, switch accounts there first.
        </p>
        <p>
          On the local HTTPS site this browser remembers you for up to 365 days, across tabs and
          restarts. Sign out when using a shared device.
        </p>
        <form [formGroup]="form" (ngSubmit)="submit()">
          <label class="usa-label" for="instance">Your instance</label>
          <input
            class="usa-input"
            id="instance"
            formControlName="instance"
            placeholder="mastodon.social"
            autocomplete="url"
          />
          <button class="usa-button" type="submit" [disabled]="form.invalid || busy()">
            {{ busy() ? 'Opening Mastodon…' : 'Sign in with Mastodon' }}
          </button>
        </form>
      }
      @if (error(); as message) {
        <app-notice kind="error">{{ message }}</app-notice>
      }
    </section>
  `,
})
export class SignInPage {
  protected readonly api = inject(OwnerApi);
  private readonly sessions = inject(SessionStore);
  private readonly router = inject(Router);
  async retry() {
    this.busy.set(true);
    try {
      await this.api.resume();
      if (this.sessions.signedIn()) await this.router.navigateByUrl('/accounts');
    } finally {
      this.busy.set(false);
    }
  }
  private readonly oauth = inject(MastodonOAuth);
  protected readonly form = new FormGroup({
    instance: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      if (this.sessions.proxied) {
        await this.api.resume();
        if (this.sessions.signedIn()) {
          await this.router.navigateByUrl('/accounts');
          return;
        }
        if (this.api.unavailable()) {
          this.busy.set(false);
          return;
        }
      }
      await this.oauth.beginSignIn(this.form.getRawValue().instance);
    } catch (err) {
      this.error.set(feedback(err, 'Could not reach that instance.'));
      this.busy.set(false);
    }
  }
}
