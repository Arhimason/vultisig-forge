// @vitest-environment happy-dom
import { getTxBlockaidValidation } from '@vultisig/core-chain/security/blockaid/tx/validation'
import { KeysignReviewSheet } from '../../../mpc/keysign/review/KeysignReviewSheet'
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AutoStart } from '../../../mpc/keysign/prompt/autoStart'
import { FastVaultStartKeysignPrompt } from '../../../mpc/keysign/prompt/FastVaultStartKeysignPrompt'
import {
  authorize,
  checkBudget,
  correctionFor,
  eligible,
  defaultChecked,
  matchesRoute,
  readPreferences,
} from './autoSign'
import { key, planPayment } from './plan'
import { settle } from './session'

const { navigate, prices, tokenPrices, cache } = vi.hoisted(() => ({
  navigate: vi.fn(),
  prices: vi.fn(),
  tokenPrices: vi.fn(),
  cache: vi.fn(),
}))
vi.mock('@vultisig/core-chain/coin/price/getCoinPrices', () => ({
  getCoinPrices: prices,
}))
vi.mock('@vultisig/core-chain/coin/price/evm/getErc20Prices', () => ({
  getErc20Prices: tokenPrices,
}))
vi.mock('../../../navigation/hooks/useCoreNavigate', () => ({
  useCoreNavigate: () => navigate,
}))
vi.mock('../../state/currentVault', () => ({
  useCurrentVault: () => ({ publicKeys: { ecdsa: 'test' } }),
}))
vi.mock('../../../mpc/fast/passwordCache', () => ({
  getCachedVaultPassword: cache,
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: s => s }) }))
vi.mock('@lib/ui/buttons/Button', () => ({
  Button: ({ onClick, children }) => (
    <button onClick={onClick}>{children}</button>
  ),
}))
vi.mock('@lib/ui/modal/Backdrop', () => ({
  Backdrop: ({ children }) => <div>{children}</div>,
}))
vi.mock('@lib/ui/theme/getters', () => ({ getColor: () => () => '' }))
vi.mock('@lib/ui/inputs/checkbox/Checkbox', () => ({
  Checkbox: ({ value, onChange }) => (
    <input
      type="checkbox"
      checked={value}
      onChange={e => onChange(e.target.checked)}
    />
  ),
}))
vi.mock('@lib/ui/inputs/PasswordInput', () => ({ PasswordInput: () => null }))
vi.mock('@lib/ui/text', () => ({
  Text: ({ children }) => <span>{children}</span>,
}))
vi.mock('@lib/ui/icons/IconWrapper', () => ({ IconWrapper: () => null }))
vi.mock('@lib/ui/buttons/IconButton', () => ({
  IconButton: ({ onClick, className }) => (
    <button className={className} onClick={onClick}>
      cancel
    </button>
  ),
}))
const prefs = { enabled: true, remember: true, limit: 100, corrections: 2 }
const fee = {
  chain: 'BSC',
  address: 'own',
  decimals: 2,
  priceProviderId: 'bnb',
  price: 1,
  gas: 5n,
  balance: 20000n,
}
const token = { ...fee, id: '0xAb', priceProviderId: undefined }
const route = {
  fee,
  assets: [fee, token],
  dest: token,
  amount: 10000n,
  sendGas: 10n,
  steps: [],
}
const step = {
  kind: 'swap',
  provider: 'local',
  input: 10000n,
  output: 10000n,
  from: token,
  to: fee,
  quote: { recipient: 'own' },
}
const trade = { ...route, steps: [step], dest: fee }
const entry = {
  goal: { pay: true, address: 'test' },
  baseUsd: 100,
  history: [],
}
const payload = { blockchainSpecific: {}, toAddress: 'router' }
const local = vi.fn()
beforeEach(() => {
  vi.stubGlobal('chrome', { storage: { local: { get: local } } })
  local.mockResolvedValue({})
  prices.mockResolvedValue({ bnb: 1 })
  tokenPrices.mockResolvedValue({ '0xab': 1 })
  cache.mockResolvedValue(null)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
it('defaults to $100 inclusive, permits opt-in above the threshold and blocks missing prices', async () => {
  expect(await readPreferences()).toEqual(prefs)
  expect(eligible(route, prefs)).toBe(true)
  expect(defaultChecked(route, prefs)).toBe(true)
  const higher = { ...route, amount: 10001n }
  expect(eligible(higher, prefs)).toBe(true)
  expect(defaultChecked(higher, prefs)).toBe(false)
  expect(eligible(route, { ...prefs, enabled: false })).toBe(false)
  expect(eligible({ ...route, fee: { ...fee, price: 0 } }, prefs)).toBe(false)
  local.mockResolvedValue({ magicLimit: 20, magicRemember: false })
  expect(defaultChecked(route, await readPreferences())).toBe(false)
  expect(eligible(route, await readPreferences())).toBe(true)
  expect((await readPreferences()).remember).toBe(false)
})
it('checks fresh BSC contract price, gas and settings again before signing', async () => {
  const grant = authorize('test', entry.goal, route, prefs)
  const check = fee => checkBudget(grant, entry, route, payload, fee)
  expect(await check(400n)).toBe(true)
  expect(await check(401n)).toBe(false)
  expect(await check(undefined)).toBe(false)
  tokenPrices.mockResolvedValueOnce({ '0xab': 1.01 })
  expect(await check(1n)).toBe(true)
  tokenPrices.mockResolvedValueOnce({})
  expect(await check(1n)).toBe(false)
  local.mockResolvedValueOnce({ magicAuto: false })
  expect(await check(1n)).toBe(false)
  grant.controller.abort()
  expect(await check(1n)).toBe(false)
})
it('requires manual review for an expensive gas leg, including after a price refresh', async () => {
  const gas = { ...step, kind: 'gas', input: 100n, output: 81n }
  const normal = { ...trade, steps: [gas] }
  const high = { ...trade, steps: [{ ...gas, output: 80n }] }
  expect(defaultChecked(normal, prefs)).toBe(true)
  expect(eligible(high, prefs)).toBe(false)
  expect(defaultChecked(high, prefs)).toBe(false)
  const grant = authorize('test', entry.goal, normal, prefs)
  expect(await checkBudget(grant, entry, normal, payload, 5n)).toBe(true)
  tokenPrices.mockResolvedValueOnce({ '0xab': 1.1 })
  expect(await checkBudget(grant, entry, normal, payload, 5n)).toBe(false)
})
it.each([
  [30000n, 20100n], // $0.01 lost on $0.03
  [300000n, 225100n], // exactly 25% lost on $0.30
])(
  'keeps the gas warning inclusive at %s units after USD conversion',
  (input, output) => {
    const from = {
      ...fee,
      chain: 'Solana',
      decimals: 6,
      priceProviderId: 'solana',
    }
    const to = { ...fee, decimals: 6 }
    const gas = {
      ...step,
      kind: 'gas',
      from,
      to,
      input,
      output,
      reserve: 100n,
      networkFee: 100n,
    }
    const plan = { ...route, fee: to, assets: [from, to, token], steps: [gas] }
    expect(eligible(plan, prefs)).toBe(false)
    expect(defaultChecked(plan, prefs)).toBe(false)
    expect(
      eligible({ ...plan, steps: [{ ...gas, output: output + 1n }] }, prefs)
    ).toBe(true)
  }
)
it('binds the selected route and source amounts without counting turnover', async () => {
  const grant = authorize('test', entry.goal, trade, prefs)
  expect(eligible(trade, prefs)).toBe(true)
  expect(matchesRoute(grant, structuredClone(entry), trade)).toBe(false)
  for (const change of [
    { provider: 'other' },
    { input: 10001n },
    { quote: { recipient: 'other' } },
  ])
    expect(
      matchesRoute(grant, entry, { ...trade, steps: [{ ...step, ...change }] })
    ).toBe(false)
  const check = (amount, spender = 'router') =>
    checkBudget(
      grant,
      entry,
      trade,
      { ...payload, erc20ApprovePayload: { spender, amount } },
      5n
    )
  expect(await check('10000')).toBe(true)
  expect(await check('10001')).toBe(false)
  expect(await check('10000', 'other')).toBe(false)
  const send = cost =>
    checkBudget(
      grant,
      { ...entry, history: [{ cost }] },
      { ...trade, steps: [] },
      payload,
      10n
    )
  expect(await send(2)).toBe(true)
  expect(await send(4)).toBe(false)
  expect(await send(null)).toBe(false)
})
function mount(
  auto = true,
  refresh = vi.fn(async () => ({ keysign: { new: true } }))
) {
  const controller = new AbortController()
  const onPrompt = vi.fn()
  const value = auto
    ? {
        signal: controller.signal,
        onPrompt,
        cancel: () => controller.abort(),
        remember: true,
      }
    : undefined
  const client = new QueryClient()
  function view(ready) {
    return (
      <QueryClientProvider client={client}>
        <AutoStart.Provider value={value}>
          <FastVaultStartKeysignPrompt
            keysignPayload={ready ? { keysign: {} } : undefined}
            onBeforeStart={refresh}
          />
        </AutoStart.Provider>
      </QueryClientProvider>
    )
  }
  const { rerender } = render(view(false))
  expect(cache).not.toHaveBeenCalled()
  rerender(view(true))
  return {
    controller,
    onPrompt,
    refresh,
    renderAgain: () => rerender(view(true)),
  }
}
it('does not initiate Fast Sign outside an authorized review', async () => {
  cache.mockResolvedValue('fixture')
  mount(false)
  expect(cache).not.toHaveBeenCalled()
  cache.mockResolvedValue(null)
  fireEvent.click(screen.getByText('fast_sign'))
  expect((await screen.findByRole('checkbox')).checked).toBe(false)
})
it('defaults to remember, cancel disarms the route', async () => {
  const { controller, onPrompt, renderAgain } = mount()
  await waitFor(() => expect(screen.getByRole('checkbox').checked).toBe(true))
  await waitFor(() => expect(onPrompt).toHaveBeenLastCalledWith(true))
  fireEvent.click(screen.getByText('cancel'))
  expect(onPrompt).toHaveBeenLastCalledWith(false)
  renderAgain()
  expect(controller.signal.aborted).toBe(true)
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(navigate).not.toHaveBeenCalled()
})
it('cached credential triggers a single refresh and uses only the rebuilt payload', async () => {
  cache.mockResolvedValue('fixture')
  const { refresh, onPrompt, renderAgain } = mount()
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
  renderAgain()
  expect(onPrompt).not.toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(navigate.mock.calls[0][0].state.keysignPayload.keysign.new).toBe(true)
})
it('revocation during refresh prevents navigation', async () => {
  cache.mockResolvedValue('fixture')
  const { controller } = mount(true, async () => {
    controller.abort()
    return { keysign: {} }
  })
  await waitFor(() => expect(controller.signal.aborted).toBe(true))
  expect(navigate).not.toHaveBeenCalled()
})

vi.mock('@core/ui/chain/providers/WalletCoreProvider', () => ({
  useAssertWalletCore: () => ({}),
}))
vi.mock('@core/ui/storage/blockaid', () => ({
  useIsBlockaidEnabled: () => true,
}))
vi.mock('@vultisig/core-chain/security/blockaid/tx/validation', () => ({
  getTxBlockaidValidation: vi.fn(),
}))
vi.mock('../../../mpc/keysign/review/ReviewSheet', () => ({
  ReviewSheet: ({ footer, children }) => (
    <>
      {children}
      {footer}
    </>
  ),
}))
vi.mock('../../../mpc/keysign/review/ReviewWarningBanner', () => ({
  ReviewWarningBanner: ({ children }) => <p>{children}</p>,
}))
vi.mock('../../../mpc/keysign/review/ReviewTerms', () => ({
  ReviewTerms: () => null,
}))
vi.mock('../../../chain/security/blockaid/tx/BlockaidTxScan', () => ({
  BlockaidTxScan: () => null,
}))
vi.mock('../../../chain/security/blockaid/tx/BlockaidRiskReview', () => ({
  BlockaidRiskReview: () => <div>risk</div>,
  BlockaidRiskReviewActions: () => null,
}))
vi.mock('../../../mpc/keysign/prompt/StartKeysignPrompt', () => ({
  StartKeysignPrompt: props => <FastVaultStartKeysignPrompt {...props} />,
}))

it('recovers from two BSC scan errors on the final USDT leg before reading the cache', async () => {
  const goal = {
    pay: true,
    value: '3',
    address: '0x0000000000000000000000000000000000000002',
  }
  const dest = {
    chain: 'BSC',
    ticker: 'USDT',
    decimals: 18,
    id: '0x55d398326f99059ff775485246999027b3197955',
    address: '0x0000000000000000000000000000000000000001',
  }
  const amount = 3n * 10n ** 18n
  const swap = {
    ...step,
    provider: 'SwapKit',
    from: { chain: 'Solana', ticker: 'USDC' },
    to: dest,
  }
  const send = { ...route, amount, dest }
  const grant = authorize('fixture', goal, { ...send, steps: [swap] }, prefs)
  const afterSwap = { goal, history: [{ cost: 0.0107 }], baseUsd: 3 }
  expect(matchesRoute(grant, afterSwap, send)).toBe(true)
  const data = {
    coin: dest,
    toAmount: String(amount),
    toAddress: goal.address,
    memo: '',
  }
  const refetch = vi.fn(async () => ({ data }))
  const validate = vi.mocked(getTxBlockaidValidation)
  validate
    .mockResolvedValueOnce({ result_type: 'Error' })
    .mockRejectedValueOnce(new Error('temporary'))
    .mockResolvedValueOnce({ result_type: 'Benign' })
  cache.mockResolvedValue('fixture')
  const cancel = vi.fn(() => grant.controller.abort())
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AutoStart.Provider
        value={{
          remember: true,
          signal: grant.controller.signal,
          cancel,
          scanFailed: 'failed',
        }}
      >
        <KeysignReviewSheet
          title="USDT"
          onClose={cancel}
          keysignPayloadQuery={{ data, refetch, error: null, isPending: false }}
        >
          USDT
        </KeysignReviewSheet>
      </AutoStart.Provider>
    </QueryClientProvider>
  )
  await waitFor(() => expect(validate).toHaveBeenCalledTimes(2), {
    timeout: 2500,
  })
  expect(cache).not.toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1), {
    timeout: 4000,
  })
  expect(validate).toHaveBeenCalledTimes(3)
  expect(validate.mock.calls[0][0].chain).toBe('BSC')
  expect(cache).toHaveBeenCalledTimes(1)
  expect(refetch).toHaveBeenCalledTimes(1)
  expect(cancel).not.toHaveBeenCalled()
}, 9000)

