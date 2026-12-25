// Quotes and read-only RPC fixtures. The serialized transactions are unsigned.
import { ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token'
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { beforeEach, expect, it, vi } from 'vitest'
import { recentGas, swapBudget } from './reserve'

const { estimate, approve, priority } = vi.hoisted(() => ({
  estimate: vi.fn(),
  priority: vi.fn(),
  approve: vi.fn(),
}))
vi.mock(
  '@vultisig/core-chain/chains/solana/getDynamicPriorityFeePrice',
  () => ({
    getDynamicPriorityFeePrice: priority,
  })
)
vi.mock('@vultisig/core-chain/chains/evm/client', () => ({
  getEvmClient: () => ({ estimateGas: estimate }),
}))
vi.mock('@vultisig/core-mpc/keysign/erc20/getErc20ApprovePayload', () => ({
  getErc20ApprovePayload: approve,
}))
beforeEach(() => {
  vi.resetAllMocks()
  estimate.mockRejectedValue(Error('unfunded'))
  approve.mockResolvedValue(undefined)
})
const fromPubkey = new PublicKey(new Uint8Array(32).fill(1))
const toPubkey = new PublicKey(new Uint8Array(32).fill(2))
const sol = { chain: 'Solana', address: fromPubkey.toBase58() }
const transfer = (lamports: bigint) =>
  SystemProgram.transfer({ fromPubkey, toPubkey, lamports })
const create = new TransactionInstruction({
  programId: ASSOCIATED_TOKEN_PROGRAM_ID,
  keys: [],
  data: Buffer.from([1]),
})
const deadline = async p => p
const general = tx => ({ quote: { general: { tx } } })
const budget = (instructions, from = sol, networkFee = 0n, legacy = false) => {
  const builder = new TransactionMessage({
    payerKey: fromPubkey,
    recentBlockhash: toPubkey.toBase58(),
    instructions,
  })
  const tx = new VersionedTransaction(
    legacy ? builder.compileToLegacyMessage() : builder.compileToV0Message()
  )
  const data = Buffer.from(tx.serialize()).toString('base64')
  return swapBudget(
    from,
    10000000n,
    general({ solana: { data, networkFee } }),
    deadline
  )
}
it('uses the actual SOL message fee including priority and multiple transfers', async () => {
  const instructions = [
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 101n }),
    ComputeBudgetProgram.setComputeUnitLimit({ units: 100000 }),
    transfer(9000000n),
    transfer(1000000n),
  ]
  for (const legacy of [true, false]) {
    expect(await budget(instructions, sol, 0n, legacy)).toMatchObject({
      reserve: 5011n,
      networkFee: 5011n,
    })
  }
  expect(await budget(instructions, sol, 8000n)).toMatchObject({
    reserve: 8000n,
    networkFee: 5011n,
  })
})
it('keeps account headroom for complex, token and ambiguous Solana instructions', async () => {
  const plain = [transfer(10000000n)]
  expect(await budget(plain, { ...sol, id: 'token' })).toMatchObject({
    reserve: 13039280n,
    nativeExtra: 10000000n,
  })
  expect(await budget([transfer(10000007n)])).toMatchObject({
    reserve: 3039287n,
    nativeExtra: 7n,
  })
  for (const [instructions, from] of [
    [[transfer(9999999n)], sol],

    [plain, { ...sol, address: toPubkey.toBase58() }],
    [[...plain, create], sol],
    [
      [...plain, new TransactionInstruction({ programId: toPubkey, keys: [] })],
      sol,
    ],
  ]) {
    expect((await budget(instructions, from)).reserve).toBe(3039280n)
  }
  expect((await budget([...plain, create, create])).reserve).toBe(5078560n)
  await expect(
    swapBudget(
      sol,
      1n,
      general({ solana: { data: '???', networkFee: 0n } }),
      deadline
    )
  ).rejects.toThrow()
})
const bnb = { chain: 'BSC', address: '0x' + '1'.repeat(40), gasPrice: 50n }
const token = { ...bnb, id: '0x' + '2'.repeat(40) }
const tx = {
  to: '0x' + '3'.repeat(40),
  gasLimit: 150000n,
  value: '1000',
  data: '0x01',
}
const evm = (from = bnb, overrides = {}) =>
  swapBudget(from, 1000n, general({ evm: { ...tx, ...overrides } }), deadline)
