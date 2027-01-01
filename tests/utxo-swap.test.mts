// Offline WalletCore plans, no private keys, signing, or broadcast.
import { initWasm } from '@trustwallet/wallet-core'
import { Chain } from '@vultisig/core-chain/Chain'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { getUtxoSigningInputs } from '@vultisig/core-mpc/keysign/signingInputs/resolvers/utxo'
import { buildSwapKeysignPayload } from '@vultisig/core-mpc/keysign/swap/build'
import { bigIntToDecimalString } from '@vultisig/lib-utils/bigint/bigIntToDecimalString'
import { address, Psbt } from 'bitcoinjs-lib'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildCheckedSwapPayload } from './core/ui/vault/swap/swapFunding.ts'
import { getSwapMaxAmount } from './core/ui/vault/swap/swapMax.ts'

const i18next = createRequire(import.meta.url)('i18next')
await i18next.init({ lng: 'en', resources: { en: { translation: {} } } })
const walletCore = await initWasm()
const sender = address.toBech32(Buffer.alloc(20, 1), 0, 'ltc')
const target = address.toBase58Check(Buffer.alloc(20, 2), 48)
const fromCoin = { ...chainFeeCoin.Litecoin, address: sender }
const publicKey = { data: () => new Uint8Array(33).fill(2) }
const request = (amount: bigint, transfer = { to: target, amount }) => ({
  fromCoin,
  toCoin: {
    ...chainFeeCoin.Solana,
    address: '746t3AiqRPeXPCpapG7y2a2DbbkBCGVciCTDvXBHq9x9',
  },
  amount: bigIntToDecimalString(amount, 8),
  swapQuote: {
    requestedAmount: amount,
    quote: {
      general: {
        provider: 'swapkit',
        routeProvider: 'NEAR',
        dstAmount: '225000000',
        tx: { transfer },
      },
    },
  },
  vaultId: 'test',
  localPartyId: 'test',
  fromPublicKey: publicKey,
  toPublicKey: publicKey,
  libType: 0,
  walletCore,
})
const plan = async keysignPayload => {
  const [input] = await getUtxoSigningInputs({
    keysignPayload,
    publicKey,
    walletCore,
  })
  assert.equal(input.plan.error, 0)
  return input.plan
}

let values: number[] = []
let rate = 1
globalThis.fetch = async req => {
  const url = String(req.url ?? req)
  if (url.endsWith('/stats'))
    return Response.json({
      data: { suggested_transaction_fee_per_byte_sat: rate },
    })
  if (url.endsWith('/dash/'))
    return Response.json({
      result: values.map((satoshis, i) => ({
        satoshis,
        txid: (i + 1).toString(16).padStart(64, '0'),
        outputIndex: 0,
      })),
    })
  if (url.endsWith('/zcash/'))
    return Response.json({ result: { consensus: { nextblock: 'c8e71055' } } })
  const account = url.match(/\/dashboards\/address\/([^?]+)/)?.[1]
  if (!account) throw Error('Unexpected request')
  const utxo = values.map((value, i) => ({
    value,
    block_id: 123,
    index: 0,
    transaction_hash: (i + 1).toString(16).padStart(64, '0'),
  }))
  return Response.json({ data: { [account]: { utxo } } })
}