it('uses the displayed reserve as the automatic ceiling, including approval resets', async () => {
  const selected = { ...trade, steps: [{ ...step, reserve: 15n }] }
  const grant = authorize('test', entry.goal, selected, prefs)
  const approve = {
    spender: 'router',
    amount: String(step.input),
    resetAllowanceFirst: true,
  }
  const check = fee =>
    checkBudget(
      grant,
      entry,
      selected,
      { ...payload, erc20ApprovePayload: approve },
      fee
    )
  expect(await check(5n)).toBe(true)
  expect(await check(6n)).toBe(false)
  const changed = changes => ({
    ...selected,
    steps: [{ ...selected.steps[0], ...changes }],
  })
  expect(matchesRoute(grant, entry, changed({ reserve: 16n }))).toBe(false)
  expect(eligible(changed({ nativeExtra: 10n }), prefs)).toBe(false)
  expect(eligible(changed({ reserve: 391n }), prefs)).toBe(false)
})

it('rechecks the fee of a gas purchase even when the new fee fits the reserve', async () => {
  // The refreshed payload may include account rent missing from a SOL quote.
  const sol = { ...fee, chain: 'Solana', priceProviderId: 'solana' }
  const spl = { ...sol, id: 'test-spl', priceProviderId: 'usd-coin' }
  prices.mockResolvedValue({ bnb: 1, solana: 1, 'usd-coin': 1 })
  const gas = {
    ...step,
    from: spl,
    kind: 'gas',
    input: 100n,
    output: 81n,
    networkFee: 5n,
    reserve: 12n,
  }
  const selected = { ...route, assets: [fee, token, sol, spl], steps: [gas] }
  const grant = authorize('test', entry.goal, selected, prefs)
  const check = n => checkBudget(grant, entry, selected, payload, n)
  expect(eligible(selected, prefs)).toBe(true)
  expect(await check(5n)).toBe(true)
  expect(await check(6n)).toBe(false)
  expect(gas.networkFee).toBe(5n)
})
it('counts approval and reset costs in the refreshed gas warning', async () => {
  const eth = { ...fee, chain: 'Base', priceProviderId: 'ethereum' }
  const dest = { ...token, chain: 'Base' }
  prices.mockResolvedValue({ bnb: 1, ethereum: 1 })
  const gas = { ...step, to: eth, kind: 'gas', input: 100n, output: 81n }
  const plan = {
    ...route,
    assets: [fee, token, eth, dest],
    dest,
    fee: eth,
    steps: [gas],
  }
  const grant = authorize('test', entry.goal, plan, prefs)
  const check = resetAllowanceFirst =>
    checkBudget(
      grant,
      entry,
      plan,
      {
        ...payload,
        erc20ApprovePayload: {
          spender: 'router',
          amount: '100',
          resetAllowanceFirst,
        },
      },
      2n
    )
  expect(eligible(plan, prefs)).toBe(true)
  expect(await check(false)).toBe(true)
  expect(await check(true)).toBe(false)
})

