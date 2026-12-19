import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MastodonOAuth } from '../core/mastodon-oauth.service';

/** "I'm me, because Mastodon says so": sign in with one of your own accounts. */
@Component({
  selector: 'app-sign-in',
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Sign in</h2>
    <p>
      Sign in with one of your own Mastodon accounts. Only accounts listed as owners can sign in.
    </p>
    <p>
      On goodbot.local this browser stays signed in across tabs and restarts. Sign out when using a
      shared device.
    </p>
    <form [formGroup]="form" (ngSubmit)="submit()">
      <label for="instance">Your instance</label>
      <input
        id="instance"
        formControlName="instance"
        placeholder="mastodon.social"
        autocomplete="url"
      />
      <button type="submit" [disabled]="form.invalid || busy()">Sign in with Mastodon</button>
    </form>
    @if (error(); as message) {
      <p role="alert">{{ message }}</p>
    }
  `,
})
export class SignInPage {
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
      await this.oauth.beginSignIn(this.form.getRawValue().instance);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Could not reach that instance.');
      this.busy.set(false);
    }
  }
}