it('prices a BNB swap from live gas, the signed limit and a bounded simulation', async () => {
  expect((await evm()).reserve).toBe(225000n * 55n)
  expect((await evm(bnb, { gasLimit: 0n })).reserve).toBe(900000n * 55n)
  expect((await evm(bnb, { gasLimit: 1n })).reserve).toBe(34500n * 55n)
  estimate.mockResolvedValueOnce(200000n).mockResolvedValueOnce(40000n)
  expect((await evm()).reserve).toBe(300000n * 55n)
  expect((await evm()).reserve).toBe(150000n * 55n)
  expect(
    (await swapBudget(bnb, 1n, { quote: { native: {} } }, deadline)).reserve
  ).toBe(120000n * 50n)
  expect(await evm({ ...bnb, chain: 'Base' })).toMatchObject({})
})
it('counts approval, allowance reset, unknown allowance and direct ERC20 deposits', async () => {
  const one = 225000n * 55n
  for (const [status, count] of [
    [undefined, 1n],
    [{}, 2n],
    [{ resetAllowanceFirst: true }, 3n],
  ]) {
    approve.mockResolvedValueOnce(status)
    expect(
      (await evm(token, { value: '0', approvalAddress: bnb.address })).reserve
    ).toBe(one * count)
    expect(approve).toHaveBeenLastCalledWith(
      expect.objectContaining({ spender: bnb.address, amount: 1000n })
    )
  }
  approve.mockRejectedValueOnce(Error('unavailable'))
  expect((await evm(token, { value: '0' })).reserve).toBe(3n * one)
  expect(
    (await evm(token, { value: '0', erc20TransferDeposit: true })).reserve
  ).toBe(one)
  expect(approve).toHaveBeenCalledTimes(4)
  expect(estimate).not.toHaveBeenCalled()
  expect(await evm(token, { value: '12' })).toMatchObject({
    reserve: one + 12n,
    nativeExtra: 12n,
  })
})

it('estimates a native SOL protocol deposit from priority at the inbound account', async () => {
  const native = { quote: { native: { inbound_address: toPubkey.toBase58() } } }
  priority.mockResolvedValueOnce(1000000)
  expect(await swapBudget(sol, 10000000n, native, deadline)).toEqual({
    networkFee: 105000n,
    reserve: 126000n,
  })
  expect(priority.mock.calls[0][0][0].toBase58()).toBe(toPubkey.toBase58())
  priority.mockRejectedValueOnce(Error('rpc'))
  expect(await swapBudget(sol, 10000000n, native, deadline)).toEqual({})
})
it('uses distinct current confirmed receipts, lower median and capped activity', () => {
  const now = Date.parse('2026-12-25T12:00:00Z')
  const native = { chain: 'BSC', decimals: 18, ticker: 'BNB' }
  const row = (txHash, amount = '20', extra = {}) => ({
    txHash,
    status: 'confirmed',
    chain: 'BSC',
    type: 'send',
    timestamp: new Date(now - 1000).toISOString(),
    data: { networkFee: { ticker: 'BNB', decimals: 18, amount } },
    ...extra,
  })
  const ignored = [
    row('pending', '20', { status: 'pending' }),
    row('failed', '20', { status: 'failed' }),
    row('old', '1', { timestamp: '2026-11-20T12:00:00Z' }),
    row('future', '1', { timestamp: '2026-12-30T12:00:00Z' }),
    row('invalid', '20', { timestamp: '?' }),
    row('other', '1', { chain: 'Base' }),
    row('malformed', '1e10'),
    row('zero', '0'),
    row('negative', '-5'),
    row('big', '9'.repeat(1000)),
    row('notYet', '1', { data: {} }),
    row('wrong', '1', {
      data: { networkFee: { ticker: 'BNB', decimals: 9, amount: '1' } },
    }),
    row('otherSwap', '1', {
      type: 'swap',
      data: { ...row('x').data, fromChain: 'Ethereum' },
    }),
  ]
  const records = [row('a', '10'), row('b'), row('a', '10'), ...ignored]
  expect(recentGas(native, records, now)).toBe(0n)
  const swap = row('c', '20', {
    type: 'swap',
    data: { ...row('x').data, fromChain: 'BSC' },
  })
  expect(
    recentGas(
      native,
      [...records, swap, row('d', '999999999999999999999')],
      now
    )
  ).toBe(40n)
  expect(
    recentGas(
      native,
      Array.from({ length: 100 }, (_, i) => row('tx' + i)),
      now
    )
  ).toBe(640n)
})