const sol = {
  ...fee,
  chain: 'Solana',
  decimals: 9,
  priceProviderId: 'solana',
  price: 100,
  keep: 890880n,
  balance: 100000000n,
}
it('excludes the retained SOL minimum from the automatic fee cap exactly once', async () => {
  prices.mockResolvedValue({ solana: 100 })
  // A $7 payment has a $1.21 cap. The wallet minimum is still on hand.
  const amount = 70000000n
  const cap = 12100000n
  const plan = {
    ...route,
    amount,
    dest: sol,
    fee: sol,
    assets: [sol],
    sendGas: sol.keep + cap,
  }
  expect(eligible(plan, prefs)).toBe(true)
  expect(eligible({ ...plan, sendGas: plan.sendGas + 1n }, prefs)).toBe(false)
  expect(eligible({ ...plan, sendGas: sol.keep - 1n }, prefs)).toBe(false)
  const grant = authorize('test', entry.goal, plan, prefs)
  const check = fee =>
    checkBudget(grant, { ...entry, baseUsd: 7 }, plan, payload, fee)
  expect(await check(cap)).toBe(true)
  expect(await check(cap + 1n)).toBe(false)
})

it('retains the SOL minimum after a refreshed native or SPL send fee', async () => {
  prices.mockResolvedValue({ solana: 100, 'usd-coin': 1 })
  for (const native of [true, false]) {
    const amount = native ? 70000000n : 7000000n
    const sendGas = sol.keep + 6000n
    const gas = { ...sol, balance: sendGas + (native ? amount : 0n) }
    const dest = native
      ? gas
      : {
          ...gas,
          id: 'test-spl',
          priceProviderId: 'usd-coin',
          decimals: 6,
          price: 1,
          balance: amount,
        }
    const plan = {
      ...route,
      amount,
      dest,
      fee: gas,
      assets: native ? [gas] : [gas, dest],
      sendGas,
    }
    const grant = authorize('test', entry.goal, plan, prefs)
    const check = fee =>
      checkBudget(grant, { ...entry, baseUsd: 7 }, plan, payload, fee)
    expect(await check(6000n)).toBe(true)
    expect(await check(6001n)).toBe(false)
  }
})

