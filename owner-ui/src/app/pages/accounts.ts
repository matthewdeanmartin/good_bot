import { feedback } from '../core/feedback';
import { Notice } from '../ui/notice';
import { Permission } from '../ui/permission';
import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { Capability } from '../core/capabilities';
import { CAPABILITIES } from '../core/capabilities';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import type { Account, AccountPatch } from '../core/owner-api.service';
import { OwnerApi } from '../core/owner-api.service';

/** Agents pass labels as arguments, so they stay short and free of spaces. */
const slug = (label: string) => label.trim().toLowerCase().replace(/\s+/g, '-');
const LABEL = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Connected accounts: connect, edit settings, re-verify, revoke, purge. */
@Component({
  selector: 'app-accounts',
  imports: [Notice, Permission],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Accounts</h2>
    <p>Manage the Mastodon accounts Dot can read. Changes save immediately.</p>
    @if (error(); as message) {
      <app-notice kind="error" heading="Account request failed"
        >{{ message }}
        <button type="button" class="usa-button usa-button--unstyled" (click)="load()">
          Reload accounts
        </button>
      </app-notice>
    }
    @if (busy()) {
      <p role="status">{{ busy() }}</p>
    }
    @if (saved()) {
      <app-notice kind="success">{{ saved() }}</app-notice>
    }
    @if (warning()) {
      <app-notice kind="warning">{{ warning() }}</app-notice>
    }
    @if (accounts().length) {
      <table class="usa-table usa-table--borderless usa-table--stacked">
        <caption>
          Connected accounts ({{
            accounts().length
          }})
        </caption>
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col">Access &amp; health</th>
            <th scope="col">Permissions</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          @for (a of accounts(); track a.id) {
            <tr>
              <th scope="row" data-label="Account">
                @if (editing() === a.id) {
                  <form (submit)="$event.preventDefault(); rename(a, name.value, purpose.value)">
                    <label class="usa-label" [for]="'name-' + a.id">Label</label>
                    <input class="usa-input" #name [id]="'name-' + a.id" [value]="a.label" />
                    <label class="usa-label" [for]="'purpose-' + a.id">Purpose</label>
                    <input
                      class="usa-input"
                      #purpose
                      [id]="'purpose-' + a.id"
                      maxlength="500"
                      [value]="a.purpose"
                    />
                    <p>{{ a.handle }}</p>
                    <button class="usa-button" type="submit" [disabled]="!!busy()">Save</button>
                    <button
                      class="usa-button usa-button--unstyled"
                      type="button"
                      (click)="editing.set('')"
                    >
                      Cancel
                    </button>
                  </form>
                } @else {
                  <strong>{{ a.label }}</strong><br />{{ a.handle }}<br />{{ a.purpose }}
                  <div>
                    <button
                      class="usa-button usa-button--unstyled"
                      type="button"
                      [attr.aria-label]="'Edit label and purpose of ' + a.label"
                      [disabled]="!!busy()"
                      (click)="editing.set(a.id)"
                    >
                      Edit label
                    </button>
                  </div>
                }
              </th>
              <td data-label="Access & health">
                {{ a.capabilities.length === 0 ? 'read only' : a.capabilities.join(', ') }}<br />
                <span
                  class="usa-tag"
                  [class.good]="a.health === 'ok' && a.status === 'active'"
                  [class.bad]="a.health !== 'ok' || a.status === 'revoked'"
                  >{{ a.status === 'revoked' ? 'revoked' : a.health }}</span
                >
                @if (a.status === 'active' && !a.scopes_granted?.includes('read:favourites')) {
                  <br />Reconnect to let Dot learn from your favourites.
                }
                @if (a.status === 'active' && !a.scopes_granted?.includes('push')) {
                  <br />Reconnect for instant alerts (optional).
                }
              </td>
              <td data-label="Permissions">
                @for (p of permissions; track p.id) {
                  <app-permission
                    [key]="a.id + '-' + p.id"
                    [label]="p.label"
                    [account]="a.label"
                    [helpId]="'permission-' + p.id"
                    [checked]="a[p.id]"
                    [disabled]="!!busy() || (p.id !== 'courier_ok' && a.status !== 'active')"
                    (permissionChange)="change(a, p.id)"
                  />
                }
              </td>
              <td data-label="Actions">
                <div class="actions">
                  @if (a.status === 'active') {
                    <button
                      class="usa-button usa-button--outline"
                      type="button"
                      [disabled]="!!busy()"
                      (click)="verify(a)"
                    >
                      Check
                    </button>
                    <button
                      class="usa-button usa-button--unstyled"
                      type="button"
                      [disabled]="!!busy()"
                      (click)="revoke(a)"
                    >
                      Revoke
                    </button>
                  }
                  <button
                    class="usa-button usa-button--unstyled"
                    type="button"
                    [disabled]="!!busy()"
                    (click)="reconnect(a)"
                  >
                    Reconnect
                  </button>
                  <button
                    class="usa-button usa-button--unstyled danger"
                    type="button"
                    [disabled]="!!busy()"
                    (click)="purge(a)"
                  >
                    Remove
                  </button>
                </div>
              </td>
            </tr>
          }
        </tbody>
      </table>
      <section>
        <h3>Account permissions</h3>
        <dl>
          @for (p of permissions; track p.id) {
            <dt>
              <strong>{{ p.label }}</strong>
            </dt>
            <dd [id]="'permission-' + p.id">{{ p.help }}</dd>
          }
        </dl>
      </section>
    } @else if (!busy() && !error()) {
      <app-notice>No accounts connected yet.</app-notice>
    }
    <section class="panel">
      <h3>Connect an account</h3>
      <p>
        Sign in on the account’s instance. Good Bot requests read access and only the extra
        permissions you choose. It cannot post as you.
      </p>
      <form (submit)="$event.preventDefault(); connect()">
        <div class="form-grid">
          <div>
            <label class="usa-label" for="c-instance">Instance (required)</label>
            <input
              class="usa-input"
              id="c-instance"
              #instance
              [value]="form().instance"
              (input)="set({ instance: instance.value.trim() })"
              placeholder="mstdn.social"
            />
          </div>
          <div>
            <label class="usa-label" for="c-label">Label (required)</label>
            <input
              class="usa-input"
              id="c-label"
              #label
              [value]="form().label"
              (input)="set({ label: label.value })"
              placeholder="mstdn"
              aria-describedby="label-help"
              [class.usa-input--error]="!!form().label && problem() === 'label'"
              [attr.aria-invalid]="!!form().label && problem() === 'label'"
            />
            <div id="label-help" class="usa-hint">
              The name Dot uses for this account, up to 32 letters, digits, hyphens or underscores.
              Spaces become hyphens. You can change it later.
            </div>
          </div>
          <div>
            <label class="usa-label" for="c-purpose">Purpose (optional)</label>
            <input
              class="usa-input"
              id="c-purpose"
              #purpose
              [value]="form().purpose"
              (input)="set({ purpose: purpose.value })"
              placeholder="Family and hobbies"
            />
          </div>
        </div>
        <div class="usa-checkbox">
          <input
            id="connect-dm"
            class="usa-checkbox__input"
            type="checkbox"
            aria-describedby="connect-dm-help"
            #dm
            [checked]="form().courierOk"
            (change)="set({ courierOk: dm.checked })"
          />
          <label for="connect-dm" class="usa-checkbox__label">Allow messages from Dot</label>
          <p class="usa-hint" id="connect-dm-help">
            Once Courier is set up, Dot can DM this verified account. Turn this off to keep it
            separate.
          </p>
        </div>
        <fieldset class="usa-fieldset">
          <legend class="usa-legend">Let agents change things on this account</legend>
          <div class="usa-hint">
            Leave these unchecked. Good Bot has no feature that uses them yet. Reading always works
            without them.
          </div>
          @for (cap of capabilities; track cap.id) {
            <div class="usa-checkbox">
              <input
                type="checkbox"
                class="usa-checkbox__input"
                [id]="cap.id"
                [checked]="chosen().has(cap.id)"
                (change)="toggle(cap.id)"
              />
              <label class="usa-checkbox__label" [for]="cap.id">{{ cap.label }}</label>
            </div>
          }
        </fieldset>
        <button
          type="submit"
          class="usa-button"
          [disabled]="!!problem() || !!busy()"
          aria-describedby="connect-help"
        >
          Connect
        </button>
        <span
          class="usa-hint"
          [class.usa-error-message]="!!form().instance && !!problem()"
          id="connect-help"
          role="status"
        >
          @switch (problem()) {
            @case ('instance') {
              Enter the instance domain, such as mstdn.social.
            }
            @case ('label') {
              {{ form().label ? invalidLabel : 'Enter a label for this account.' }}
            }
            @case ('purpose') {
              Shorten the purpose to 500 characters or fewer.
            }
          }
        </span>
      </form>
    </section>
  `,
})
export class AccountsPage implements OnInit {
  private readonly api = inject(OwnerApi);
  private readonly oauth = inject(MastodonOAuth);

  protected readonly busy = signal('');
  protected readonly warning = signal('');
  protected readonly saved = signal('');
  protected readonly permissions = [
    {
      id: 'approver',
      label: 'Approver',
      help: 'Grants full admin sign-in while this account is active. If Dot messages this account, you can reply STOP to pause agent activity. Configured owners keep sign-in access even when this is off.',
    },
    {
      id: 'courier_ok',
      label: 'Allow messages from Dot',
      help: 'Allows Dot to send direct messages to this account. Dot verifies its Mastodon identity before sending. Turn this off to keep this account separate.',
    },
    {
      id: 'discovery',
      label: 'Discover people',
      help: 'Lets Dot suggest people from feeds and threads. Saves who interacts with this account for private follow reviews. Good Bot checks public profiles and posts. Set filters and a shared daily review limit in People. Dot can save private verdicts and notes. Only you decide whom to follow.',
    },
    {
      id: 'reading_history',
      label: 'Remember surfaced posts',
      help: 'Search posts Dot showed you on this account. Each connection keeps up to 200 references for 30 days. Turning this off clears the history.',
    },
    {
      id: 'secondary_attention',
      label: 'Secondary account alerts',
      help: 'Lets Secretary check for unread direct conversations and unanswered mentions when asked. It leaves read markers alone. No automatic alerts are sent. Unavailable for configured owner accounts.',
    },
  ] as const;
  protected readonly capabilities = CAPABILITIES;
  protected readonly accounts = signal<Account[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly chosen = signal(new Set<Capability>());
  protected readonly invalidLabel =
    'Invalid label. Use up to 32 letters, digits, hyphens or underscores, starting with a letter or digit.';
  protected readonly editing = signal('');
  protected readonly form = signal({ courierOk: true, instance: '', label: '', purpose: '' });
  protected readonly problem = computed(() => {
    const v = this.form();
    if (!v.instance) return 'instance';
    if (!LABEL.test(slug(v.label))) return 'label';
    return v.purpose.length > 500 ? 'purpose' : '';
  });
  protected set(change: Partial<ReturnType<typeof this.form>>) {
    this.form.update((v) => ({ ...v, ...change }));
  }

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    await this.run(async () => {
      this.accounts.set(await this.api.listAccounts());
    }, 'Loading accounts…');
  }

  toggle(cap: Capability): void {
    const next = new Set(this.chosen());
    if (next.has(cap)) next.delete(cap);
    else next.add(cap);
    this.chosen.set(next);
  }

  async connect(): Promise<void> {
    if (this.problem()) return;
    const v = this.form();
    await this.run(() =>
      this.oauth.beginConnect(v.instance, {
        label: slug(v.label),
        courier_ok: v.courierOk,
        purpose: v.purpose,
        capabilities: CAPABILITIES.map((c) => c.id).filter((id) => this.chosen().has(id)),
      }),
    );
  }

  /** Fresh authorization with the same capabilities. Stored history stays. */
  async reconnect(account: Account): Promise<void> {
    await this.run(() =>
      this.oauth.beginConnect(account.instance, {
        label: account.label,
        purpose: account.purpose,
        capabilities: account.capabilities,
        reconnect: account.id,
      }),
    );
  }

  protected change(a: Account, id: (typeof this.permissions)[number]['id']): void {
    void this.update(a, { [id]: !a[id] });
  }
  async update(account: Account, patch: AccountPatch): Promise<void> {
    await this.run(async () => {
      this.replace(await this.api.updateAccount(account.id, patch));
      this.saved.set('Permissions saved for ' + account.label + '.');
    });
  }

  /** Only the name changes. Access, history and settings belong to the account. */
  async rename(account: Account, name: string, purpose: string): Promise<void> {
    const label = slug(name);
    if (!LABEL.test(label)) {
      this.error.set(this.invalidLabel);
      return;
    }
    await this.run(async () => {
      this.replace(await this.api.updateAccount(account.id, { label, purpose: purpose.trim() }));
      this.editing.set('');
      this.saved.set('Saved as ' + label + '. Tell Dot if it knows the old name.');
    });
  }

  async verify(account: Account): Promise<void> {
    await this.run(async () => {
      const checked = await this.api.verifyAccount(account.id);
      this.replace(checked);
      if (checked.health === 'ok') this.saved.set(account.label + ' is healthy.');
      else
        this.warning.set(
          account.label +
            ' reported ' +
            checked.health +
            '. Check the instance and account authorization.',
        );
    });
  }

  async revoke(account: Account): Promise<void> {
    if (!confirm(`Revoke good_bot's access to ${account.handle}?`)) return;
    await this.run(async () => {
      const result = await this.api.revokeAccount(account.id);
      this.replace(result.account);
      if (!result.revoked_upstream)
        this.warning.set(
          'Local access removed. Revoke the app in Mastodon’s authorized applications too.',
        );
      else this.saved.set('Access revoked for ' + account.label + '.');
    });
  }

  async purge(account: Account): Promise<void> {
    if (!confirm(`Remove ${account.handle} and everything good_bot stored about it?`)) return;
    await this.run(async () => {
      await this.api.purgeAccount(account.id);
      this.saved.set(account.label + ' removed.');
      this.accounts.update((list) => list.filter((a) => a.id !== account.id));
    });
  }

  private replace(account: Account): void {
    this.accounts.update((list) => list.map((a) => (a.id === account.id ? account : a)));
  }

  private async run(work: () => Promise<void>, activity = 'Updating account…'): Promise<void> {
    if (this.busy()) return;
    this.busy.set(activity);
    this.saved.set('');
    this.warning.set('');
    this.error.set(null);
    try {
      await work();
    } catch (err) {
      this.error.set(feedback(err));
    } finally {
      this.busy.set('');
    }
  }
}
