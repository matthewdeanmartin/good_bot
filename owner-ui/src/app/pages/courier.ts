import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { followPlan, repairPlan, instructions, courierProblem } from '../core/courier-setup';
import type { FollowPlan, RepairPlan } from '../core/courier-setup';
import { RouterLink } from '@angular/router';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import { OwnerApi, ApiError } from '../core/owner-api.service';
import type { CourierState } from '../core/owner-api.service';
import { SessionStore } from '../core/session.store';
import { Notice } from '../ui/notice';

abstract class CourierStatus {
  private readonly api = inject(OwnerApi);
  protected readonly state = signal<CourierState | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  constructor() {
    void this.refresh();
  }
  async refresh(command?: object) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.state.set(await this.api.courier(command));
    } catch (e) {
      this.state.set(null);
      this.error.set(
        (command
          ? 'Change not confirmed. Check the current state before trying again.'
          : 'Could not check the Courier account. Try again.') +
          (e instanceof ApiError ? ' Error: ' + e.code : ''),
      );
    } finally {
      this.busy.set(false);
    }
  }
}

@Component({
  selector: 'app-control',
  imports: [Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <h2>Control</h2>
    <p>
      Pause all agent tool calls and account polling across Good Bot. You can still use this console
      to review accounts and revoke connections.
    </p>
    @if (error()) {
      <app-notice kind="error">{{ error() }}</app-notice>
    }
    @if (busy()) {
      <p role="status">Checking agent activity…</p>
    }
    @if (state(); as s) {
      <app-notice
        [kind]="s.paused ? 'warning' : 'info'"
        [heading]="s.paused ? 'Agent activity paused' : 'Agent activity allowed'"
      >
        {{
          s.paused
            ? 'Resume only when you are ready to allow access again.'
            : 'Pausing keeps your accounts and connections in place.'
        }}
      </app-notice>
    }
    <div class="actions">
      @if (state()?.paused) {
        <button
          class="usa-button"
          type="button"
          [disabled]="busy()"
          (click)="refresh({ paused: false })"
        >
          Resume agent activity
        </button>
      } @else {
        <button
          class="usa-button usa-button--secondary"
          type="button"
          [disabled]="busy()"
          (click)="refresh({ paused: true })"
        >
          Pause all agent activity
        </button>
      }
      <button
        class="usa-button usa-button--outline"
        type="button"
        [disabled]="busy()"
        (click)="refresh()"
      >
        Check again
      </button>
    </div>`,
})
export class ControlPage extends CourierStatus {}

@Component({
  selector: 'app-courier',
  imports: [Notice, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <div class="section-head">
      <h2>Courier account</h2>
      <button
        class="usa-button usa-button--outline"
        type="button"
        [disabled]="busy()"
        (click)="refresh()"
      >
        Check again
      </button>
    </div>
    <p>
      This is the Mastodon account Dot uses to send and reply to direct messages. Dot can read feeds
      without it. You can pause all activity in
      <a class="usa-link" routerLink="/control">Control</a>.
    </p>
    @if (busy()) {
      <p role="status">Checking the Courier account…</p>
    }
    @if (error()) {
      <app-notice kind="error">{{ error() }}</app-notice>
    }
    @if (state(); as s) {
      <app-notice
        [kind]="s.paused || s.error ? 'warning' : s.ready ? 'success' : 'info'"
        [heading]="
          s.paused ? 'Agent activity paused' : s.ready ? 'Dot can send messages' : 'Sending is off'
        "
      >
        {{
          s.handle ?? (s.account ? 'Courier account connected.' : 'No Courier account connected.')
        }}
        @if (plan(s); as setup) {
          <p>
            Before Dot can send messages, these settings need to change. You can also make them in
            Mastodon and select Check again.
          </p>
          <ul>
            @for (step of steps(setup); track step) {
              <li>{{ step }}</li>
            }
          </ul>
          <p>
            Sign in as {{ setup.handle }} to let Good Bot make just these changes. You’ll still
            choose who Dot can message.
          </p>
          <button class="usa-button" type="button" [disabled]="busy()" (click)="repair(setup)">
            Authorize and apply these changes
          </button>
        } @else if (s.missing?.length) {
          <p>
            Dot needs to follow the accounts below because you turned on
            <strong>Allow messages from Dot</strong> for them. You don’t need to follow Dot back.
          </p>
          <ul>
            @for (target of s.missing; track target.uri) {
              <li>
                <strong>{{ target.handle }}</strong>
                @switch (target.status) {
                  @case ('pending') {
                    <p>
                      Waiting for approval. Sign in to Mastodon as {{ target.handle }}, open Follow
                      requests and accept the request from {{ s.handle }}. Then select Check again
                      here.
                    </p>
                  }
                  @case ('syncing') {
                    <p>
                      Mastodon says Dot follows this account, but the follow list hasn’t updated
                      yet. Try Check again in a minute.
                    </p>
                  }
                  @case ('mismatch') {
                    <p>
                      The account address doesn’t match the one you connected. Verify the account on
                      Mastodon before continuing.
                    </p>
                  }
                  @case ('missing') {
                    <p>Dot hasn’t followed this account or sent a request yet.</p>
                  }
                  @default {
                    <p>
                      Dot’s server couldn’t confirm the follow. We’ll check first and send a request
                      only if needed.
                    </p>
                  }
                }
                @if (followFor(s, target); as action) {
                  <p>
                    Sign in as {{ s.handle }} to let this browser follow just {{ target.handle }}.
                    Mastodon may notify that account. This browser asks Mastodon to revoke follow
                    access afterward.
                  </p>
                  <button
                    class="usa-button"
                    type="button"
                    [disabled]="busy()"
                    (click)="follow(action)"
                  >
                    Authorize Dot to follow {{ target.handle }}
                  </button>
                }
              </li>
            }
          </ul>
          <p>
            You can also follow manually as {{ s.handle }} and select Check again. To leave an
            account out, turn off <strong>Allow messages from Dot</strong> on
            <a class="usa-link" routerLink="/accounts">Accounts</a>.
          </p>
        } @else if (s.error) {
          {{ explain(s.error) }}
        }
      </app-notice>
      <fieldset class="usa-fieldset" [disabled]="busy()">
        @if (!s.account) {
          <h3>Connect Dot’s Mastodon account</h3>
          <p>
            Use a separate account for Dot. Enter its server name and sign in as Dot on Mastodon.
            You’ll choose who Dot can message after you connect.
          </p>
          <label class="usa-label"
            >Mastodon server <input class="usa-input" #host placeholder="social.example"
          /></label>
          <button class="usa-button" type="button" (click)="connect(host.value)">
            Connect Courier account
          </button>
        } @else {
          @if (s.ready && s.handle) {
            <h3>Follow requests from your accounts</h3>
            <p>
              Ask Dot which of your accounts have asked to follow <strong>{{ s.handle }}</strong>.
              Only active accounts linked under Accounts with
              <strong>Allow messages from Dot</strong>
              turned on and included in the confirmed recipient list qualify. Dot must already
              follow them. Outside contacts never qualify.
            </p>
            @if (s.approvals) {
              <p>
                Approvals are enabled. Ask Dot to accept a specific pending request by account
                label. Dot can’t start a follow or reject requests. Manage all other requests on
                Mastodon.
              </p>
            } @else {
              <p>
                Dot can check requests now. To let it accept one when you ask, sign in as
                <strong>{{ s.handle }}</strong>. Mastodon calls this permission “manage follows.”
                Good Bot limits it to accepting requests from your accounts. Enabling it accepts
                nothing by itself.
              </p>
              <button
                class="usa-button"
                type="button"
                (click)="connect(s.account.split('@')[1] ?? '', !!s.moderation, true)"
              >
                Enable follow approvals
              </button>
            }
            <h3>Instant replies</h3>
            @if (s.push) {
              <p>On. Ask Dot to subscribe to <code>courier.reply</code> to be woken.</p>
            } @else {
              <p>
                To wake Dot as soon as you answer, sign in as <strong>{{ s.handle }}</strong> and
                approve push notifications.
              </p>
              <button
                class="usa-button"
                type="button"
                (click)="
                  connect(s.account.split('@')[1] ?? '', !!s.moderation, !!s.approvals, true)
                "
              >
                Enable instant replies
              </button>
            }
            <h3>Search and mute spam</h3>
            @if (s.moderation) {
              <p>
                Dot can search, mute and unmute as {{ s.handle }}. Your other accounts are
                unaffected.
              </p>
            } @else {
              <p>
                To let Dot hide spam in its own searches, sign in as
                <strong>{{ s.handle }}</strong> and approve search and mute permissions. Your other
                accounts and approved recipients stay the same.
              </p>
              <button
                class="usa-button"
                type="button"
                (click)="connect(s.account.split('@')[1] ?? '', true, !!s.approvals)"
              >
                Enable search and muting
              </button>
            }
            <p>
              Dot needs the Courier role. Mutes also silence notifications on this account and last
              until undone.
            </p>
          }
          @if (
            (s.pins && !owners().length) ||
            (s.error === 'missing_follow' && !s.missing?.length) ||
            s.error === 'blocked_account'
          ) {
            <h3>Set up your own inbox first</h3>
            <p>
              Dot needs one of your accounts to receive a copy when Dot messages someone else. You
              can start with just yourself.
            </p>
            <ol>
              <li>
                Open <a class="usa-link" routerLink="/accounts">Accounts</a>. On your own account
                @if (session(); as signedIn) {
                  (for example, <strong>{{ signedIn.owner }}</strong>)
                }
                turn on <strong>Approver</strong> and <strong>Allow messages from Dot</strong>.
                Approver also gives that account access to this console.
              </li>
              <li>
                On Mastodon, sign in as <strong>{{ s.handle ?? 'Dot' }}</strong> and follow your own
                account. If your account requires approval, switch back to it and accept Dot’s
                follow request.
              </li>
              <li>Return here and select <strong>Check again</strong>.</li>
            </ol>
            <p>
              Dot follows the copy account so your replies reach its inbox. Your other verified
              accounts can receive DMs without a follow.
            </p>
          }
          @if (s.pins && s.contacts.length) {
            <h3>Who Dot can message</h3>
            <p>
              Your verified accounts can receive DMs when Allow messages from Dot is enabled.
              Outside contacts come from Dot’s Mastodon follow list and need your approval.
            </p>
            <ul>
              @for (c of s.contacts; track c.key) {
                <li>
                  <strong>{{ c.handle }}</strong> · {{ c.self ? 'Your account' : 'Contact' }}
                  <div class="usa-hint">{{ c.uri }}</div>
                </li>
              }
            </ul>
          }
          @if (s.pins && owners().length) {
            <h3>Where copies go</h3>
            <p>
              When Dot messages someone outside your accounts, Dot includes you in the same
              conversation. They can see your account name. Mastodon server administrators can read
              direct messages.
            </p>
            @if (owners().length === 1) {
              <p>
                Copies go to <strong>{{ owners()[0]?.handle }}</strong>.
              </p>
            } @else {
              <label class="usa-label" for="copy-account"
                >Which of your accounts should receive copies?</label
              >
              <select
                class="usa-select"
                id="copy-account"
                #primary
                (change)="choice.set(primary.value)"
              >
                <option value="">Choose your account</option>
                @for (c of owners(); track c.key) {
                  <option [value]="c.key" [selected]="c.key === selected()">{{ c.handle }}</option>
                }
              </select>
            }
            @if (!s.ready || selected() !== s.primary) {
              <p>
                Only continue if you trust everyone listed above. This saves your choices without
                sending a message.
              </p>
              <button
                class="usa-button"
                type="button"
                [disabled]="!selected()"
                (click)="refresh({ pins: s.pins, primary: selected() })"
              >
                {{
                  s.ready
                    ? 'Save where copies go'
                    : s.paused
                      ? 'Approve recipients while paused'
                      : 'Allow Dot to message these accounts'
                }}
              </button>
            }
          }
          <hr />
          <section>
            <h3>Disconnect Courier account</h3>
            <p>
              This removes Dot’s saved access from Good Bot. Also revoke the app in Mastodon’s
              authorized applications.
            </p>
            <button
              class="usa-button usa-button--secondary"
              type="button"
              (click)="refresh({ disconnect: true })"
            >
              Disconnect Courier account
            </button>
          </section>
        }
      </fieldset>
    }`,
})
export class CourierPage extends CourierStatus {
  protected readonly session = inject(SessionStore).session;
  protected readonly owners = computed(
    () => this.state()?.contacts.filter((c) => c.self && c.approver && /^\d+$/.test(c.key)) ?? [],
  );
  protected readonly choice = linkedSignal(() => this.state()?.primary ?? '');
  protected readonly selected = computed(() => {
    const options = this.owners();
    if (options.length === 1) return options[0]?.key ?? '';
    const key = this.choice();
    return options.find((c) => c.key === key)?.key ?? '';
  });
  protected readonly followFor = followPlan;
  async follow(plan: FollowPlan) {
    this.busy.set(true);
    try {
      await this.oauth.beginFollow(plan);
    } catch {
      this.busy.set(false);
      this.error.set('Could not open Mastodon for approval. Check your connection and try again.');
    }
  }
  protected readonly plan = repairPlan;
  protected readonly steps = instructions;
  protected readonly explain = courierProblem;
  async repair(plan: RepairPlan) {
    this.busy.set(true);
    try {
      await this.oauth.beginRepair(plan);
    } catch {
      this.busy.set(false);
      this.error.set(
        'Setup authorization could not start. Check the bot’s instance and try again.',
      );
    }
  }
  private readonly oauth = inject(MastodonOAuth);
  async connect(
    host: string,
    moderation = false,
    approvals = false,
    upgrade = moderation || approvals,
  ) {
    this.busy.set(true);
    try {
      await this.oauth.beginCourier(host, moderation, approvals, upgrade);
    } catch {
      this.error.set('Could not start bot authorization. Check the instance domain and try again.');
      this.busy.set(false);
    }
  }
}