it.each([
  [0, 0],
  [1, 1],
  [2, 2],
  [3, 0],
  [-1, 0],
  [0.5, 0],
  ['2', 0],
  [null, 0],
])(
  'reads the per-payment top-up count %j and fails closed',
  async (input, expected) => {
    local.mockResolvedValue({ magicCorrections: input })
    expect((await readPreferences()).corrections).toBe(expected)
  }
)

const recovery = () => {
  const goal = { ...entry.goal, excluded: [], bps: 50 }
  const dest = { ...token, decimals: 4, balance: 9600n }
  const source = { ...fee, decimals: 4, gas: 10n }
  const swap = {
    ...step,
    from: source,
    to: dest,
    input: 10100n,
    output: 10000n,
  }
  const original = {
    ...route,
    fee: source,
    assets: [source, dest],
    dest,
    steps: [swap],
  }
  const grant = authorize('fixture', goal, original, prefs)
  const previous = {
    kind: 'swap',
    provider: swap.provider,
    from: { asset: key(source) },
    credit: { asset: key(dest), expected: '10000' },
    received: '9600',
    balanceAfter: '9600',
    fee: '10',
    gas: source,
    cost: 0.051,
    estimatedFee: false,
    payoutConfirmed: true,
    shortfallUsd: 0.04,
  }
  const pending = { ...entry, baseUsd: 1, goal, history: [previous] }
  const first = { ...swap, input: 430n, output: 420n }
  const plan = { ...original, steps: [first] }
  const correction = correctionFor(grant, pending, plan)
  const queued = { ...pending, leg: { correction } }
  return { grant, previous, pending, plan, first, queued, correction }
}
it('retains invoice and original budget through a verified token shortfall', async () => {
  const { grant, pending, plan, queued, correction } = recovery()
  expect(correction.need).toBe('400')
  expect(matchesRoute(grant, pending, plan)).toBe(true)
  const capture = vi.fn()
  expect(await checkBudget(grant, queued, plan, payload, 10n, capture)).toBe(
    true
  )
  expect(capture).toHaveBeenCalledWith(correction)
  expect(matchesRoute(grant, pending, { ...plan, amount: 9999n })).toBe(false)
  expect(
    await checkBudget(
      grant,
      { ...queued, history: [{ ...pending.history[0], cost: 1.03 }] },
      plan,
      payload,
      10n
    )
  ).toBe(false)
  expect(await checkBudget(grant, queued, plan, payload, 11n)).toBe(false)
  prices.mockResolvedValueOnce({ bnb: 2 })
  expect(await checkBudget(grant, queued, plan, payload, 10n)).toBe(false)
  local.mockResolvedValueOnce({ magicCorrections: 0 })
  expect(await checkBudget(grant, queued, plan, payload, 10n)).toBe(false)
  grant.prefs = { ...prefs, corrections: 0 }
  expect(matchesRoute(grant, pending, plan)).toBe(false)
  expect(await checkBudget(grant, queued, plan, payload, 10n)).toBe(false)
  expect(matchesRoute(grant, pending, { ...plan, steps: [] })).toBe(true)
})
it('limits all corrections together, counts them after JSON restore and requires a shrinking deficit', async () => {
  const { grant, previous, pending, plan, first, correction } = recovery()
  const second = {
    ...first,
    to: { ...first.to, balance: 9990n },
    input: 14n,
    output: 12n,
  }
  const route = { ...plan, dest: second.to, steps: [second] }
  const settled = {
    ...previous,
    credit: { ...previous.credit, expected: '420' },
    balanceAfter: '9990',
    received: '390',
    cost: 0.005,
    correction,
  }
  const restore = JSON.parse(
    JSON.stringify({ ...settled, gas: { price: 1, decimals: 4 } })
  )
  const after = { ...pending, history: [previous, restore] }
  expect(matchesRoute(grant, after, route)).toBe(true)
  const allowed = correctionFor(grant, after, route)
  expect(
    await checkBudget(
      grant,
      { ...after, leg: { correction: allowed } },
      route,
      payload,
      10n
    )
  ).toBe(true)
  for (const change of [
    { cost: 0.02 },
    { estimatedFee: true },
    { correction: { ...correction, need: '10' } },
    { correction: { ...correction, inputUsd: 0.499 } },
  ])
    expect(
      matchesRoute(
        grant,
        { ...after, history: [previous, { ...restore, ...change }] },
        route
      )
    ).toBe(false)
  const third = { ...after, history: [previous, restore, restore] }
  expect(matchesRoute(grant, third, route)).toBe(false)
  expect(matchesRoute(grant, third, { ...route, steps: [] })).toBe(true)
  grant.prefs = { ...prefs, corrections: 1 }
  expect(matchesRoute(grant, after, route)).toBe(false)
})
it('rejects unconfirmed, unnecessary, underfunded and unrelated extra swaps', () => {
  const { grant, pending, plan, first, previous } = recovery()
  for (const change of [
    { payoutConfirmed: false },
    { received: '10000' },
    { balanceAfter: '9700' },
    { shortfallUsd: 0.06 },
  ])
    expect(
      matchesRoute(
        grant,
        { ...pending, history: [{ ...previous, ...change }] },
        plan
      )
    ).toBe(false)
  for (const change of [
    { output: 401n },
    { input: 5001n, output: 5000n },
    { input: 600n },
    { provider: 'different' },
    { from: { ...first.from, excluded: true } },
    { from: { ...first.from, balance: 0n } },
    { to: { ...first.to, balance: 10000n } },
    { quote: { recipient: 'other' } },
    { kind: 'via' },
    { nativeExtra: 1n },
  ])
    expect(
      matchesRoute(grant, pending, {
        ...plan,
        steps: [{ ...first, ...change }],
      })
    ).toBe(false)
  expect(matchesRoute(grant, pending, { ...plan, steps: [first, first] })).toBe(
    false
  )
  grant.goal.excluded.push(previous.from.asset)
  expect(matchesRoute(grant, pending, plan)).toBe(false)
})
it('funds gas before the unchanged swap and never treats a correction as that swap', () => {
  const { grant, pending, plan, first, previous } = recovery()
  const gas = {
    ...first.to,
    id: undefined,
    chain: 'Ethereum',
    priceProviderId: 'ethereum',
    gas: 10n,
  }
  const top = { ...first, kind: 'gas', to: gas }
  const dest = { ...first.to, chain: gas.chain }
  const next = { ...first, to: dest }
  const current = {
    ...plan,
    dest,
    fee: gas,
    assets: [gas, first.from, dest],
    sendGas: 10000n,
    steps: [top, next],
  }
  grant.route = { ...current, steps: [{ ...top, input: 10000n }, next] }
  const last = {
    ...previous,
    kind: 'gas',
    credit: {
      ...previous.credit,
      asset: JSON.stringify(['Ethereum', '', 'own']),
    },
  }
  const before = { ...pending, history: [last] }
  expect(matchesRoute(grant, before, current)).toBe(true)
  expect(
    matchesRoute(grant, before, {
      ...current,
      steps: [top, { ...next, input: next.input + 1n }],
    })
  ).toBe(false)
  const correction = correctionFor(grant, before, current)
  const after = {
    ...pending,
    history: [last, { ...last, correction, cost: 0.002 }],
  }
  expect(matchesRoute(grant, after, { ...current, steps: [next] })).toBe(true)
  expect(matchesRoute(grant, after, { ...current, steps: [] })).toBe(false)
})

