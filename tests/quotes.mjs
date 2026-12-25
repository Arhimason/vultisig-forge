// Live diagnostics only. Addresses are deterministic test data, never destinations for funds.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import bs58check from 'bs58check'
import { PublicKey } from '@solana/web3.js'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { findSwapQuotes } from '@vultisig/core-chain/swap/quote/findSwapQuote'
import { nativeSwapQuoteToSwapPayload } from '@vultisig/core-mpc/swap/native/utils/nativeSwapQuoteToSwapPayload'

const digest = name =>
  createHash('sha256')
    .update('forge-test-' + name)
    .digest()
const evm = '0x' + digest('evm').subarray(0, 20).toString('hex')
const base58 = (prefix, chain) =>
  bs58check.encode(
    Buffer.concat([Buffer.from([prefix]), digest(chain).subarray(0, 20)])
  )
const coin = (chain, address) => ({ ...chainFeeCoin[chain], address })
const token = ({ chain, address }, ticker, decimals, id) => ({
  chain,
  address,
  ticker,
  decimals,
  id,
})
const sol = coin('Solana', new PublicKey(digest('sol2')).toBase58())
assert.ok(PublicKey.isOnCurve(sol.address))
const eth = coin('Ethereum', evm)
const arbEth = coin('Arbitrum', evm)
const arb = token(
  arbEth,
  'ARB',
  18,
  '0x912ce59144191c1204e64559fe8253a0e49e6548'
)
const usdc = token(
  arbEth,
  'USDC',
  6,
  '0xaf88d065e77c8cc2239327c5edb3a432268e5831'
)
const solUsdc = token(
  sol,
  'USDC',
  6,
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
)
const bscUsdt = token(
  coin('BSC', evm),
  'USDT',
  18,
  '0x55d398326f99059fF775485246999027B3197955'
)
const ltc = coin('Litecoin', base58(48, 'ltc'))
const trx = coin('Tron', base58(65, 'trx'))
const pairs = [
  [sol, ltc, 100000000n],
  [arb, usdc, 100n * 10n ** 18n],
  [sol, solUsdc, 10n ** 9n],
  [solUsdc, bscUsdt, 100n * 10n ** 6n],
  [sol, arb, 10n ** 9n],
  [eth, ltc, 10n ** 17n],
  [trx, ltc, 500n * 10n ** 6n],
]
let hits = 0
for (const [from, to, amount] of pairs) {
  const label =
    from.chain + '/' + from.ticker + ' -> ' + to.chain + '/' + to.ticker
  let result
  try {
    result = await findSwapQuotes({
      from,
      to,
      amount,
      referral: 'forge',
      vultDiscountTier: 'gold',
      excludeProviders: ['CowSwap'],
    })
  } catch (err) {
    console.warn(label, err.message.slice(0, 180))
    continue
  }
  for (const { providerName, quote } of result.ranked) {
    const { native, general } = quote.quote
    const rate = (native ?? general).affiliate?.affiliateBps
    assert.equal(rate ?? 0, 0)
    assert.deepEqual(quote.discounts, [])
    if (native) {
      const payload = nativeSwapQuoteToSwapPayload({
        quote: native,
        fromCoin: from,
        toCoin: to,
        amount,
      })
      assert.equal(payload.value.isAffiliate, false)
      assert.equal(payload.value.fee, native.fees.total)
      assert.equal(native.memo.split(':')[4] ?? '', '')
    } else {
      const { evm, solana, transfer } = general.tx
      assert.equal(
        evm?.affiliateFee?.amount ??
          solana?.swapFee?.amount ??
          transfer?.swapFee?.amount ??
          0n,
        0n
      )
    }
    console.log(
      label,
      providerName,
      'bps',
      rate ?? 'n/a',
      native ? 'native memo + unsigned payload OK' : 'quote OK'
    )
    hits++
  }
}
console.log('Verified routes:', hits)
if (!hits) process.exitCode = 1
