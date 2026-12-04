# Composer balance

Adds the account's remaining topped-up balance to the statistics row under the
chat composer: one more reading in the same line that already carries tokens
per second, the cache hit rate, and the Context meter. It sits after the
Context meter.

- The number is the Platform wallet the Settings account page reads
  (`account/getBalance`), so it matches the "Topped-up balance" row there.
  Positive amounts are truncated to cents, positive sub-cent amounts show as
  `<0.01`, and granted (bonus) credit appears in the hover text. Hovering also
  names the reading and the refresh hint.
- The reading refreshes when the account state changes, every five minutes
  while the page is visible, when the page becomes visible again, and when you
  click it.
- A wallet read that failed shows a muted `—` until a later read succeeds. With
  no signed-in account the row is unchanged, and so is a session that has no
  composer statistics row yet.

Implementation notes: the entry registers in the `conversation.composer.dock`
list with `order: 2` (ui-chat owns `activity` at 0 and `usage` at 1) and asks for
the last flex position, because ui-conversation appends its Context meter after
the slot content. Turning the bundle off removes the reading and leaves the
shipped row untouched.

## Files

| File | Role |
|---|---|
| `client.js` | Browser half: the pill, the account read, and its styles |
| `index.js` | Host half; registers nothing |
| `cordis.patch.yml` | Inserts the Host row |
| `locale/*.json` | Plugin Manager title and description |
