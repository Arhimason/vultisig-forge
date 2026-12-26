import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { track } from './track'

const { readBalance, tx, arrival } = vi.hoisted(() => ({
  readBalance: vi.fn(),
  tx: vi.fn(),
  arrival: vi.fn(),
}))
vi.mock('./portfolio', () => ({ readBalance, deadline: p => p }))
vi.mock('@vultisig/core-chain/tx/status', () => ({ getTxStatus: tx }))
vi.mock('@vultisig/core-chain/swap/utils/getSwapArrivalStatus', () => ({
  getSwapArrivalStatus: arrival,
}))
const eth = {
  chain: 'Ethereum',
  price: 1000,
  decimals: 18,
  ticker: 'ETH',
  asset: 'eth',
}
const bnb = {
  chain: 'BSC',
  price: 600,
  decimals: 18,
  ticker: 'BNB',
  asset: 'bnb',
  address: 'own',
}
const leg = {
  kind: 'gas',
  from: eth,
  gas: eth,
  sender: 'own',
  hashes: ['approval', 'swap'],
  provider: 'LiFi',
  input: '63000000000000',
  credit: { ...bnb, before: '0', expected: '103618336222949' },
}
const mined = {
  status: 'success',
  receipt: { feeTicker: 'ETH', feeDecimals: 18, feeAmount: 100000000000n },
}
const received = 99837764037644n
const follow = (step = leg, signal = new AbortController().signal) =>
  track(step, bnb, signal)
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  readBalance.mockResolvedValue(received)
  tx.mockResolvedValue(mined)
  arrival.mockResolvedValue({ status: 'success', destinationTxHash: 'payout' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it.each(['LiFi', 'MayaChain', 'THORChain'])(
  'accepts 96.35 percent only after both receipts with %s',
  async provider => {
    const result = await follow({ ...leg, provider })
    expect(result).toMatchObject({
      received: String(received),
      fee: '200000000000',
      payoutConfirmed: true,
    })
    expect(result.shortfallUsd).toBeCloseTo(0.00226834, 7)
    expect(arrival).toHaveBeenCalledWith(
      expect.objectContaining({ txHash: 'swap' })
    )
    expect(tx).toHaveBeenLastCalledWith({ chain: 'BSC', hash: 'payout' })
  }
)
it.each([
  'pending',
  'not_found',
  'noHash',
  'unknown',
  'destination',
  'noCredit',
  'noSource',
  'rpc',
])(
  'pauses on %s and rechecks the original transaction without another debit',
  async reason => {
    if (reason === 'noSource') tx.mockResolvedValue({ status: 'pending' })
    if (reason === 'destination')
      tx.mockImplementation(async ({ chain }) =>
        chain === 'BSC' ? { status: 'pending' } : mined
      )
    if (reason === 'noCredit') readBalance.mockResolvedValue(0n)
    if (reason === 'noHash') arrival.mockResolvedValue({ status: 'success' })
    if (reason === 'rpc') arrival.mockRejectedValue(Error('offline'))
    if (['pending', 'not_found'].includes(reason))
      arrival.mockResolvedValue({ status: reason })
    const promise = follow(
      reason === 'unknown' ? { ...leg, provider: 'unknown' } : leg
    )
    await vi.advanceTimersByTimeAsync(310000)
    expect(await promise).toBe(
      reason === 'noSource'
        ? 'sourceWait'
        : reason === 'noCredit'
          ? 'bridgeWait'
          : 'shortWait'
    )
    if (reason === 'noSource') expect(arrival).not.toHaveBeenCalled()
    tx.mockResolvedValue(mined)
    readBalance.mockResolvedValue(received)
    arrival.mockResolvedValue({
      status: 'success',
      destinationTxHash: 'payout',
    })
    expect(await follow()).toHaveProperty('received', String(received))
  }
)
it.each(['partial', 'error', 'refunded'])(
  'does not replan after %s',
  async status => {
    arrival.mockResolvedValue({ status, destinationTxHash: 'payout' })
    expect(await follow()).toBe('failed')
  }
)
it('allows a confirmed atomic swap, preserves the ordinary threshold and respects cancellation', async () => {
  expect(
    await follow({
      ...leg,
      provider: '1inch',
      credit: { ...leg.credit, chain: 'Ethereum' },
    })
  ).toHaveProperty('payoutConfirmed', true)
  readBalance.mockResolvedValue(103618336222949n)
  expect(await follow()).toHaveProperty('received', '103618336222949')
  expect(arrival).not.toHaveBeenCalled()
  readBalance.mockResolvedValue(received)
  const controller = new AbortController()
  arrival.mockImplementation(async () => {
    controller.abort()
    return { status: 'success', destinationTxHash: 'destination' }
  })
  await expect(follow(leg, controller.signal)).rejects.toThrow()
})
it('checks SwapKit source, receiving address, final network and payout receipt', async () => {
  const data = {
    hash: 'swap',
    chainId: '1',
    status: 'completed',
    trackingStatus: 'completed',
    toAsset: 'BSC.BNB',
    toAddress: 'own',
    legs: [
      {
        chainId: '56',
        toAsset: 'BSC.BNB',
        toAddress: 'own',
        hash: 'out',
        status: 'completed',
      },
    ],
  }
  const post = vi.fn(async () => ({ status: 200, json: async () => data }))
  vi.stubGlobal('fetch', post)
  const step = { ...leg, provider: 'SwapKit' }
  expect(await follow(step)).toHaveProperty('payoutConfirmed', true)
  expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
    chainId: '1',
    hash: 'swap',
  })
  expect(tx).toHaveBeenLastCalledWith({ chain: 'BSC', hash: 'out' })
  for (const mismatch of [
    { hash: 'different' },
    { toAddress: 'foreign' },
    { toAsset: 'BSC.USDT' },
    { trackingStatus: 'pending' },
    { legs: [{ ...data.legs[0], chainId: '137' }] },
  ]) {
    post.mockResolvedValue({
      status: 200,
      json: async () => ({ ...data, ...mismatch }),
    })
    const promise = follow(step)
    await vi.advanceTimersByTimeAsync(310000)
    expect(await promise).toBe('shortWait')
  }
})
it('never resubmits a delayed merchant payment', async () => {
  tx.mockResolvedValue({ status: 'pending' })
  const promise = track(
    { ...leg, kind: 'send', credit: undefined, hashes: ['merchant'] },
    undefined,
    new AbortController().signal
  )
  await vi.advanceTimersByTimeAsync(310000)
  expect(await promise).toBe('sourceWait')
  expect(tx.mock.calls.every(([request]) => request.hash === 'merchant')).toBe(
    true
  )
  expect(arrival).not.toHaveBeenCalled()
})
it('reads the balance again after confirmation and keeps a pending bridge locked even above 99%', async () => {
  readBalance.mockResolvedValueOnce(103000000000000n)
  arrival.mockResolvedValueOnce({ status: 'pending' })
  const checking = follow()
  await vi.advanceTimersByTimeAsync(9000)
  expect(arrival).toHaveBeenCalledTimes(1)
  readBalance
    .mockResolvedValueOnce(received)
    .mockResolvedValue(103618336222949n)
  await vi.advanceTimersByTimeAsync(2000)
  expect(await checking).toMatchObject({
    payoutConfirmed: true,
    received: '103618336222949',
  })
})
it('stops on a refund even when the output asset never arrived', async () => {
  readBalance.mockResolvedValue(0n)
  arrival.mockResolvedValue({ status: 'refunded' })
  const checking = follow()
  await vi.advanceTimersByTimeAsync(12000)
  expect(await checking).toBe('failed')
})
