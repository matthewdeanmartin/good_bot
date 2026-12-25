# Sweep: the good stuff, without reading everything

Added in 0.14.0 after an agent using staging reported that six pages of Home
covered four minutes, and that `digest` sampled the feed again on every page.

## Sampling

`sweep` reads up to five sources through one account. Ten pages of 40 are shared
between them. Mastodon status IDs contain a timestamp, so `max_id` can jump to a
point in time and `min_id` returns the oldest posts still retained. The newest
page comes first, then the oldest, then evenly spaced points between them. The
default window is one day, or 30 days for a single author. Bookmarks page in
saved order with no window. When IDs carry no usable time, page in order.

Mastodon retains about 800 posts in Home and in each list. Ten pages therefore
read about half of a completely full feed, and a single post nobody shared can
fall between pages. `every_post_scanned` reports this. A shorter window or fewer
sources gives fuller coverage.

On a busy feed those points are fetched together, with at most four requests in
flight. On a quiet one pages are joined end to end instead, so nothing is
skipped.

Merge boosts into the original and remember who shared it. Mastodon itself folds
recent repeat boosts in Home, so `boosted_by` is a lower bound. Skip the owner's
own posts. Show at most two posts per author and one per conversation.

## Modes

| Mode | Evidence |
|---|---|
| `social` | People the owner replies to (last 40 own posts, private ones ignored), people who replied to or mentioned the owner in 90 days, mutuals, posts shared by several people |
| `discussion` | At least three distinct participants, checked against the thread for up to ten posts |
| `gems` | Authors with one or two posts in the pool, taken in turn from six parts of the window. Popularity is ignored. |
| `interests` | Bookmarked authors and links, favourited authors (last 40), followed hashtags, presence in several sources |
| `top` | (likes + 1) × (boosts + 1) × √(replies + 1), at least one like |
| `mix` | One from each in turn |

Recent correspondents come from the inbox poll and cost no request. Relationship
checks cover at most 120 authors already in the pool, strongest posts first.
`some_authors_unchecked` reports the rest.

## Rows

Previews are 250 characters in any script. Withheld posts keep their places by
default. With `exclude_withheld` they leave the pool before ranking, so readable
posts fill the shortlist at no extra cost to the server.

## Tone

Fixed rules in `worker/src/mcp/tone.ts`, adapted from Mawkingbird's Calm mode.
Swearing alone and content warnings are not hostility here. A ratio (many
replies, few likes) is only `mixed` until the replies are read, because a
friendly question has the same shape. Angry replies, hostile wording or a
hostile quote post make it `heated`. Five or more quotes that outnumber likes
and boosts make it at least `mixed`. The word list is English. Other languages
are `unknown` unless the replies say otherwise. The rules cannot separate
justified anger from bait, so the agent decides.

Heated posts never share a page with the rest and never appear on page one. An
agent reads a whole page, so moving something lower on the page does nothing.

## Speed

Mastodon's response time dominates. Feed pages, the owner's habits, mutual
checks and thread checks overlap where they do not depend on each other, with at
most four requests in flight. The refs of a page are saved in one statement.
With `DEBUG` on, coverage has a `timing` object: `feeds_ms` for sampling,
`checks_ms` for mutual and thread checks, `slowest_call_ms`, `oversized_retries`
and `page_ms` for saving and rendering.

## Snapshots

The order is saved in D1 for an hour: status IDs, reason codes, tone, boost
times, names of matched filters and the handles of up to three sharers. A
filter can match only the boost, so its name must outlive the wrapper. No post text. Later pages fetch up to 20 posts
in one request, so edits, deletions and new filters apply. The same request
within 15 minutes reuses the snapshot. `digest` and `discussions` page the same
way. A digest groups by shared link or thread, not by hashtag.
