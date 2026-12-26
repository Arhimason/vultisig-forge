// Synthetic quotes only. No RPC, signing or broadcasts.
import assert from 'node:assert/strict'
import test from 'node:test'
import { TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { getSolanaClient } from '@vultisig/core-chain/chains/solana/client'
import { getLifiSwapQuote } from '@vultisig/core-chain/swap/general/lifi/api/getLifiSwapQuote'
import { getSwapKitQuote } from '@vultisig/core-chain/swap/general/swapkit/api/getSwapKitQuote'
import {
  findSwapQuotes,
  providerPreferenceOrder,
} from '@vultisig/core-chain/swap/quote/findSwapQuote'

const from = {
  chain: 'Solana', ticker: 'USDC', decimals: 6,
  id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  address: '11111111111111111111111111111111',
}
const to = {
  chain: 'BSC', ticker: 'USDT', decimals: 18,
  id: '0x55d398326f99059fF775485246999027B3197955',
  address: '0x1111111111111111111111111111111111111111',
}
const input = { from, to, amount: 100000000n, affiliateBps: 0 }
const service = {
  type: 'service', amount: '0.01', asset: 'SOL.USDC-' + from.id,
  chain: 'NEAR', protocol: 'NEAR',
}

function mockQuotes(t, fees = [service], provider = 'NEAR', times = {}) {
  t.mock.method(globalThis, 'fetch', async request => {
    const { pathname } = new URL(request.url ?? request)
    const route = { routeId: 'test', providers: [provider], expectedBuyAmount: '99' }
    if (pathname.endsWith('/v3/quote'))
      return Response.json({
        routes: [
          {
            ...route,
            routeId: 'worse',
            expectedBuyAmount: '98',
            estimatedTime: { total: 3 },
          },
          { ...route, estimatedTime: { total: times.swapkit } },
        ],
      })
    if (pathname.endsWith('/v3/swap'))
      return Response.json({ ...route, fees, tx: 'fixture' })
    if (pathname.endsWith('/v1/quote'))
      return Response.json({
        transactionRequest: { data: 'fixture' },
        estimate: {
          executionDuration: times.lifi,
          toAmount: '99000000000000000000',
          gasCosts: [{ amount: '5000' }],
          feeCosts: [{ amount: '0', token: { address: from.id, decimals: 6, chainId: 1151111081099710 } }],
        },
      })
    throw new Error('Unexpected request: ' + pathname)
  })
}

test('changing only ETA preserves ranked quotes, selected provider and fingerprints', async t => {
  const times = {}
  mockQuotes(t, [service], 'NEAR', times)
  t.mock.method(Date, 'now', () => 1800000000000)
  const eta = Symbol.for('forge.swapEtaSeconds')
  const compare = async (lifi, swapkit) => {
    Object.assign(times, { lifi, swapkit })
    const { best, ranked } = await findSwapQuotes({
      from,
      to,
      amount: input.amount,
      excludeProviders: providerPreferenceOrder.filter(
        p => !['LiFi', 'SwapKit'].includes(p)
      ),
    })
    assert.equal(ranked.length, 2)
    for (const { quote, providerName } of ranked) {
      const seconds = providerName === 'LiFi' ? lifi : swapkit
      assert.equal(
        quote.quote.general[eta],
        Number.isFinite(seconds) ? seconds : undefined
      )
    }
    return structuredClone({ best, ranked })
  }
  const baseline = await compare()
  assert.deepEqual(await compare(15, 600), baseline)
  assert.deepEqual(await compare(600, 15), baseline)
  assert.deepEqual(await compare('bad', { total: 20 }), baseline)
})

test('LI.FI keeps the original Solana transaction for BSC', async t => {
  mockQuotes(t)
  const { tx } = await getLifiSwapQuote(input)
  assert.equal(tx.solana.data, 'fixture')
  assert.equal(tx.solana.networkFee, 5000n)
})

test('LI.FI keeps the estimate through the Solana token account check', async t => {
  mockQuotes(t, [service], 'NEAR', { lifi: 18 })
  t.mock.method(getSolanaClient(), 'getAccountInfo', async () => ({
    owner: TOKEN_PROGRAM_ID,
  }))
  const quote = await getLifiSwapQuote({
    ...input,
    to: {
      ...from,
      ticker: 'USDT',
      id: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    },
  })
  assert.equal(quote[Symbol.for('forge.swapEtaSeconds')], 18)
  assert.equal(quote.tx.solana.data, 'fixture')
  assert.equal(quote.tx.solana.networkFee, 5000n)
})

test('LI.FI still validates SPL mints within Solana', async t => {
  mockQuotes(t)
  await assert.rejects(getLifiSwapQuote({
    ...input, to: { ...from, id: '0x-invalid-mint' },
  }), /Non-base58/)
})

test('SwapKit reports NEAR service fee in source USDC', async t => {
  mockQuotes(t)
  const { tx } = await getSwapKitQuote(input)
  assert.deepEqual(tx.solana.protocolFee, {
    chain: from.chain, id: from.id, decimals: 6, amount: 10000n,
  })
  assert.equal(tx.solana.swapFee.amount, 0n)
})

for (const [label, change, provider] of [
  ['different mint case', { asset: service.asset.toLowerCase() }],
  ['different protocol', { protocol: 'OTHER' }],
  ['different chain', { chain: 'BSC' }],
  ['different provider', {}, 'CHAINFLIP'],
]) {
  test('SwapKit rejects NEAR fee with ' + label, async t => {
    mockQuotes(t, [{ ...service, ...change }], provider)
    await assert.rejects(getSwapKitQuote(input), /unsupported asset/)
  })
}

test('SwapKit rejects affiliate charge alongside NEAR service fee', async t => {
  mockQuotes(t, [service, { ...service, type: 'affiliate' }])
  await assert.rejects(getSwapKitQuote(input), /Unexpected SwapKit affiliate fee/)
})
