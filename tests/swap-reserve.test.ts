// Mock account reads, not SDK payload fees. No live endpoints or signing.
import { ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { Chain } from '@vultisig/core-chain/Chain'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { chainSpecificRecord } from '@vultisig/core-mpc/keysign/chainSpecific/KeysignChainSpecific'
import { toCommCoin } from '@vultisig/core-mpc/types/utils/commCoin'
import { afterEach, expect, it, vi } from 'vitest'

import { buildSwapQuoteInput } from './queries/buildSwapQuoteInput'
import { checkSwapFunding } from './swapFunding'
import { getSwapMaxAmount } from './swapMax'
import { getSolanaSwapReserve } from './swapResources'

const { read, priority, ledger } = vi.hoisted(() => ({
  read: vi.fn(),
  priority: vi.fn(),
  ledger: vi.fn(),
}))
vi.mock('@vultisig/core-chain/coin/balance', () => ({ getCoinBalance: read }))
vi.mock(
  '@vultisig/core-chain/chains/solana/getDynamicPriorityFeePrice',
  () => ({ getDynamicPriorityFeePrice: priority })
)
vi.mock('@vultisig/core-chain/chains/ripple/network/info', () => ({
  getRippleNetworkInfo: ledger,
}))
vi.mock('i18next', () => ({ t: (key: string) => key }))
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

const address = 'test'
const amount = 10000000000n
const coinFor = (chain: Chain) => ({ ...chainFeeCoin[chain], address })
function deposit(chain: Chain, value: object, token = false) {
  const fromCoin = token
    ? { ...coinFor(chain), id: 'test-token', ticker: 'TEST' }
    : coinFor(chain)
  const keysignPayload = {
    coin: toCommCoin({ ...fromCoin, hexPublicKey: '11'.repeat(32) }),
    toAmount: String(amount),
    blockchainSpecific: { case: chainSpecificRecord[chain], value },
  }
  return { fromCoin, amount, keysignPayload } as Parameters<
    typeof checkSwapFunding
  >[0]
}

it.each([
  [Chain.Ripple, { gas: 29n }, 29n],
  [Chain.THORChain, { fee: 2560000n }, 2560000n],
  [Chain.Noble, { gas: 37123n }, 37123n],
  [Chain.Cosmos, { gas: 8134n }, 8134n],
  [Chain.Sui, { gasBudget: '7531457' }, 7531457n],
  [Chain.Ton, {}, 10000000n],
  [Chain.Solana, { priorityFee: '1000001', computeLimit: 100000 }, 995881n],
] as const)(
  '%s uses the prepared fee and rejects a one-unit shortfall on rebuild',
  async (chain, value, fee) => {
    const input = deposit(chain, value)
    read
      .mockResolvedValueOnce(amount + fee)
      .mockResolvedValueOnce(amount + fee - 1n)
    await expect(checkSwapFunding(input)).resolves.toBe(input.keysignPayload)
    await expect(checkSwapFunding(input)).rejects.toMatchObject({
      maximum: amount - 1n,
    })
    expect(read).toHaveBeenCalledTimes(2)
  }
)
it.each([
  [Chain.Ton, {}, 90000000n],
  [Chain.Sui, { gasBudget: '12457' }, 12457n],
  [Chain.THORChain, { fee: 50000n }, 50000n],
  [Chain.Solana, { priorityFee: '0', computeLimit: 0 }, 2935160n],
] as const)(
  '%s accepts all tokens only if a separate native balance covers the route',
  async (chain, value, fee) => {
    const input = deposit(chain, value, true)
    let gas = fee
    read.mockImplementation(async coin => (coin.id ? amount : gas))
    await expect(checkSwapFunding(input)).resolves.toBe(input.keysignPayload)
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        chain,
        address,
        ticker: chainFeeCoin[chain].ticker,
      })
    )
    gas--
    await expect(checkSwapFunding(input)).rejects.toThrow(
      chainFeeCoin[chain].ticker
    )
  }
)
it('XRP deducts load-adjusted fees from already spendable drops without another account reserve', async () => {
  ledger.mockResolvedValue({
    validated_ledger: { base_fee: 10, reserve_base: 1000000 },
    load_factor: 512,
    load_base: 256,
  })
  await expect(
    getSwapMaxAmount({ coin: coinFor(Chain.Ripple), balance: 1000000n })
  ).resolves.toBe(999960n)
})
it('Solana MAX keeps the wallet rent and rounds the priority charge up', async () => {
  priority.mockResolvedValueOnce(1000001)
  await expect(
    getSwapMaxAmount({ coin: coinFor(Chain.Solana), balance: 2000000n })
  ).resolves.toBe(1004119n)
  priority.mockRejectedValueOnce(new Error('offline'))
  await expect(
    getSwapMaxAmount({ coin: coinFor(Chain.Solana), balance: amount })
  ).rejects.toThrow('offline')
})
it('a missing or zero fee and an unreadable native balance do not allow a swap', async () => {
  read.mockResolvedValue(amount)
  await expect(
    checkSwapFunding(deposit(Chain.Sui, { gasBudget: '0' }))
  ).rejects.toThrow()
  await expect(checkSwapFunding(deposit(Chain.Sui, {}))).rejects.toThrow()
  read.mockResolvedValueOnce(amount).mockResolvedValueOnce(undefined)
  await expect(checkSwapFunding(deposit(Chain.Ton, {}, true))).rejects.toThrow(
    'failed_to_load'
  )
  read.mockRejectedValue(new Error('unreachable'))
  await expect(checkSwapFunding(deposit(Chain.Ton, {}))).rejects.toThrow(
    'unreachable'
  )
})
it('uses the live Maya fee when it differs from the planning floor', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ NATIVETRANSACTIONFEE: '3000000000' }))
  )
  read.mockResolvedValue(amount + 2000000000n)
  await expect(
    checkSwapFunding(deposit(Chain.MayaChain, {}))
  ).rejects.toMatchObject({ maximum: amount - 1000000000n })
})
it('prices multiple payer-funded token accounts, prioritization and extra SOL exactly once', () => {
  const key = (i: number) => new PublicKey(Buffer.alloc(32, i))
  const payerKey = key(1)
  const create = (i: number) =>
    new TransactionInstruction({
      programId: ASSOCIATED_TOKEN_PROGRAM_ID,
      keys: [
        { pubkey: payerKey, isSigner: true, isWritable: true },
        { pubkey: key(i), isSigner: false, isWritable: true },
      ],
      data: Buffer.from([1]),
    })
  const message = new TransactionMessage({
    payerKey,
    recentBlockhash: key(2).toBase58(),
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 200000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50n }),
      SystemProgram.transfer({
        fromPubkey: payerKey,
        toPubkey: key(3),
        lamports: amount + 3000n,
      }),
      create(4),
      create(5),
      create(5), // An idempotent instruction for the same account costs rent once.
    ],
  }).compileToV0Message()
  const data = Buffer.from(
    new VersionedTransaction(message).serialize()
  ).toString('base64')
  const input = {
    data,
    networkFee: 5010n,
    fee: 5010n + 2039280n,
    address: payerKey.toBase58(),
    nativeAmount: amount,
  }
  expect(getSolanaSwapReserve(input)).toBe(5010n + 2039280n * 2n + 3000n)
  expect(getSolanaSwapReserve({ ...input, networkFee: 5000000n })).toBe(
    5003000n
  )
  expect(() => getSolanaSwapReserve({ ...input, data: 'invalid' })).toThrow()
})

it('filters the unsigned TRON SwapKit path only when TRON is the source', () => {
  const trx = coinFor(Chain.Tron)
  const dest = coinFor(Chain.Solana)
  for (const from of [trx, { ...trx, id: 'token', ticker: 'USDT' }]) {
    const swap = { from, to: dest, amount, productBrand: 'vultisig' as const }
    expect(buildSwapQuoteInput(swap).excludeProviders).toEqual([
      'CowSwap',
      'SwapKit',
    ])
    expect(
      buildSwapQuoteInput({ ...swap, from: dest, to: from }).excludeProviders
    ).toEqual(['CowSwap'])
  }
})