for (const [inputs, shortfall] of [
  [[2987685, 12761441, 12718055, 4803698], 634n],
  [[33269745], 226n],
] as const) {
  const balance = BigInt(inputs.reduce((a, b) => a + b, 0))
  test('LTC rejects a full-balance deposit short by ' + shortfall, async () => {
    values = [...inputs]
    const original = await plan(await buildSwapKeysignPayload(request(balance)))
    assert.equal(BigInt(original.amount.toString()), balance - shortfall)
    assert.equal(BigInt(original.fee.toString()), shortfall)
    await assert.rejects(buildCheckedSwapPayload(request(balance)), /fee/i)
  })
  test(
    'LTC balance click covers the actual fee for ' + inputs.length + ' inputs',
    async () => {
      values = [...inputs]
      const amount = await getSwapMaxAmount({ coin: fromCoin, balance })
      assert.ok(amount > balance - 10000n && amount < balance)
      const actual = await plan(await buildCheckedSwapPayload(request(amount)))
      assert.equal(BigInt(actual.amount.toString()), amount)
      assert.ok(BigInt(actual.change.toString()) > 2940n)
    }
  )
}
test('reject a stale quote, a reduced deposit or a fee spike, preserve manual amount', async () => {
  values = [33269745]
  const amount = 32000000n
  const input = request(amount)
  const actual = await plan(await buildCheckedSwapPayload(input))
  assert.equal(BigInt(actual.amount.toString()), amount)
  await assert.rejects(
    buildCheckedSwapPayload(
      request(amount, { to: target, amount: amount - 1n })
    )
  )
  await assert.rejects(buildCheckedSwapPayload({ ...input, amount: '0.31' }))
  const max = await getSwapMaxAmount({ coin: fromCoin, balance: 33269745n })
  rate = 100
  try {
    await assert.rejects(buildCheckedSwapPayload(request(max)))
  } finally {
    rate = 1
  }
})
test('exclude dust and unavailable inputs, respect the displayed balance', async () => {
  values = [3000, 1]
  assert.equal(await getSwapMaxAmount({ coin: fromCoin, balance: 3001n }), 0n)
  values = [100000, 1000]
  const amount = await getSwapMaxAmount({ coin: fromCoin, balance: 200000n })
  assert.ok(amount < 100000n - 2940n)
  assert.ok(
    (await getSwapMaxAmount({ coin: fromCoin, balance: 50000n })) < 50000n
  )
  rate = 0
  try {
    await assert.rejects(getSwapMaxAmount({ coin: fromCoin, balance: 100000n }))
  } finally {
    rate = 1
  }
})
test('BTC prebuilt PSBT keeps its verified recipient amount, never re-plans', async () => {
  const source = address.toBech32(Buffer.alloc(20, 3), 0, 'bc')
  const to = address.toBech32(Buffer.alloc(20, 4), 0, 'bc')
  values = [100000]
  const psbt = new Psbt()
  psbt.addInput({
    hash: '01'.padStart(64, '0'),
    index: 0,
    witnessUtxo: {
      value: 100000n,
      script: address.toOutputScript(source),
    },
  })
  psbt.addOutput({ address: to, value: 99000n })
  const input = request(99000n, {
    to,
    amount: 99000n,
    txType: 'PSBT',
    txPayload: psbt.toBuffer(),
  })
  input.fromCoin = { ...chainFeeCoin[Chain.Bitcoin], address: source }
  const max = await getSwapMaxAmount({ coin: input.fromCoin, balance: 100000n })
  assert.ok(max > 0n && max < 100000n)
  const payload = await buildCheckedSwapPayload(input)
  assert.equal(payload.signData.case, 'signBitcoin')
  input.swapQuote.requestedAmount = 100000n
  input.amount = '0.001'
  await assert.rejects(buildCheckedSwapPayload(input))
})

for (const [chain, prefix] of [
  [Chain.BitcoinCash, 0],
  [Chain.Dogecoin, 30],
  [Chain.Dash, 76],
  [Chain.Zcash, 0x1cb8],
] as const) {
  test(
    chain + ' keeps spendable change with a memo and two inputs',
    async () => {
      const addr = (byte: number) =>
        prefix === 0x1cb8
          ? walletCore.Base58.encode(
              Uint8Array.from([0x1c, 0xb8, ...Buffer.alloc(20, byte)])
            )
          : address.toBase58Check(Buffer.alloc(20, byte), prefix)
      const source = { ...chainFeeCoin[chain], address: addr(1) }
      values = [40000000, 60000000]
      rate = chain === Chain.Dogecoin ? 4000 : 2
      try {
        const amount = await getSwapMaxAmount({
          coin: source,
          balance: 100000000n,
        })
        assert.ok(amount > 0n && amount < 100000000n)
        const input = request(amount, {
          to: addr(2),
          amount,
          memo: 'x'.repeat(80),
        })
        input.fromCoin = source
        const actual = await plan(await buildCheckedSwapPayload(input))
        assert.equal(BigInt(actual.amount.toString()), amount)
        assert.ok(BigInt(actual.change.toString()) > 0n)
      } finally {
        rate = 1
      }
    }
  )
}
