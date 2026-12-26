// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useCoreNavigate } from '../../../navigation/hooks/useCoreNavigate'
import { useKeysignMutationListener } from '../../../mpc/keysign/action/state/keysignMutationListener'
import { Review } from './Review'
import { RouteClock } from './RouteClock'
import { key } from './plan'

vi.mock('../../../chain/providers/WalletCoreProvider', () => ({
  useAssertWalletCore: () => ({}),
}))
vi.mock('../../state/currentVault', () => ({
  useCurrentVaultNullablePublicKey: () => null,
}))
vi.mock('./copy', () => ({
  useMagicCopy: () => ({
    changed: 'blocked',
    autoStopped: 'paused',
    left: 'left',
    elapsed: 'elapsed',
    delayed: 'delayed',
  }),
  useFormatMagicEta: () => String,
}))
vi.mock('./portfolio', () => ({
  readBalance: async () => 0n,
  deadline: p => p,
}))
vi.mock('../../../mpc/keysign/action/KeysignActionProvider', () => ({
  KeysignActionProvider: vi.fn(),
}))
vi.mock('../../../mpc/keysign/fee/tronMemoFee', () => ({
  getKeysignFeeAmount: vi.fn(),
}))
vi.mock('../../../mpc/keysign/start/StartKeysignProviders', () => ({
  StartKeysignProviders: ({ children }) => children,
}))
vi.mock('../../../mpc/keysign/start/StartKeysignFlow', () => ({
  StartKeysignFlow: () => {
    const listener = useKeysignMutationListener()
    return (
      <button onClick={() => listener.onSuccess({ txs: [{ hash: 'test' }] })}>
        mock broadcast
      </button>
    )
  },
}))
vi.mock('../../send/verify/SendVerify', () => ({
  SendVerify: () => <Prompt />,
}))
vi.mock('../verify/SwapVerify', () => ({
  SwapVerify: ({ swapQuote }) => <Prompt swapQuote={swapQuote} />,
}))
const from = {
  chain: 'Ethereum',
  address: 'own',
  ticker: 'ETH',
  decimals: 18,
  balance: 100n,
}
const to = {
  ...from,
  chain: 'Solana',
  ticker: 'SOL',
  address: 'other',
  balance: 0n,
}
let amount = '10'
function Prompt({ swapQuote }) {
  const navigate = useCoreNavigate()
  const keysign = {
    coin: from,
    toAmount: amount,
    toAddress: 'dest',
    swapPayload: swapQuote
      ? {
          case: 'oneinchSwapPayload',
          value: { fromAmount: amount, toCoin: to },
        }
      : undefined,
  }
  return (
    <button
      onClick={() =>
        navigate({
          id: 'keysign',
          state: {
            securityType: 'fast',
            keysignPayload: { keysign },
            swapQuote,
          },
        })
      }
    >
      approve
    </button>
  )
}
const setup = (
  swap = false,
  stale = false,
  invoice = false,
  automatic = undefined,
  remaining = []
) => {
  const entry = {
    id: 'initial',
    phase: 'review',
    goal: {
      pay: true,
      address: 'dest',
      asset: key(from),
      source: invoice ? { tab: 1 } : undefined,
    },
    leg: {
      from: { asset: key(from), chain: 'Ethereum' },
      input: '10',
      credit: swap ? { asset: key(to) } : undefined,
    },
  }
  const store = { task: stale ? { id: 'other' } : entry, forgeDiagnostics: [] }
  vi.stubGlobal('chrome', {
    runtime: { id: 'test' },
    storage: {
      session: {
        get: async () => store,
        set: async data => Object.assign(store, data),
      },
    },
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name, fn) => fn() },
  })
  const update = vi.fn()
  const step = swap
    ? {
        from,
        to,
        input: 10n,
        quote: { requestedAmount: 10n, expiresAt: Date.now() + 10000 },
      }
    : undefined
  render(
    <Review
      scope="task"
      automatic={automatic}
      checkInvoice={async () => false}
      entry={entry}
      steps={step ? [step, ...remaining] : []}
      from={from}
      close={vi.fn()}
      update={update}
      fail={() => {
        throw Error()
      }}
    />
  )
  expect(screen.queryByText('mock broadcast')).toBeNull()
  fireEvent.click(screen.getByText('approve'))
  return { store, update }
}
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  amount = '10'
})
it.each([
  [1, 5],
  [31, 35],
  [75, 75],
  [91, 120],
])('waits for both the quoted and displayed %i-second estimate', (eta, end) => {
  vi.useFakeTimers()
  const leg = {
    sentAt: Date.now() - (end - 1) * 1000,
    stepSeconds: eta,
    routeSeconds: eta,
  }
  render(<RouteClock entry={{ history: [], leg }} />)
  const timer = screen.getByRole('timer')
  expect(timer.textContent).toMatch(/^left 1 · elapsed /)
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(timer.textContent).toMatch(/^delayed · elapsed /)
})
it('resumes without inventing a start time or a missing estimate', () => {
  vi.useFakeTimers()
  const { rerender } = render(<RouteClock entry={{ history: [], leg: {} }} />)
  expect(screen.queryByRole('timer')).toBeNull()
  const leg = { sentAt: Date.now() - 65000 }
  rerender(<RouteClock entry={{ history: [], leg }} />)
  expect(screen.getByRole('timer').textContent).toBe('elapsed 01:05')
})
it.each([true, false])(
  'hands off only after approval and records returned hash (swap %s)',
  async swap => {
    const { store, update } = setup(swap)
    const finish = await screen.findByText('mock broadcast')
    expect(store.task.phase).toEqual('signing')
    expect(store.task).not.toHaveProperty('steps')
    expect(store.task.leg.sentAt).toBeUndefined()
    const before = Date.now()
    fireEvent.click(finish)
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(store.task.phase).toEqual('waiting')
    expect(store.task.leg.hashes).toEqual(['test'])
    expect(store.task.leg.sentAt).toBeGreaterThanOrEqual(before)
    expect(store.task.leg.sentAt).toBeLessThanOrEqual(Date.now())
  }
)
it('blocks fee-reduced payment at final refresh', async () => {
  amount = '9'
  const { store } = setup()
  await screen.findByText('blocked')
  expect(store.task.phase).toEqual('review')
})
it('a stale tab cannot sign', async () => {
  const { store } = setup(true, true)
  await screen.findByText('blocked')
  expect(store.task.id).toEqual('other')
})
it('blocks approval when a later quote expires in manual review', async () => {
  const later = { input: 7n, quote: { requestedAmount: 7n, expiresAt: 0 } }
  const { store } = setup(true, false, false, undefined, [later])
  await screen.findByText('blocked')
  expect(store.task.phase).toBe('review')
  expect(store.forgeDiagnostics).toMatchObject([
    { stage: 'review', result: 'quote-stale' },
  ])
  expect(screen.queryByText('mock broadcast')).toBeNull()
})
it('rechecks the whole route after refreshing automatic signing costs', async () => {
  const later = {
    input: 7n,
    quote: { requestedAmount: 7n, expiresAt: Date.now() + 10000 },
  }
  const check = vi.fn(async () => {
    later.quote.expiresAt = 0
    return true
  })
  const { store } = setup(
    true,
    false,
    false,
    {
      check,
      signal: new AbortController().signal,
    },
    [later]
  )
  await screen.findByText('paused')
  expect(check).toHaveBeenCalledTimes(1)
  expect(store.task.phase).toBe('review')
  expect(store.forgeDiagnostics).toMatchObject([
    { stage: 'review', result: 'quote-stale' },
  ])
  expect(screen.queryByText('mock broadcast')).toBeNull()
})
it.each([true, false])(
  'an invoice change blocks signing (swap %s)',
  async swap => {
    const { store } = setup(swap, false, true)
    await screen.findByText('blocked')
    expect(screen.queryByText('mock broadcast')).toBeNull()
    expect(store.task.phase).toEqual('review')
  }
)

it.each([true, false])(
  'checks the rebuilt payload before starting Magic Fast Sign (swap %s)',
  async swap => {
    const check = vi.fn(async () => false)
    const { store } = setup(swap, false, false, {
      check,
      signal: new AbortController().signal,
    })
    await screen.findByText('paused')
    expect(check).toHaveBeenCalledTimes(1)
    expect(check.mock.calls[0][0].toAmount).toBe('10')
    expect(store.task.phase).toBe('review')
    expect(screen.queryByText('mock broadcast')).toBeNull()
  }
)
it('does not persist permission on the transition to signing', async () => {
  const { store } = setup(false, false, false, {
    check: async () => true,
    signal: new AbortController().signal,
  })
  await screen.findByText('mock broadcast')
  expect(store.task.phase).toBe('signing')
  expect(store.task).not.toHaveProperty('automatic')
})
it('checks revocation after the last asynchronous check', async () => {
  const controller = new AbortController()
  const { store } = setup(false, false, false, {
    signal: controller.signal,
    check: async () => {
      controller.abort()
      return true
    },
  })
  await screen.findByText('paused')
  expect(store.task.phase).toBe('review')
})
