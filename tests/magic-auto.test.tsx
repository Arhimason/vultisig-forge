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
  eligible,
  defaultChecked,
  matchesRoute,
  readPreferences,
} from './autoSign'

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
const prefs = { enabled: true, remember: true, limit: 100 }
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
  const value = auto
    ? {
        signal: controller.signal,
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
  return { controller, refresh, renderAgain: () => rerender(view(true)) }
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
  const { controller, renderAgain } = mount()
  await waitFor(() => expect(screen.getByRole('checkbox').checked).toBe(true))
  fireEvent.click(screen.getByText('cancel'))
  renderAgain()
  expect(controller.signal.aborted).toBe(true)
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(navigate).not.toHaveBeenCalled()
})
it('cached credential triggers a single refresh and uses only the rebuilt payload', async () => {
  cache.mockResolvedValue('fixture')
  const { refresh, renderAgain } = mount()
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
  renderAgain()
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
