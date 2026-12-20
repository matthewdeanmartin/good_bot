import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import type { Capability } from '../core/capabilities';
import { CAPABILITIES } from '../core/capabilities';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import type { Account, AccountPatch } from '../core/owner-api.service';
import { ApiError, OwnerApi } from '../core/owner-api.service';

/** Connected accounts: connect, edit settings, re-verify, revoke, purge. */
@Component({
  selector: 'app-accounts',
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Accounts</h2>
    <p>
      Discover people lets Look suggest accounts to review. Secondary account alerts let Secretary
      check for unanswered questions and unread direct conversations. Owner sign-in accounts are
      excluded. Both options start off.
    </p>
    @if (error(); as message) {
      <p role="alert">{{ message }}</p>
    }
    <table>
      <caption>
        Connected accounts
      </caption>
      <thead>
        <tr>
          <th scope="col">Label</th>
          <th scope="col">Account</th>
          <th scope="col">Can</th>
          <th scope="col">Health</th>
          <th scope="col">Approver</th>
          <th scope="col">Courier may DM</th>
          <th scope="col">Discover people</th>
          <th scope="col">Secondary account alerts</th>
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        @for (a of accounts(); track a.id) {
          <tr [class.revoked]="a.status === 'revoked'">
            <td>{{ a.label }}</td>
            <td>{{ a.handle }}</td>
            <td>{{ a.capabilities.length === 0 ? 'read only' : a.capabilities.join(', ') }}</td>
            <td>{{ a.health }}</td>
            <td>
              <input
                type="checkbox"
                [checked]="a.approver"
                [disabled]="a.status !== 'active'"
                [attr.aria-label]="'Approver: ' + a.label"
                (change)="update(a, { approver: !a.approver })"
              />
            </td>
            <td>
              <input
                type="checkbox"
                [checked]="a.courier_ok"
                [attr.aria-label]="'Courier may DM: ' + a.label"
                (change)="update(a, { courier_ok: !a.courier_ok })"
              />
            </td>
            <td>
              <input
                type="checkbox"
                [checked]="a.discovery"
                [disabled]="a.status !== 'active'"
                [attr.aria-label]="'Discover people: ' + a.label"
                (change)="update(a, { discovery: !a.discovery })"
              />
            </td>
            <td>
              <input
                type="checkbox"
                [checked]="a.secondary_attention"
                [disabled]="a.status !== 'active'"
                [attr.aria-label]="'Secondary account alerts: ' + a.label"
                (change)="update(a, { secondary_attention: !a.secondary_attention })"
              />
            </td>
            <td>
              @if (a.status === 'active') {
                <button type="button" (click)="verify(a)">Check</button>
                <button type="button" (click)="revoke(a)">Revoke</button>
              }
              <button type="button" (click)="purge(a)">Remove</button>
            </td>
          </tr>
        } @empty {
          <tr>
            <td colspan="9">No accounts connected yet.</td>
          </tr>
        }
      </tbody>
    </table>

    <h3>Connect an account</h3>
    <p>
      You'll sign in on that instance. good_bot asks for read access plus only the capabilities you
      tick here. It can never post as you.
    </p>
    <form [formGroup]="form" (ngSubmit)="connect()">
      <label for="c-instance">Instance</label>
      <input id="c-instance" formControlName="instance" placeholder="mastodon.social" />
      <label for="c-label">Label</label>
      <input id="c-label" formControlName="label" placeholder="me" />
      <label for="c-purpose">Purpose</label>
      <input id="c-purpose" formControlName="purpose" placeholder="personal: family and hobbies" />
      <fieldset>
        <legend>Capabilities (each one is proposed by Dot and approved by you)</legend>
        @for (cap of capabilities; track cap.id) {
          <label>
            <input type="checkbox" [checked]="chosen().has(cap.id)" (change)="toggle(cap.id)" />
            {{ cap.label }}
          </label>
        }
      </fieldset>
      <button type="submit" [disabled]="form.invalid">Connect</button>
    </form>
  `,
})
export class AccountsPage implements OnInit {
  private readonly api = inject(OwnerApi);
  private readonly oauth = inject(MastodonOAuth);

  protected readonly capabilities = CAPABILITIES;
  protected readonly accounts = signal<Account[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly chosen = signal(new Set<Capability>());
  protected readonly form = new FormGroup({
    instance: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    label: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^[a-z0-9][a-z0-9_-]{0,31}$/)],
    }),
    purpose: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(500)] }),
  });

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    await this.run(async () => {
      this.accounts.set(await this.api.listAccounts());
    });
  }

  toggle(cap: Capability): void {
    const next = new Set(this.chosen());
    if (next.has(cap)) next.delete(cap);
    else next.add(cap);
    this.chosen.set(next);
  }

  async connect(): Promise<void> {
    const v = this.form.getRawValue();
    await this.run(() =>
      this.oauth.beginConnect(v.instance, {
        label: v.label,
        purpose: v.purpose,
        capabilities: CAPABILITIES.map((c) => c.id).filter((id) => this.chosen().has(id)),
      }),
    );
  }

  async update(account: Account, patch: AccountPatch): Promise<void> {
    await this.run(async () => {
      this.replace(await this.api.updateAccount(account.id, patch));
    });
  }

  async verify(account: Account): Promise<void> {
    await this.run(async () => {
      this.replace(await this.api.verifyAccount(account.id));
    });
  }

  async revoke(account: Account): Promise<void> {
    if (!confirm(`Revoke good_bot's access to ${account.handle}?`)) return;
    await this.run(async () => {
      this.replace((await this.api.revokeAccount(account.id)).account);
    });
  }

  async purge(account: Account): Promise<void> {
    if (!confirm(`Remove ${account.handle} and everything good_bot stored about it?`)) return;
    await this.run(async () => {
      await this.api.purgeAccount(account.id);
      this.accounts.update((list) => list.filter((a) => a.id !== account.id));
    });
  }

  private replace(account: Account): void {
    this.accounts.update((list) => list.map((a) => (a.id === account.id ? account : a)));
  }

  private async run(work: () => Promise<void>): Promise<void> {
    this.error.set(null);
    try {
      await work();
    } catch (err) {
      this.error.set(
        err instanceof ApiError
          ? `Error: ${err.code}`
          : err instanceof Error
            ? err.message
            : 'Unknown error',
      );
    }
  }
}
