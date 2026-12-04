/**
 * Balance pill: the remaining topped-up account balance as one more reading in
 * the composer statistics row, placed after the Context meter.
 *
 * The row is `conversation.composer.dock` (ui-conversation renders it under the
 * composer card): ui-chat fills it with the speed pill (`activity`, order 0) and
 * the cache pill (`usage`, order 1), and ui-conversation appends its Context
 * meter after the slot content. This entry registers with a later order and
 * also asks for the last flex position, so the reading follows the meter.
 *
 * The wallet comes from `account/getBalance`, the same Host call the Settings
 * account page makes. The account state, the Remote carrier, and the sign-in
 * itself can all arrive after this plugin applies, so the first reading retries
 * on a short schedule until a wallet answer lands.
 */
window.__ModuleLoader__.load({
  id: '@local/balance-pill',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'balance-pill'
    /** Coalescing window for ambient reads: timers and visibility changes only. */
    const AMBIENT_MIN_MS = 60000
    /** Refresh interval once the row has a reading. */
    const POLL_MS = 300000
    /** First-reading retry: every 3 s, for up to ten minutes. */
    const RETRY_MS = 3000
    const RETRY_LIMIT = 200

    // ---------------------------------------------------------------- dictionaries
    const en = {
      balance: 'Topped-up balance',
      bonus: 'Granted balance',
      unavailable: 'Balance unavailable',
      refresh: 'Press to refresh',
    }
    const zh = {
      balance: '充值余额',
      bonus: '赠金余额',
      unavailable: '余额不可用',
      refresh: '点击刷新余额',
    }
    const ru = {
      balance: 'Пополненный баланс',
      bonus: 'Предоставленный баланс',
      unavailable: 'Баланс недоступен',
      refresh: 'Нажмите, чтобы обновить',
    }

    // ---------------------------------------------------------------- formatting
    /**
     * Group the integer digits of one amount.
     * @param digits - integer digits without sign.
     * @returns the same digits with thousands separators.
     */
    function groupDigits(digits) {
      return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    }

    /**
     * Format one wallet amount the way the Account page does: two decimals,
     * digit grouping, positive amounts truncated to cents, positive sub-cent
     * amounts as `<0.01`, and negative magnitudes rounded with a 0.01 floor.
     * @param wallet - `{ currency, balance }` wallet from the account read.
     * @returns the display amount including its currency symbol.
     */
    function formatWallet(wallet) {
      const symbol = wallet?.currency === 'CNY' ? '¥' : '$'
      const raw = wallet === undefined ? '' : String(wallet.balance)
      const value = Number(raw)
      if (!Number.isFinite(value)) return symbol + raw
      if (value > 0 && value < 0.01) return symbol + '<0.01'
      const negative = value < 0
      const magnitude = Math.abs(value)
      let fixed
      if (negative) {
        const cents = Math.max(Math.round(magnitude * 100), 1)
        fixed = (cents / 100).toFixed(2)
      } else {
        // Truncate to cents on the decimal text so binary rounding cannot round up.
        const text = magnitude.toFixed(10)
        const dot = text.indexOf('.')
        fixed = text.slice(0, dot) + '.' + text.slice(dot + 1, dot + 3)
      }
      const [whole, fraction] = fixed.split('.')
      return (negative ? '-' : '') + symbol + groupDigits(whole) + '.' + fraction
    }

    /**
     * Report whether any wallet still holds credit.
     * @param wallets - wallets to inspect.
     * @returns true when at least one wallet holds a positive amount.
     */
    function hasCredit(wallets) {
      return wallets.some(wallet => Number(wallet.balance) > 0)
    }

    // ---------------------------------------------------------------- balance state
    const listeners = new Set()
    let state = { phase: 'idle', wallets: [], bonus: [], failures: 0 }
    let signature = 'idle'
    /** Whether a wallet answer has ever landed; before that a failure stays silent. */
    let everReady = false

    /** @returns the current snapshot; the same object until the state changes. */
    function getSnapshot() {
      return state
    }

    /**
     * Subscribe to balance state changes.
     * @param listener - callback after each change.
     * @returns the unsubscribe function.
     */
    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    /**
     * Publish a new balance state, dropping repeats so the row does not rerender for nothing.
     * @param next - next state.
     * @returns nothing.
     */
    function publish(next) {
      const wallets = next.wallets ?? []
      const bonus = next.bonus ?? []
      const failures = next.failures ?? 0
      const nextSignature = next.phase + '|' + failures + '|'
        + wallets.map(wallet => wallet.currency + wallet.balance).join(',')
        + '|' + bonus.map(wallet => wallet.currency + wallet.balance).join(',')
      if (nextSignature === signature) return
      signature = nextSignature
      state = { phase: next.phase, wallets, bonus, failures }
      for (const listener of listeners) listener()
    }

    /**
     * Build the balance reader for this Client plugin.
     *
     * Every attempt re-reads the account state, and `pending` is cleared on every
     * path — including the states that return without a request — so the retry
     * schedule is never swallowed by a read that never started.
     *
     * Ambient reads (timers, visibility changes) coalesce on a window; a read
     * that follows an account event must run, because the account stream reports
     * a sign-in only once. A read in flight absorbs the next request so a burst
     * of events costs one Platform query.
     * @param ctx - Client plugin context.
     * @returns the reader.
     */
    function createLoader(ctx) {
      let pending
      let queued = false
      let lastAmbient = 0
      let load
      const run = async () => {
        try {
          const wallet = ctx.remote.account
          if (typeof wallet?.getBalance !== 'function') {
            // The Remote carrier is still connecting; the retry schedule returns.
            publish({ phase: 'connecting', failures: state.failures })
            return
          }
          const client = ctx.accountUi.clientMetadata(ctx.locale.getSnapshot().active)
          const result = await wallet.getBalance(client)
          if (result?.ok !== true) {
            // A refused call is not a wallet answer: the grant or the connection may
            // still be opening, so the schedule keeps asking.
            publish({ phase: 'failed', failures: state.failures + 1 })
            return
          }
          const value = result.value
          if (value === null || value === undefined) publish({ phase: 'signed-out', failures: 0 })
          else if (value.status === 'ready') {
            everReady = true
            publish({ phase: 'ready', wallets: value.value, bonus: value.bonusWallets, failures: 0 })
          } else publish({ phase: 'failed', failures: state.failures + 1 })
        } catch (error) {
          console.error('[balance-pill] balance read failed', error)
          publish({ phase: 'failed', failures: state.failures + 1 })
        } finally {
          pending = undefined
          if (queued) {
            queued = false
            void load({})
          }
        }
      }
      load = function loadBalance(options) {
        if (options?.ambient === true) {
          const now = Date.now()
          if (now - lastAmbient < AMBIENT_MIN_MS) return undefined
          lastAmbient = now
        }
        if (pending !== undefined) {
          queued = true
          return pending
        }
        pending = run()
        return pending
      }
      return load
    }

    // ---------------------------------------------------------------- presentation
    /**
     * The coin reading glyph; the row draws every pill icon at 14px.
     * @returns the coin svg.
     */
    function CoinIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('circle', { cx: 8, cy: 8, r: 6.1, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 }),
      h('path', { d: 'M8 4.9v1.5M8 9.6v1.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      h('circle', { cx: 8, cy: 8, r: 1.5, fill: 'currentColor' }))
    }

    /**
     * The dock entry: one statistics pill carrying the topped-up balance.
     * @param props - translator and balance reader.
     * @returns the pill, a failed reading, or nothing while the balance is unknown.
     */
    function BalancePill({ t, load }) {
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot)
      if (snapshot.phase === 'ready' && snapshot.wallets.length > 0) {
        const amount = snapshot.wallets.map(formatWallet).join(' · ')
        const bonus = snapshot.bonus.filter(wallet => Number(wallet.balance) > 0).map(formatWallet).join(' · ')
        const title = [t('balance') + ': ' + amount, bonus === '' ? undefined : t('bonus') + ': ' + bonus, t('refresh')]
          .filter(part => part !== undefined).join(' · ')
        const empty = !hasCredit(snapshot.wallets) && !hasCredit(snapshot.bonus)
        return h(Pill, { title, text: amount, tone: empty ? 'empty' : undefined, load })
      }
      if (snapshot.phase === 'failed') {
        // A first reading that never landed stays silent so a start-up refusal does
        // not flash a dash; a later failure replaces the reading it had.
        if (!everReady && snapshot.failures < 3) return null
        return h(Pill, { title: t('unavailable'), text: '—', tone: 'muted', load })
      }
      // No wallet to show yet: signed out, still connecting, or waiting on the
      // account stream. The row keeps its ordinary readings until one lands.
      return null
    }

    /**
     * One statistics pill in the dock's reading row.
     * @param options - full reading text, visible label, tone, and the refresh callback.
     * @returns the pill anchor.
     */
    function Pill({ title, text, tone, load }) {
      return h('span', { className: 'dsh-blp-anchor', 'data-composer-stat': 'balance' },
        h('button', {
          type: 'button',
          className: 'dsh-blp-pill' + (tone === undefined ? '' : ' dsh-blp-pill-' + tone),
          title,
          'aria-label': title,
          onClick: () => { void load({}) },
        },
        h(CoinIcon),
        h('span', { className: 'dsh-blp-label' }, text)))
    }

    const styles = `
.dsh-blp-anchor {
  display: inline-flex;
  min-width: 0;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
  /* The Context meter renders after the slot content; claim the last flex seat. */
  order: 1;
}
.dsh-blp-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  max-width: 100%;
  padding: 1px 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-variant-numeric: tabular-nums;
  line-height: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.dsh-blp-pill svg { width: 14px; height: 14px; flex: none; }
.dsh-blp-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
@media (hover: hover) {
  .dsh-blp-pill:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}
.dsh-blp-pill-muted { color: var(--dsw-alias-label-tertiary); }
.dsh-blp-pill-empty { color: var(--dsw-alias-state-error-primary); }
`

    return {
      // `remote` is the Remote carrier and `remote.account` is the namespace on
      // it: reading `ctx.remote.account` needs that exact path declared, the
      // carrier alone is refused.
      inject: ['slots', 'locale', 'remote', 'remote.account', 'accountUi'],
      /**
       * Register the dictionaries, the refresh schedule, the styles, and the dock pill.
       * @param ctx - Client plugin context.
       * @returns nothing.
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh, ru }), 'balance-pill: dictionaries')
        const t = ctx.locale.bind(NS)
        const load = createLoader(ctx)
        // The account stream already refreshes profile data; follow its changes and
        // the explicit Settings refresh, so a top-up lands without a page reload.
        ctx.on('account-ui/change', () => { void load({}) })
        ctx.on('account-ui/refresh', () => { void load({}) })
        // The account stream, the Remote carrier, and the sign-in itself can all
        // arrive after this plugin mounted, and the stream reports a sign-in once;
        // keep asking until the first wallet answer arrives.
        ctx.effect(() => {
          let ticks = 0
          const timer = window.setInterval(() => {
            ticks += 1
            if (state.phase === 'ready' || ticks > RETRY_LIMIT) {
              window.clearInterval(timer)
              return
            }
            void load({})
          }, RETRY_MS)
          return () => { window.clearInterval(timer) }
        }, 'balance-pill: first reading')
        ctx.effect(() => {
          const timer = window.setInterval(() => {
            if (document.visibilityState === 'hidden') return
            void load({ ambient: true })
          }, POLL_MS)
          const onVisibility = () => {
            if (document.visibilityState === 'visible') void load({ ambient: true })
          }
          document.addEventListener('visibilitychange', onVisibility)
          return () => {
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', onVisibility)
          }
        }, 'balance-pill: refresh schedule')
        ctx.effect(() => {
          const element = document.createElement('style')
          element.setAttribute('data-dsh-balance-pill', '')
          element.textContent = styles
          document.head.appendChild(element)
          return () => { element.remove() }
        }, 'balance-pill: styles')
        void load({})
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register(
          { name: 'conversation.composer.dock', id: 'balance', order: 2 },
          () => h(BalancePill, { t, load }),
        ))
      },
    }
  },
})
