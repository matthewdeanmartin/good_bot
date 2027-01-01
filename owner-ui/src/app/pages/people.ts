import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DatePipe, KeyValuePipe } from '@angular/common';

import { OwnerApi, ApiError } from '../core/owner-api.service';
import type { Account, Discovery } from '../core/owner-api.service';
import { Notice } from '../ui/notice';

@Component({
  selector: 'app-people',
  imports: [DatePipe, KeyValuePipe, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      .summary,
      .fields {
        display: grid;
        gap: 1rem;
        grid-template-columns: repeat(auto-fit, minmax(min(15rem, 100%), 1fr));
      }
      .summary div {
        border-left: 4px solid #0076a8;
        padding-left: 1rem;
      }
      .summary dd {
        font-size: 1.65rem;
        margin: 0;
        font-weight: bold;
      }
      fieldset {
        border: 0;
        margin: 1rem 0;
        padding: 0;
        min-width: 0;
      }
      td {
        overflow-wrap: anywhere;
      }
    `,
  ],
  template: `
    <div class="section-head">
      <h2>People discovery</h2>
      <button
        type="button"
        class="usa-button usa-button--outline"
        [disabled]="busy()"
        (click)="load()"
      >
        Refresh
      </button>
    </div>
    <p>
      Good Bot checks recent interactions before Dot spends a review. Only you can follow someone.
    </p>
    <label for="scope" class="usa-label">Show results and filters for</label>
    <select
      id="scope"
      class="usa-select"
      [disabled]="busy()"
      #scope
      [value]="account"
      (change)="select(scope.value)"
    >
      <option value="">All accounts · default filters</option>
      @for (a of accounts(); track a.id) {
        <option [value]="a.id">{{ a.label }} · {{ a.handle }}</option>
      }
    </select>
    @if (busy()) {
      <p role="status">Checking discovery settings…</p>
    }
    @if (error()) {
      <app-notice kind="error">{{ error() }}</app-notice>
    }
    @if (success()) {
      <app-notice kind="success"
        >Saved. Good Bot will check affected people again before Dot sees them.</app-notice
      >
    }
    @if (data(); as d) {
      @if (!accounts().length) {
        <app-notice
          >Turn on Discover people in Accounts for each account you want to include.</app-notice
        >
      }
      <dl class="summary">
        <div>
          <dt>Waiting for checks</dt>
          <dd>{{ d.stats.awaiting_screening }}</dd>
        </div>
        <div>
          <dt>Ready for review</dt>
          <dd>{{ d.stats.qualified }}</dd>
        </div>
        <div>
          <dt>Filtered out</dt>
          <dd>{{ d.stats.excluded }}</dd>
        </div>
        <div>
          <dt>Sent to Dot today</dt>
          <dd>{{ d.stats.issued_today }}</dd>
        </div>
      </dl>
      <p>
        {{ d.stats.raw }} records including {{ d.stats.reviewed }} with a saved decision. Across all
        accounts, Dot has used {{ d.used }} of {{ d.daily }} reviews. Resets
        {{ d.reset * 1000 | date: 'short' }} local time.
      </p>
      @if (d.stats.excluded) {
        <section>
          <h3>Why people were filtered out</h3>
          <ul>
            @for (r of d.stats.reasons | keyvalue; track r.key) {
              <li>{{ describe(r.key) }} ({{ r.value }})</li>
            }
          </ul>
        </section>
      }
      @if (!account) {
        <p class="usa-hint">
          Choose an account above to see individual results, make exceptions or edit Dot’s review
          instructions.
        </p>
      }
      <form (input)="dirty.set(true)" (submit)="$event.preventDefault(); save(d)">
        <h3>{{ account ? 'Account filters' : 'Default filters' }}</h3>
        @if (account) {
          <div class="usa-checkbox">
            <input
              id="inherit"
              type="checkbox"
              class="usa-checkbox__input"
              name="inherit"
              #inherit
              [checked]="d.inherited"
              (change)="d.inherited = inherit.checked"
            />
            <label class="usa-checkbox__label" for="inherit"
              >Use default filters for this account</label
            >
          </div>
          <p class="usa-hint">
            Save with this checked to remove custom filters. Your review instructions stay separate.
          </p>
        } @else {
          <label class="usa-label" for="daily">Daily reviews across all accounts (0–10)</label>
          <p class="usa-hint">
            Zero pauses new reviews. Automatic checks continue without using Dot.
          </p>
          <input
            class="usa-input"
            id="daily"
            name="daily"
            type="number"
            required
            min="0"
            max="10"
            #daily
            [value]="d.daily"
            (input)="d.daily = daily.valueAsNumber"
          />
        }
        <fieldset [disabled]="!!account && d.inherited">
          <legend>Who should Dot consider?</legend>
          <div class="fields">
            @for (f of numbers; track f.key) {
              <div>
                <label class="usa-label" [for]="f.key"
                  >{{ f.label }} ({{ f.min }}–{{ f.max }})</label
                >
                <input
                  class="usa-input"
                  type="number"
                  required
                  [min]="f.min"
                  [max]="f.max"
                  [id]="f.key"
                  [name]="f.key"
                  #field
                  [value]="d.rules[f.key]"
                  (input)="d.rules[f.key] = field.valueAsNumber"
                />
              </div>
            }
          </div>
          <p class="usa-hint">
            We check up to ten public posts. Originals exclude boosts, and replies too unless the
            person talks with at least two others. Feed volume counts public posts and boosts in the
            last 24 hours, excluding replies. Zero removes the volume cutoff. Busy feeds still rank
            lower.
          </p>
          @for (f of words; track f.key) {
            <label class="usa-label" [for]="f.key">{{ f.label }}</label><input
              class="usa-input"
              [id]="f.key"
              [name]="f.key"
              [attr.maxlength]="f.key === 'languages' ? 100 : 300"
              #field
              [value]="d.rules[f.key]"
              (input)="d.rules[f.key] = field.value"
            />
          }
          <p class="usa-hint">
            Separate entries with commas. Leave blank for no restriction. Unknown languages pass.
            Keywords match any part of the text.
          </p>
          @for (f of flags; track f.key) {
            <div class="usa-checkbox">
              <input
                class="usa-checkbox__input"
                type="checkbox"
                [id]="f.key"
                [name]="f.key"
                #field
                [checked]="d.rules[f.key]"
                (input)="d.rules[f.key] = field.checked"
              />
              <label class="usa-checkbox__label" [for]="f.key">{{ f.label }}</label>
            </div>
          }
        </fieldset>
        @if (account) {
          <label for="rubric" class="usa-label">How should Dot judge a match?</label>
          <p class="usa-hint">
            You and Dot can refine these instructions over time. Up to 400 characters.
          </p>
          <textarea
            id="rubric"
            class="usa-textarea"
            required
            maxlength="400"
            name="rubric"
            #rubric
            [value]="d.rubric"
            (input)="d.rubric = rubric.value"
          ></textarea>
        }
        <button class="usa-button" [disabled]="busy()" type="submit">Save settings</button>
      </form>
      @if (account) {
        @if (dirty()) {
          <app-notice>Save settings before changing exceptions.</app-notice>
        }
        <h3>People who interacted with this account</h3>
        <p>
          Allow skips your filters. It cannot bypass stale interactions, protected relationships,
          opt-outs or earlier passes. Hide only removes someone from this queue. Neither action
          changes Mastodon.
        </p>
        @if (!d.rows.length) {
          <p>No interactions to show.</p>
        } @else {
          <table class="usa-table usa-table--stacked">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Last interaction</th>
                <th scope="col">Result</th>
                <th scope="col">Exception</th>
              </tr>
            </thead>
            <tbody>
              @for (row of d.rows; track row.seq) {
                <tr>
                  <td data-label="Person">{{ row.handle || 'Profile pending' }}</td>
                  <td data-label="Last interaction">
                    {{ row.kind }} · {{ row.last_touch * 1000 | date: 'mediumDate' }}
                  </td>
                  <td data-label="Result">
                    {{ describe(row.state) }}
                    @if (row.metrics; as m) {
                      <br />{{ m.originals }} originals, {{ m.replies }} replies,
                      {{ m.boosts }} boosts, {{ m.link_only }} link-only. Last day sampled at least
                      {{ m.feed_24h }} feed posts and {{ m.replies_24h }} replies.
                      @if (m.empty_bio) {
                        Empty bio.
                      }
                    }
                  </td>
                  <td data-label="Exception">
                    <select
                      class="usa-select"
                      [attr.aria-label]="'Exception for ' + row.handle"
                      [disabled]="busy() || dirty()"
                      #choice
                      [value]="row.preference || ''"
                      (change)="
                        change(row.seq, choice.value || null); choice.value = row.preference || ''
                      "
                    >
                      <option value="">Automatic</option>
                      <option value="include">Allow</option>
                      <option value="exclude">Hide</option>
                    </select>
                  </td>
                </tr>
              }
            </tbody>
          </table>
          @if (d.before) {
            <button
              type="button"
              class="usa-button"
              [disabled]="busy() || dirty()"
              (click)="load(d.before)"
            >
              Show more people
            </button>
          }
        }
      }
    }
  `,
})
export class PeoplePage {
  readonly dirty = signal(false);
  readonly api = inject(OwnerApi);
  readonly data = signal<Discovery | null>(null);
  readonly accounts = signal<Account[]>([]);
  readonly busy = signal(false);
  readonly success = signal(false);
  readonly error = signal('');
  account = '';
  readonly numbers = [
    { key: 'days', label: 'Interaction within days', min: 1, max: 90 },
    { key: 'activeDays', label: 'Public writing within days', min: 1, max: 365 },
    { key: 'age', label: 'Minimum account age in days', min: 0, max: 3650 },
    { key: 'originals', label: 'Minimum original posts', min: 0, max: 10 },
    { key: 'boosts', label: 'Maximum boost %', min: 0, max: 100 },
    { key: 'links', label: 'Reject at link-only %', min: 1, max: 100 },
    { key: 'volume', label: 'Maximum feed posts per day', min: 0, max: 50 },
  ] as const;
  readonly words = [
    { key: 'languages', label: 'Preferred language codes, e.g. en, de' },
    { key: 'avoidBio', label: 'Skip bios containing' },
    { key: 'avoidPosts', label: 'Skip posts containing' },
  ] as const;
  readonly flags = [
    { key: 'followersOnly', label: 'Only people who follow this account' },
    { key: 'bots', label: 'Consider declared bots' },
    { key: 'bridges', label: 'Skip known bridge accounts' },
    {
      key: 'ratio',
      label:
        'Skip people following over four times their follower count when both counts exceed 5,000',
    },
  ] as const;
  constructor() {
    void this.load();
  }
  describe(key: string) {
    const names: Record<string, string> = {
      stale: 'Interaction outside the time window',
      pending: 'Waiting for checks',
      qualified: 'Ready for review',
      following: 'Already following',
      requested: 'Follow requested',
      issued: 'Sent to Dot',
      resting: 'Reviewed or waiting to reconsider',
      inactive_or_undated: 'No recent dated public writing',
      high_volume: 'Too many feed posts',
      new_or_undated: 'Account too new or age unknown',
      language: 'No preferred language in sample',
      few_originals: 'Too little of their own writing',
      link_feed: 'Only links to one site, never talks to anyone',
      low_ratio: 'Low follower ratio',
      link_only: 'Too many link-only posts',
      unavailable_or_opted_out: 'Unavailable or opted out',
      own_or_invalid: 'Own or invalid profile',
      oversized: 'Response too large to check',
    };
    return names[key] ?? key.replaceAll('_', ' ');
  }
  select(id: string) {
    this.account = id;
    this.data.set(null);
    void this.load();
  }
  load(before?: number) {
    return this.request({ action: 'view', account: this.account || undefined, before }, !!before);
  }
  save(d: Discovery) {
    return this.request(
      this.account
        ? {
            action: 'settings',
            account: this.account,
            rules: d.inherited ? null : d.rules,
            rubric: d.rubric,
          }
        : { action: 'defaults', rules: { ...d.rules, daily: d.daily } },
    );
  }
  change(seq: number, preference: string | null) {
    return this.request({ action: 'preference', account: this.account, seq, preference });
  }
  private async request(cmd: { action: string; [key: string]: unknown }, append = false) {
    this.busy.set(true);
    this.error.set('');
    this.success.set(false);
    try {
      if (!this.accounts().length)
        this.accounts.set(
          (await this.api.listAccounts()).filter((a) => a.discovery && a.status === 'active'),
        );
      const d = await this.api.people(cmd);
      if (append) d.rows = [...(this.data()?.rows ?? []), ...d.rows];
      this.dirty.set(false);
      this.data.set(d);
      this.success.set(cmd.action !== 'view');
    } catch (e) {
      this.error.set(
        e instanceof ApiError && e.code === 'invalid_request'
          ? 'Check whole numbers, language codes and review instructions. Refresh if account permissions changed.'
          : 'Could not load or save discovery settings. Refresh to verify your changes.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
