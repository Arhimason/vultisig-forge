// Hermetic checks through the installed SDK, with no RPC or signing.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { vultDiscountTiers } from '@vultisig/core-chain/swap/affiliate/config'
import {
  findSwapQuote,
  findSwapQuotes,
  providerPreferenceOrder,
} from '@vultisig/core-chain/swap/quote/findSwapQuote'
import {
  buildLimitSwapMemo,
  parseLimitSwapMemo,
} from '@vultisig/core-chain/swap/native/limitSwapMemo'
import { nativeSwapQuoteToSwapPayload } from '@vultisig/core-mpc/swap/native/utils/nativeSwapQuoteToSwapPayload'

const evm = '0x742d35Cc6634C0532925a3b844Bc454e4438f44e'
const eth = { ...chainFeeCoin.Ethereum, address: evm }
const btc = {
  ...chainFeeCoin.Bitcoin,
  address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
}
const usdc = {
  chain: 'Ethereum',
  ticker: 'USDC',
  decimals: 6,
  address: evm,
  id: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
}
const only = (...names) =>
  providerPreferenceOrder.filter(provider => !names.includes(provider))
const amount = 10n ** 18n
let affiliate = '0'
let memoSuffix = ''
const calls = []
globalThis.fetch = async (request, options) => {
  const url = new URL(request.url ?? request)
  calls.push({ url, options })
  if (
    url.pathname.endsWith('/inbound_addresses') ||
    url.pathname.endsWith('/pools')
  )
    return Response.json([])
  if (url.pathname.endsWith('/quote/swap')) {
    return Response.json({
      expected_amount_out: '4000000',
      expiry: Math.floor(Date.now() / 1000) + 300,
      memo:
        '=:' +
        url.searchParams.get('to_asset') +
        ':' +
        url.searchParams.get('destination') +
        ':3900000/0/0' +
        memoSuffix,
      fees: { total: '4500', outbound: '3000', affiliate, total_bps: 10 },
    })
  }
  if (url.pathname.includes('/1inch/'))
    return Response.json({
      dstAmount: '10000000',
      tx: {
        to: '0x111111125421ca6dc452d289314280a0f8842a65',
        from: evm,
        value: String(amount),
        data: '0x',
      },
    })
  throw new Error('Unexpected request: ' + url.pathname)
}

test('new provider requires review', () => {
  assert.deepEqual(
    [...providerPreferenceOrder].sort(),
    [
      'CowSwap',
      'RUJI Trade',
      'THORChain',
      'MayaChain',
      'Jupiter',
      'SwapKit',
      'KyberSwap',
      '1inch',
      'LiFi',
    ].sort()
  )
})

for (const tier of [null, ...vultDiscountTiers]) {
  test(
    'THORChain request and unsigned payload, with referral, tier ' + tier,
    async () => {
      calls.length = 0
      const result = await findSwapQuotes({
        from: eth,
        to: btc,
        amount,
        referral: 'friend',
        vultDiscountTier: tier,
        excludeProviders: only('THORChain'),
      })
      const request = calls.find(({ url }) =>
        url.pathname.endsWith('/quote/swap')
      ).url
      assert.equal(request.searchParams.has('affiliate'), false)
      assert.equal(request.searchParams.has('affiliate_bps'), false)
      assert.equal(request.searchParams.get('destination'), btc.address)
      assert.deepEqual(result.best.discounts, [])
      const quote = result.best.quote.native
      assert.deepEqual(quote.affiliate, { affiliateBps: 0, request: 'omitted' })
      const { value } = nativeSwapQuoteToSwapPayload({
        quote,
        fromCoin: eth,
        toCoin: btc,
        amount,
      })
      assert.equal(value.isAffiliate, false)
      assert.equal(value.fee, '4500')
      assert.equal(value.fromAmount, String(amount))
    }
  )
}

test('single-quote entry used by the agent sends no fee to 1inch', async () => {
  calls.length = 0
  const { quote, discounts } = await findSwapQuote({
    from: eth,
    to: usdc,
    amount,
    excludeProviders: only('1inch'),
  })
  const url = calls.find(({ url }) => url.pathname.includes('/1inch/')).url
  assert.equal(url.searchParams.has('fee'), false)
  assert.equal(url.searchParams.has('referrer'), false)
  assert.equal(quote.general.affiliate.affiliateBps, 0)
  assert.equal(quote.general.tx.evm.affiliateFee, undefined)
  assert.deepEqual(discounts, [])
})

test('unexpected provider affiliate charge cannot enter ranked routes', async () => {
  const request = {
    from: eth,
    to: usdc,
    amount,
    excludeProviders: only('1inch', 'THORChain'),
  }
  const providers = async () =>
    (await findSwapQuotes(request)).ranked.map(q => q.providerName)
  assert.deepEqual((await providers()).sort(), ['1inch', 'THORChain'])
  try {
    affiliate = '10'
    assert.deepEqual(await providers(), ['1inch'])
    affiliate = '0'
    memoSuffix = ':v0:50'
    assert.deepEqual(await providers(), ['1inch'])
  } finally {
    affiliate = '0'
    memoSuffix = ''
  }
})

test('limit swap preserves price, recipient and expiry, without affiliate fields', () => {
  const memo = buildLimitSwapMemo({
    source_asset: 'ETH.ETH',
    source_amount: 100000000n,
    target_asset: 'BTC.BTC',
    dest_addr: btc.address,
    target_price: '0.04',
    expiry_hours: 12,
  })
  assert.equal(memo, '=<:BTC.BTC:' + btc.address + ':4000000/7200/0')
  assert.equal(parseLimitSwapMemo(memo).affiliateBps, undefined)
})