it('replans the BNB incident with the real planner, keeping the original invoice for either gas balance', async () => {
  const gas = {
    ...fee,
    decimals: 18,
    ticker: 'BNB',
    balance: 99837764037644n,
    price: 600,
  }
  const source = {
    ...gas,
    chain: 'Ethereum',
    ticker: 'ETH',
    balance: 10n ** 18n,
    gas: 1000000000000n,
    price: 1000,
    priceProviderId: 'ethereum',
  }
  const dest = { ...token, ticker: 'USDT', balance: 10000n }
  const goal = {
    ...entry.goal,
    bps: 50,
    excluded: [],
    asset: key(dest),
    value: '100',
  }
  const step = {
    kind: 'gas',
    from: source,
    to: gas,
    provider: 'LiFi',
    input: 63000000000000n,
    output: 103618336222949n,
    quote: { recipient: 'own' },
  }
  const original = {
    ...route,
    fee: gas,
    dest,
    assets: [gas, dest, source],
    sendGas: 100000000000000n,
    steps: [step],
  }
  const grant = authorize('fixture', goal, original, prefs)
  const unit = a => ({ ...a, asset: key(a) })
  const settled = settle(
    {
      kind: 'gas',
      provider: 'LiFi',
      from: unit(source),
      gas: unit(source),
      input: String(step.input),
      credit: { ...unit(gas), before: '0', expected: String(step.output) },
      hashes: ['source'],
    },
    [
      {
        status: 'success',
        receipt: { feeTicker: 'ETH', feeDecimals: 18, feeAmount: source.gas },
      },
    ],
    gas.balance,
    true
  )
  const pending = { ...entry, goal, history: [settled] }
  prices.mockResolvedValue({ ethereum: 1000, bnb: 600 })
  for (const sendGas of [95000000000000n, original.sendGas]) {
    const [next] = await planPayment({
      ...original,
      target: dest,
      sendGas,
      bps: 50,
      signal: new AbortController().signal,
      quote: async (from, to, input) => ({
        output: (input * 165n) / 100n,
        provider: 'LiFi',
        quote: {
          recipient: to.address,
          requestedAmount: input,
          expiresAt: Date.now() + 30000,
        },
      }),
    })
    const plan = { ...original, sendGas, steps: next.steps }
    expect(plan.steps.length).toBe(sendGas > gas.balance ? 1 : 0)
    const correction = correctionFor(grant, pending, plan)
    expect(!!correction).toBe(sendGas > gas.balance)
    if (correction) expect(correction.inputUsd).toBeCloseTo(0.05)
    expect(
      await checkBudget(
        grant,
        { ...pending, leg: { correction } },
        plan,
        payload,
        correction ? source.gas : sendGas
      )
    ).toBe(true)
  }
})
