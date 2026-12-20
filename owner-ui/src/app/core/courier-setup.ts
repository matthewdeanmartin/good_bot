import type { CourierState } from './owner-api.service';

export interface FollowPlan {
  account: string;
  handle: string;
  target: string;
  uri: string;
}
export function followPlan(
  s: CourierState,
  target: { handle: string; uri: string },
): FollowPlan | null {
  if (
    s.ready ||
    s.error !== 'missing_follow' ||
    !s.account ||
    !s.handle ||
    !s.missing?.some(
      (m) =>
        m.handle === target.handle &&
        m.uri === target.uri &&
        (m.status === 'missing' || m.status === 'unknown'),
    )
  )
    return null;
  return { account: s.account, handle: s.handle, target: target.handle, uri: target.uri };
}

export interface RepairPlan {
  account: string;
  handle: string;
  checks: string[];
}

const settings = new Map<string, string>([
  ['bot', 'Mark this as an automated account.'],
  ['locked', 'Require approval for new followers.'],
  ['discoverable', 'Turn off profile discovery.'],
  ['indexable', 'Exclude public posts from search results.'],
  ['hide_collections', 'Hide follows and followers.'],
  ['privacy', 'Set default posting visibility to followers only.'],
  ['notifications', 'Drop notifications from people the bot does not follow.'],
]);
export function repairPlan(s: CourierState): RepairPlan | null {
  if (
    !s.account ||
    !s.handle ||
    !s.checks?.length ||
    s.ready ||
    !s.checks.every((key) => settings.has(key))
  )
    return null;
  return { account: s.account, handle: s.handle, checks: s.checks };
}
export function instructions(plan: RepairPlan): string[] {
  return plan.checks.map((key) => settings.get(key) ?? 'Check the bot profile manually.');
}
export function profilePatch(plan: RepairPlan) {
  const patch: Record<string, unknown> = {};
  for (const key of plan.checks) {
    switch (key) {
      case 'bot':
      case 'locked':
      case 'hide_collections':
        patch[key] = true;
        break;
      case 'discoverable':
      case 'indexable':
        patch[key] = false;
        break;
      case 'privacy':
        patch['source'] = { privacy: 'private' };
        break;
    }
  }
  return patch;
}
export function courierProblem(code: string): string {
  switch (code) {
    case 'unsafe_profile':
      return 'This Worker could not verify the bot’s profile. Check the bot flag, follower approval, hidden follows, discovery, indexing and default visibility. Older Workers require a direct default that standard Mastodon cannot set. Update the Worker before retrying.';
    case 'unsafe_notifications':
      return 'Set notifications from people the bot does not follow to Drop.';
    case 'wrong_courier':
      return 'Sign in as the same courier account you connected earlier. Your saved permissions have not changed.';
    case 'owned_courier':
      return 'Sign in with a dedicated bot. Choose a separate Courier account for Dot.';
    case 'invalid_courier_identity':
      return 'Use a local, active Mastodon account that has not moved.';
    case 'missing_follow':
      return 'At least one account you enabled under Allow messages from Dot is missing from Dot’s follow list. Follow it as Dot, or turn off that permission on Accounts. You don’t need to follow Dot back.';
    case 'blocked_account':
      return 'Dot follows one of your accounts without permission to message it. Unfollow that account as Dot, or turn on Allow messages from Dot for it on Accounts.';
    case 'courier_scopes':
      return 'Mastodon did not confirm access to the Courier account. Reconnect the dedicated bot.';
    default:
      return 'Check the bot settings and follow list, then try again. Error: ' + code;
  }
}
