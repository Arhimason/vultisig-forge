import assert from 'node:assert/strict'
import test from 'node:test'
import {
  display,
  expensiveGas,
  hasCurrentQuotes,
  matchesPayment,
  parseAmount,
  planPayment,
  stepReserve,
  topUpCost,
  type Asset,
  type Step,
} from './core/ui/vault/swap/magic/plan.ts'
import { settle, totals, type Leg } from './core/ui/vault/swap/magic/session.ts'
import { elapsedTime, routeTime } from './core/ui/vault/swap/magic/timing.ts'

const coin = (chain: Asset['chain'], balance: bigint, id?: string): Asset => ({
  chain,
  address: 'fixture',
  ticker: id ?? chain,
  id,
  balance,
  price: 1,
  decimals: 2,
  gas: 10n,
})
const rate = async (_a: Asset, _b: Asset, n: bigint) => ({
  output: n,
  provider: 'fixture',
})
const search = (
  assets: Asset[],
  quote: Parameters<typeof planPayment>[0]['quote'] = rate,
  sendGas = 10n,
  deep = true
) =>
  planPayment({
    assets,
    deep,
    target: assets[0],
    amount: 10000n,
    sendGas,
    bps: 50,
    quote,
    signal: new AbortController().signal,
  })

test('route time counts each gas, intermediate, funding and payment leg once', () => {
  const native = (n: unknown) => ({
    quote: { native: { total_swap_seconds: n, outbound_delay_seconds: 20 } },
  })
  const steps = [
    { kind: 'gas', quote: native(45) },
    {
      kind: 'via',
      quote: {
        quote: { general: { [Symbol.for('forge.swapEtaSeconds')]: 19.8 } },
      },
    },
    { kind: 'swap', quote: native(120) },
  ] as Step[]
  assert.deepEqual(routeTime({ steps, send: 'BSC' }), {
    seconds: [45, 20, 120, 10],
    total: 195,
  })
  assert.equal(routeTime({ steps }).total, 185)
  assert.equal(routeTime({ steps: [], send: 'Ethereum' }).total, 30)
  assert.equal(routeTime({ steps: [] }).total, undefined)
  for (const n of [undefined, null, '30', -1, 0, NaN, Infinity, 1e40]) {
    const partial = [{ quote: native(n) } as Step, ...steps]
    const result = routeTime({ steps: partial, send: 'BSC' })
    assert.equal(result.total, undefined)
    assert.deepEqual(result.seconds, [undefined, 45, 20, 120, 10])
  }
})

test('unknown bridges and solver orders never get a simple transfer ETA', () => {
  const from = coin('Ethereum', 10000n)
  const estimate = (provider: string, to = from) =>
    routeTime({
      steps: [
        { from, to, quote: { quote: { general: { provider } } } } as Step,
      ],
    }).total
  assert.equal(estimate('1inch'), 30)
  assert.equal(estimate('1inch', coin('BSC', 0n)), undefined)
  assert.equal(estimate('cowswap'), undefined)
  assert.equal(estimate('swapkit'), undefined)
  assert.equal(estimate('li.fi', coin('BSC', 0n)), undefined)
  assert.equal(elapsedTime(1000, 999), '00:00')
  assert.equal(elapsedTime(1000, 92000), '01:31')
  assert.equal(elapsedTime(1000, 3662000), '01:01:01')
})

test('faster funding cannot displace the cheaper route or change its inputs', async () => {
  const assets = [
    coin('BSC', 0n, 'USDT'),
    coin('BSC', 10n),
    coin('Solana', 20000n),
    coin('Ethereum', 20000n),
  ]
  const compare = async (slow: string) => {
    const plans = await search(
      assets,
      async (from, _, n) => ({
        output: from.chain === 'Solana' ? n : (n * 99n) / 100n,
        provider: 'fixture',
        quote: {
          quote: {
            native: { total_swap_seconds: from.chain === slow ? 800 : 10 },
          },
        } as Step['quote'],
      }),
      10n,
      false
    )
    assert.equal(plans.length, 2)
    assert.equal(plans[0].steps[0].from.chain, 'Solana')
    assert.equal(routeTime(plans[0]).total, slow === 'Solana' ? 800 : 10)
    return plans.map(p => ({
      cost: p.cost,
      steps: p.steps.map(({ quote, ...step }) => step),
    }))
  }
  assert.deepEqual(await compare('Solana'), await compare('Ethereum'))
})

test('amounts stay exact, even beyond 53 bits', () => {
  assert.equal(
    parseAmount('100,123456789012345678', 18),
    100123456789012345678n
  )
  assert.equal(display(coin('BSC', 0n), 123n), '1.23')
  for (const s of ['-1', '1e2', '0.001', '1,2.3', '', 'Infinity'])
    assert.equal(parseAmount(s, 2), 0n)
})
test('buffer rounds up in base units for both nondefault settings', async () => {
  for (const [amount, bps, expected] of [
    [1n, 20, 2n],
    [10000n, 100, 10100n],
  ] as const) {
    const target = coin('BSC', 0n)
    const [plan] = await planPayment({
      assets: [target, coin('Solana', 20000n)],
      target,
      amount,
      bps,
      sendGas: 0n,
      quote: rate,
      signal: new AbortController().signal,
    })
    assert.equal(plan.steps[0].input, expected)
  }
})
test('40 on hand, 60 short, buy 60.30, preserve gas', async () => {
  const [plan] = await search([
    coin('BSC', 4000n, 'USDT'),
    coin('BSC', 10n),
    coin('Solana', 8000n),
  ])
  assert.equal(plan.steps[0].input, 6030n)
  assert.equal(plan.steps.length, 1)
})
test('no unnecessary swaps or buffer on existing funds', async () => {
  const target = coin('BSC', 10000n)
  assert.deepEqual(await search([target]), [])
  assert.deepEqual((await search([target], rate, 0n))[0].steps, [])
  target.balance += 10n
  assert.equal((await search([target]))[0].steps.length, 0)
})
test('the whole route needs live quotes with matching inputs before the gas purchase', () => {
  const sol = coin('Solana', 12000n)
  const fee = coin('BSC', 0n)
  const target = coin('BSC', 0n, 'USDT')
  const leg = (to: Asset, input: bigint, expiresAt: number): Step => ({
    from: sol,
    to,
    input,
    output: input,
    kind: to === fee ? 'gas' : 'swap',
    provider: 'fixture',
    quote: { requestedAmount: input, expiresAt } as Step['quote'],
  })
  const gas = leg(fee, 11n, 300)
  const payment = leg(target, 10050n, 200)
  assert.ok(hasCurrentQuotes([], 400))
  assert.ok(hasCurrentQuotes([gas, payment], 199))
  assert.equal(hasCurrentQuotes([gas, payment], 200), false)
  for (const expires of [NaN, Infinity])
    assert.equal(
      hasCurrentQuotes([gas, leg(target, 10050n, expires)], 100),
      false
    )
  assert.equal(hasCurrentQuotes([{ ...gas, input: 12n }, payment], 100), false)
  assert.equal(
    hasCurrentQuotes([gas, { ...payment, quote: undefined }], 100),
    false
  )
})
test('buy gas on the payment chain before spending the same donor', async () => {
  const [plan] = await search([
    coin('BSC', 4000n, 'USDT'),
    coin('BSC', 0n),
    coin('Solana', 9000n),
  ])
  assert.deepEqual(
    plan.steps.map(s => s.kind),
    ['gas', 'swap']
  )
  assert.equal(plan.steps[0].input, 11n)
  assert.deepEqual(
    await search([
      coin('BSC', 4000n, 'USDT'),
      coin('BSC', 0n),
      coin('Solana', 6030n),
    ]),
    []
  )
})
test('unlock source tokens from another funded network', async () => {
  const [plan] = await search([
    coin('BSC', 0n),
    coin('Solana', 0n),
    coin('Solana', 12000n, 'USDC'),
    coin('Ethereum', 100n),
  ])
  assert.equal(plan.steps[0].kind, 'gas')
  assert.equal(plan.steps[0].to.chain, 'Solana')
})
test('smart gas keeps the entire invoice and both SOL reserves funded', async () => {
  for (const deep of [false, true]) {
    const target = { ...coin('BSC', 0n, 'USDT'), decimals: 6 }
    const fee = { ...coin('BSC', 0n), decimals: 6 }
    const sol = { ...coin('Solana', 7700000n), decimals: 6, gas: 240000n }
    const calls: bigint[] = []
    const plan = () =>
      planPayment({
        assets: [target, fee, sol],
        deep,
        target,
        amount: 7000001n,
        sendGas: 3350n,
        bps: 50,
        signal: new AbortController().signal,
        quote: async (a, b, n) => {
          calls.push(n)
          // A larger top-up has lower absolute losses but may crowd out the invoice.
          return rate(
            a,
            b,
            n - (b === target ? 20000n : n === 1000000n ? 500n : 1500n)
          )
        },
      })
    const [tight] = await plan()
    assert.deepEqual(
      tight.steps.map(s => s.kind),
      ['gas', 'swap']
    )
    assert.equal(tight.steps[0].input, 50000n)
    assert.ok(tight.steps[1].output >= 7035002n)
    assert.ok(
      tight.steps.reduce((n, s) => n + s.input + s.from.gas, 0n) <= sol.balance
    )
    assert.ok(calls.length <= (deep ? 30 : 8))
    sol.balance = 10000000n
    assert.equal((await plan())[0].steps[0].input, 1000000n)
    fee.balance = 3350n
    assert.deepEqual(
      (await plan())[0].steps.map(s => s.kind),
      ['swap']
    )
  }
})
test('smart gas compares net losses and requires a sufficient live quote', async () => {
  const assets = [
    coin('BSC', 10000n, 'USDT'),
    coin('BSC', 0n),
    coin('Solana', 200n),
  ]
  const [cheap] = await search(
    assets,
    async (a, b, n) => rate(a, b, n === 5n ? 4n : 95n),
    1n,
    false
  )
  assert.equal(cheap.steps[0].input, 5n)
  const [fallback] = await search(
    assets,
    async (a, b, n) => (n < 100n ? null : rate(a, b, n)),
    1n,
    false
  )
  assert.equal(fallback.steps[0].input, 100n)
  assert.deepEqual(
    await search(assets, async (a, b) => rate(a, b, 1n), 1n, false),
    []
  )
  assert.deepEqual(await search(assets, async () => null, 1n, false), [])
})
test('combine partial balances, no double spending', async () => {
  const sources = [
    coin('BSC', 0n),
    coin('Solana', 6000n),
    coin('Ethereum', 5000n),
  ]
  const [plan] = await search(sources)
  assert.equal(plan.steps.length, 2)
  assert.ok(plan.steps.every(s => s.input + s.from.gas <= s.from.balance))
  assert.ok(plan.steps.reduce((n, s) => n + s.output, 0n) >= 10010n)
  sources[1].excluded = true
  assert.deepEqual(await search(sources), [])
})
test('extended search can skip two small stablecoins to fill three useful slots', async () => {
  const target = coin('BSC', 0n)
  const large = [
    coin('Solana', 4200n),
    coin('Base', 3990n),
    coin('Avalanche', 3020n),
  ]
  const assets = [
    target,
    coin('Ethereum', 10n),
    coin('Ethereum', 150n, 'USDC'),
    coin('Ethereum', 120n, 'USDT'),
    ...large,
  ]
  let calls = 0
  const quote: Parameters<typeof search>[1] = async (a, b, n) => {
    calls++
    return rate(a, b, n)
  }
  assert.deepEqual(await search(assets, quote, 10n, false), [])
  assert.ok(calls <= 8)
  calls = 0
  const plans = await search(assets, quote)
  assert.ok(calls <= 30 && plans.length > 0)
  for (const { steps } of plans) {
    assert.equal(steps.length, 3)
    assert.deepEqual(new Set(steps.map(s => s.from)), new Set(large))
    assert.equal(
      steps.reduce((sum, step) => sum + step.output, 0n),
      10061n
    )
    assert.ok(steps.every(s => s.input + stepReserve(s) <= s.from.balance))
  }
  large[2].excluded = true
  assert.deepEqual(await search(assets), [])
})
test('reverse quote converges with a flat bridge charge', async () => {
  const [plan] = await search(
    [coin('BSC', 0n), coin('Solana', 12000n)],
    async (a, b, n) => rate(a, b, n - 50n)
  )
  assert.ok(plan.steps[0].output >= 10061n)
})
test('fallback through native coin leaves gas for the second swap', async () => {
  const [plan] = await search(
    [coin('BSC', 0n), coin('Solana', 10n), coin('Solana', 12000n, 'USDC')],
    async (a, b, n) => (a.id && b.chain === 'BSC' ? null : rate(a, b, n))
  )
  assert.deepEqual(
    plan.steps.map(s => s.kind),
    ['via', 'swap']
  )
  assert.ok(plan.steps[0].output >= plan.steps[1].input + 10n)
})
test('outage never creates a fictitious route', async () => {
  assert.deepEqual(
    await search([coin('BSC', 0n), coin('Ethereum', 12000n)], async () => {
      throw Error()
    }),
    []
  )
})
test('a missing, negative or tiny unrelated change never unlocks a pending step', () => {
  const leg = {
    ...trade,
    credit: { ...usdc, before: '100', expected: '10000' },
  }
  for (const n of [0n, 100n, 101n, 9999n])
    assert.equal(settle(leg, [mined], n), undefined)
  assert.ok(settle(leg, [mined], 10050n))
})
test('quick search has no split or intermediate routes and tries only two sources', async () => {
  const tried = new Set()
  const assets = [
    coin('BSC', 0n),
    coin('Solana', 6000n),
    coin('Ethereum', 8000n),
    coin('Arbitrum', 5000n),
  ]
  const plans = await search(
    assets,
    async (a, b, n) => {
      tried.add(a)
      return rate(a, b, n)
    },
    10n,
    false
  )
  assert.equal(tried.size, 2)
  assert.deepEqual(plans, [])
  assert.ok((await search(assets)).length)
})
test('do not silently discard the requested buffer', async () => {
  const assets = [
    coin('BSC', 4000n, 'USDT'),
    coin('BSC', 10n),
    coin('Solana', 6010n),
  ]
  assert.deepEqual(await search(assets), [])
})
test('quick mode funds missing gas even when payment tokens are on hand', async () => {
  const [plan] = await search(
    [coin('BSC', 10000n, 'USDT'), coin('BSC', 0n), coin('Solana', 5000n)],
    rate,
    10n,
    false
  )
  assert.deepEqual(
    plan.steps.map(s => s.kind),
    ['gas']
  )
})
test('payment guard blocks changed recipient, token or fee-reduced amount', () => {
  const original = { asset: 'BSC/USDT', address: 'receiver', amount: '1000000' }
  const payload = { toAddress: original.address, toAmount: original.amount }
  assert.equal(matchesPayment(original, original, payload), true)
  assert.equal(matchesPayment(original, original), false)
  assert.equal(
    matchesPayment(original, { ...original, asset: 'BSC/USDC' }, payload),
    false
  )
  assert.equal(
    matchesPayment(original, original, { ...payload, toAddress: 'other' }),
    false
  )
  assert.equal(
    matchesPayment(original, original, { ...payload, toAmount: '999999' }),
    false
  )
})
test('an extreme quote cannot scale up to the entire portfolio', async () => {
  assert.deepEqual(
    await search(
      [coin('BSC', 0n), coin('Ethereum', 1000000000n)],
      async (a, b, n) => rate(a, b, n / 100n)
    ),
    []
  )
})

const gas = {
  asset: 'eth',
  chain: 'Ethereum',
  ticker: 'ETH',
  decimals: 6,
  price: 1000,
} as const
const usdc = { ...gas, asset: 'token', ticker: 'USDC', price: 1 }
const trade: Leg = {
  kind: 'swap',
  from: gas,
  gas,
  input: '100500',
  sender: 'fixture',
  credit: { ...usdc, before: '40000000', expected: '100400000' },
  hashes: ['swap'],
}
const mined = {
  status: 'success',
  receipt: { feeAmount: 50n, feeDecimals: 6, feeTicker: 'ETH' },
} as const

test('credit and on-chain confirmation required together, even after reload', () => {
  const restored = JSON.parse(JSON.stringify(trade))
  for (const status of ['pending', 'not_found'] as const)
    assert.equal(settle(restored, [{ status }], 140400000n), undefined)
  for (const status of ['error', 'expired'] as const)
    assert.equal(settle(restored, [{ status }], 140400000n), 'failed')
  assert.equal(settle(restored, [mined], 40000001n), undefined)
  assert.equal(settle(restored, [], 140400000n), undefined)
  assert.equal(settle(restored, [mined]), undefined)
})
test('cost includes all approval fees and swap spread, excludes payment principal and leftover', () => {
  const swap = settle(
    { ...trade, hashes: ['approval', 'swap'] },
    [mined, mined],
    140400000n
  )
  const send = settle(
    {
      ...trade,
      kind: 'send',
      credit: undefined,
      from: usdc,
      input: '100000000',
    },
    [mined]
  )
  assert.ok(swap && swap !== 'failed' && send && send !== 'failed')
  assert.equal(swap.received, '100400000')
  assert.equal(swap.fee, '100')
  assert.equal(send.cost, 0.05)
  const summary = totals({ history: [swap, send], baseUsd: 100 })
  assert.ok(Math.abs(summary.dollars! - 0.25) < 1e-10)
  assert.ok(Math.abs(summary.percent! - 0.25) < 1e-10)
})
test('same-chain native credit counts gas only once', () => {
  const step = settle(
    {
      ...trade,
      from: usdc,
      input: '1000000',
      credit: { ...gas, before: '100', expected: '1000' },
    },
    [mined],
    1050n
  )
  assert.ok(step && step !== 'failed')
  assert.equal(step.received, '1000')
  assert.equal(step.cost, 0.05)
})
test('no receipt never becomes a fake zero cost, signing fallback is marked', () => {
  const pay: Leg = { ...trade, kind: 'send', credit: undefined }
  const unknown = settle(pay, [{ status: 'success' }])
  assert.ok(unknown && unknown !== 'failed')
  assert.deepEqual(totals({ history: [unknown], baseUsd: 100 }), {
    dollars: null,
    percent: null,
  })
  const estimated = settle({ ...pay, estimated: '60' }, [{ status: 'success' }])
  assert.ok(estimated && estimated !== 'failed')
  assert.equal(estimated.estimatedFee, true)
  assert.ok(Math.abs(estimated.cost! - 0.06) < 1e-10)
})
test('independent gas sources are quoted concurrently within quick budget', async () => {
  let active = 0,
    peak = 0,
    calls = 0
  const plans = await search(
    [
      coin('BSC', 10000n, 'USDT'),
      coin('BSC', 0n),
      coin('Solana', 5000n),
      coin('Ethereum', 6000n),
    ],
    async (a, b, n) => {
      calls++
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setImmediate(resolve))
      active--
      return rate(a, b, n)
    },
    10n,
    false
  )
  assert.equal(peak, 2)
  assert.ok(calls <= 8 && plans.length)
})

test('a wallet floor survives two SOL swaps but is held and charged only once', async () => {
  const [target, fee, sol] = [
    coin('BSC', 0n, 'USDT'),
    coin('BSC', 0n),
    { ...coin('Solana', 10084n), keep: 10n, gas: 30n },
  ]
  const quote = async (a: Asset, b: Asset, n: bigint) => ({
    ...(await rate(a, b, n)),
    reserve: b === fee ? 11n : 2n,
    networkFee: b === fee ? 3n : 2n,
  })
  for (const deep of [false, true]) {
    sol.balance = 10084n
    const [plan] = await search([target, fee, sol], quote, 10n, deep)
    assert.deepEqual(
      plan.steps.map(s => [s.input, s.reserve]),
      [
        [11n, 11n],
        [10050n, 2n],
      ]
    )
    assert.ok(Math.abs(plan.cost - 0.15) < 1e-10)
    assert.deepEqual(plan.gas, [
      { coin: fee, swaps: 0n, send: 10n, remaining: 1n },
      { coin: sol, swaps: 13n, send: 0n, remaining: 10n },
    ])
    assert.ok(Math.abs(topUpCost(plan.steps[0], [sol])! - 0.03) < 1e-10)
    sol.balance--
    assert.deepEqual(await search([target, fee, sol], quote, 10n, deep), [])
  }
  const native = { ...coin('Solana', 10040n), keep: 30n }
  const [direct] = await search([native], rate, 40n)
  assert.equal(direct.cost, 0.1)
  assert.deepEqual(direct.gas, [
    { coin: native, swaps: 0n, send: 10n, remaining: 30n },
  ])
  assert.deepEqual((await search([native], rate, 0n))[0].gas, [])
  native.price = 0
  assert.equal((await search([native], rate, 40n))[0].priced, false)
})
test('resize an over-budget native quote and only retain an exact affordable input', async () => {
  const target = coin('BSC', 0n)
  const sol = { ...coin('Solana', 10065n), gas: 300n, keep: 10n }
  const calls: bigint[] = []
  const quote = async (a: Asset, b: Asset, n: bigint) => {
    calls.push(n)
    return { ...(await rate(a, b, n + 10n)), reserve: 10n }
  }
  const [plan] = await search([target, sol], quote, 0n, false)
  assert.ok(calls.includes(10045n))
  assert.equal(plan.steps[0].input, 10045n)
  assert.ok(plan.steps[0].output >= 10050n)
  assert.ok(calls.length <= 8)
})
test('local token swaps must fund native gas up front and cover net native credit', async () => {
  const target = coin('BSC', 30n)
  const token = coin('BSC', 11000n, 'USDC')
  const quote = async (a: Asset, b: Asset, n: bigint) => ({
    ...(await rate(a, b, n)),
    reserve: 25n,
  })
  const [plan] = await search([target, token], quote, 10n, false)
  const [step] = plan.steps
  assert.ok(step.output - 25n + target.balance >= 10060n)
  target.balance = 24n
  assert.deepEqual(await search([target, token], quote, 10n, false), [])
})
test('top up a SOL token source to the wallet floor plus its own quoted fee', async () => {
  const target = coin('BSC', 0n)
  const sol = { ...coin('Solana', 0n), keep: 50n, gas: 100n }
  const usdc = coin('Solana', 11000n, 'USDC')
  const donor = coin('Ethereum', 120n)
  const quote = async (a: Asset, b: Asset, n: bigint) => {
    if (a === donor && b !== sol) return null
    return { ...(await rate(a, b, n)), reserve: a === usdc ? 7n : 10n }
  }
  const [plan] = await search([target, sol, usdc, donor], quote, 10n, false)
  assert.deepEqual(
    plan.steps.map(s => s.kind),
    ['gas', 'swap']
  )
  assert.equal(plan.steps[0].output, 58n)
  donor.balance = 67n
  assert.deepEqual(
    await search([target, sol, usdc, donor], quote, 10n, false),
    []
  )
})

test('fee history only ranks real offers, never displaces the invoice or triggers a top-up', async () => {
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 4 }
  const fee = { ...coin('BSC', 0n), decimals: 4, spare: 0n }
  const donor = { ...coin('Solana', 13000n), decimals: 4, gas: 1n }
  const calls: bigint[] = []
  const pay = () =>
    search(
      [target, fee, donor],
      async (a, b, n) => {
        if (b === target) return rate(a, b, n)
        calls.push(n)
        return rate(a, b, n - (n === 500n ? 20n : n <= 1600n ? 30n : 150n))
      },
      30n,
      false
    )
  assert.equal((await pay())[0].steps[0].input, 500n)
  fee.spare = 1000n
  const [active] = await pay()
  assert.ok(active.steps[0].input >= 1500n && active.steps[0].input < 1600n)
  donor.balance = 10600n
  assert.equal((await pay())[0].steps[0].input, 500n)
  fee.balance = 30n
  calls.length = 0
  assert.deepEqual(
    (await pay())[0].steps.map(s => s.kind),
    ['swap']
  )
  assert.equal(calls.length, 0)
})
test('a very tight invoice can use a two-cent top-up with a real quote', async () => {
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 4 }
  const fee = { ...coin('BSC', 0n), decimals: 4 }
  const donor = { ...coin('Solana', 10300n), decimals: 4, gas: 5n }
  const [plan] = await search([target, fee, donor], rate, 30n, false)
  assert.equal(plan.steps[0].input, 200n)
  assert.ok(plan.steps[1].output >= 10050n)
})
test('a mid-sized bridge fallback fits when micro quotes fail and $1 would crowd out payment', async () => {
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 4 }
  const fee = { ...coin('BSC', 0n), decimals: 4 }
  const donor = { ...coin('Solana', 14500n), decimals: 4, gas: 50n }
  for (const deep of [false, true]) {
    let calls = 0
    const [plan] = await search(
      [target, fee, donor],
      async (a, b, n) => {
        calls++
        if (b === fee && n < 3000n) return null
        return rate(a, b, b === fee ? n - 2500n : n - 10n)
      },
      30n,
      deep
    )
    assert.equal(plan.steps[0].input, 3000n)
    assert.ok(plan.steps[1].output >= 10050n)
    assert.equal(expensiveGas(plan.steps[0], [donor]), true)
    assert.equal(expensiveGas(plan.steps[1], [donor]), false)
    assert.equal(topUpCost(plan.steps[0], []), null)
    assert.ok(calls <= (deep ? 30 : 8))
  }
})

test('failed gas comparisons cannot starve the payment quote in quick search', async () => {
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 4 }
  const fee = { ...coin('BSC', 0n), decimals: 4 }
  const donors = ['Solana', 'Base'].map(chain => ({
    ...coin(chain as Asset['chain'], 14500n),
    decimals: 4,
    gas: 40n,
  }))
  let calls = 0
  const [p] = await search(
    [target, fee, ...donors],
    async (a, b, n) => {
      calls++
      if (b === fee && n < 3000n) return null
      return rate(a, b, n)
    },
    30n,
    false
  )
  assert.equal(p.steps.at(-1)!.to, target)
  assert.ok(calls <= 8)
})

test('a small top-up can lose over a quarter but less than one cent', () => {
  const from = { ...coin('Solana', 10000n), decimals: 4 }
  const to = { ...coin('BSC', 0n), decimals: 4 }
  const step = {
    kind: 'gas' as const,
    from,
    to,
    provider: 'test',
    input: 200n,
    output: 125n,
    reserve: 100n,
    networkFee: 1n,
  }
  assert.equal(expensiveGas(step, [from, to]), false)
  assert.equal(expensiveGas({ ...step, networkFee: 60n }, [from, to]), true)
})

test('size gas around a buffered invoice with a bridge minimum and fixed fees', async () => {
  // Independent inverse of the two synthetic quotes, in millionths of a dollar.
  const ceil = (n: bigint, d: bigint) => (n + d - 1n) / d
  const buffered = (n: bigint) => ceil(n * 10050n, 10000n)
  const price = (need: bigint, flat: bigint, bps: bigint) =>
    flat + ceil(need * 10000n, 10000n - bps)
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 6 }
  const fee = { ...coin('BSC', 0n), decimals: 6 }
  const keep = 54000n
  const reserve = 300n
  const amount = 7000001n
  const payment = price(buffered(amount), 11000n, 15n)
  const bridges = [
    [0n, 0n, 150n],
    [19000n, 1800n, 200n],
    [52000n, 2800n, 50n],
    [100000n, 21000n, 10n],
    [250000n, 235000n, 2n],
    [600000n, 55000n, 120n],
    [1000000n, 30000n, 20n],
  ]
  const needs = [
    3350n,
    9900n,
    11000n,
    34700n,
    48500n,
    49900n,
    51000n,
    65000n,
    130000n,
    310000n,
    990000n,
    1100000n,
  ]
  const margins = [
    -10n,
    1000n,
    12000n,
    30000n,
    63000n,
    150000n,
    350000n,
    650000n,
    1100000n,
    5000000n,
  ]
  for (const [minimum, flat, bps] of bridges) {
    for (const sendGas of needs) {
      const fuel = price(buffered(sendGas), flat, bps)
      const required =
        (fuel > minimum ? fuel : minimum) + payment + 2n * reserve + keep
      for (const margin of margins) {
        const sol = {
          ...coin('Solana', required + margin),
          decimals: 6,
          keep,
          gas: 150000n,
        }
        for (const deep of [false, true]) {
          const quotes = new Map<string, bigint>()
          const sources: Asset[] = []
          const plans = await planPayment({
            assets: [target, fee, sol],
            deep,
            target,
            amount,
            sendGas,
            bps: 50,
            signal: new AbortController().signal,
            quote: async (from, to, input) => {
              sources.push(from)
              const gas = to === fee
              const id = [to.ticker, input].join('/')
              const output = gas
                ? ((input - flat) * (10000n - bps)) / 10000n
                : ((input - 11000n) * 9985n) / 10000n
              quotes.set(id, output)
              if ((gas && input < minimum) || output <= 0n) return null
              return { output, provider: 'fixture', reserve }
            },
          })
          const context = [minimum, sendGas, margin, deep].join('/')
          assert.equal(sources.length, quotes.size, context)
          assert.ok(
            sources.every(a => a === sol),
            context
          )
          assert.ok(quotes.size <= (deep ? 30 : 8), context)
          assert.equal(plans.length > 0, margin >= 0n, context)
          for (const { steps } of plans) {
            assert.deepEqual(
              steps.map(s => s.kind),
              ['gas', 'swap']
            )
            assert.ok(steps[0].output >= buffered(sendGas))
            assert.ok(steps[1].output >= buffered(amount))
            let remaining = sol.balance
            for (const step of steps) {
              assert.equal(
                quotes.get([step.to.ticker, step.input].join('/')),
                step.output
              )
              remaining -= step.input + stepReserve(step)
              assert.ok(remaining >= keep)
            }
          }
        }
      }
    }
  }
})

test('a resized token top-up still needs both source fees at the new rate', async () => {
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 6 }
  const fee = { ...coin('BSC', 0n), decimals: 6 }
  const token = { ...coin('Solana', 7200000n, 'USDC'), decimals: 6 }
  const sol = {
    ...coin('Solana', 54600n),
    keep: 54000n,
    decimals: 6,
    excluded: true,
  }
  for (const deep of [false, true]) {
    const plan = () =>
      planPayment({
        assets: [target, fee, token, sol],
        deep,
        target,
        amount: 7000001n,
        sendGas: 3350n,
        bps: 50,
        signal: new AbortController().signal,
        quote: async (from, to, input) => {
          if (from !== token) return null
          if (to === fee && input < 120000n) return null
          const reserve = to === fee && input < 300000n ? 301n : 300n
          return { output: input, reserve, provider: 'fixture' }
        },
      })
    sol.balance = 54600n
    assert.deepEqual(await plan(), [])
    sol.balance++
    const [found] = await plan()
    assert.deepEqual(
      found.steps.map(s => s.input),
      [164998n, 7035002n]
    )
    assert.equal(found.gas.find(row => row.coin === sol)?.remaining, sol.keep)
  }
})

test('a single gas quote can cover a local token swap and the final send', async () => {
  // Millionths of a dollar. The bridge charges 0.015 per crossing. The local
  // swap and send together need 0.149 plus a 0.5% buffer.
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 6 }
  const fee = { ...coin('BSC', 0n), decimals: 6 }
  const token = { ...coin('BSC', 7100000n, 'USDC'), decimals: 6 }
  const sol = { ...coin('Solana', 0n), keep: 54000n, decimals: 6 }
  for (const deep of [false, true]) {
    const search = async (
      minimum: bigint,
      maximum: bigint,
      combinedFee = 300n
    ) => {
      const quotes = new Set<string>()
      let calls = 0
      const plans = await planPayment({
        assets: [target, fee, token, sol],
        target,
        amount: 7000001n,
        sendGas: 39000n,
        deep,
        bps: 50,
        signal: new AbortController().signal,
        quote: async (from, to, input) => {
          const id = [from.ticker, to.ticker, input].join('/')
          calls++
          quotes.add(id)
          if (from === token && to === target)
            return { output: input, provider: 'local', reserve: 110000n }
          if (from !== sol || to !== fee || input < minimum || input > maximum)
            return null
          return {
            output: input - 15000n,
            provider: 'bridge',
            reserve: input > 150000n ? combinedFee : 300n,
          }
        },
      })
      assert.equal(calls, quotes.size)
      assert.ok(calls <= (deep ? 30 : 8))
      return plans[0]
    }
    sol.balance = 219045n
    const exact = await search(100000n, 164745n)
    assert.deepEqual(
      exact.steps.map(s => s.input),
      [164745n, 7035002n]
    )
    assert.equal(exact.gas.find(g => g.coin === sol)?.remaining, sol.keep)
    assert.equal(exact.gas.find(g => g.coin === fee)?.remaining, 745n)
    sol.balance--
    assert.equal(await search(100000n, 164745n), undefined)

    // If both individual quotes exist, never give up that route for an
    // unavailable combined quote or a higher source reserve.
    sol.balance = 250000n
    const split = await search(16000n, 150000n)
    const higher = await search(16000n, 185000n, 601n)
    const single = await search(16000n, 185000n)
    for (const plan of [split, higher])
      assert.deepEqual(
        plan.steps.map(s => s.kind),
        ['gas', 'gas', 'swap']
      )
    assert.deepEqual(
      single.steps.map(s => s.kind),
      ['gas', 'swap']
    )
    assert.ok(single.cost < split.cost)
    assert.ok(
      single.steps[0].input <= split.steps[0].input + split.steps[1].input
    )
    assert.ok(single.steps[0].output >= 149745n)
  }
})

test('a large bridge fallback can shrink only with a fresh affordable quote', async () => {
  for (const held of [0n, 7000001n]) {
    const target = { ...coin('BSC', held, 'USDT'), decimals: 6 }
    const fee = { ...coin('BSC', 0n), decimals: 6 }
    const sol = { ...coin('Solana', 13000000n), decimals: 6, keep: 54000n }
    for (const retry of ['ok', 'rejected', 'short', 'higher-fee', 'expired']) {
      const calls: bigint[] = []
      const [plan] = await planPayment({
        assets: [target, fee, sol],
        target,
        amount: 7000001n,
        sendGas: 990000n,
        bps: 50,
        signal: new AbortController().signal,
        quote: async (from, to, input) => {
          const gas = to === fee
          if (gas) calls.push(input)
          const smaller = gas && calls.length === 3
          if ((gas && input < 1000000n) || (smaller && retry === 'rejected'))
            return null
          return {
            output:
              smaller && retry === 'short'
                ? 994949n
                : gas
                  ? input - 30000n - input / 500n
                  : input,
            reserve: smaller && retry === 'higher-fee' ? 301n : 300n,
            provider: 'bridge',
            quote: {
              requestedAmount: input,
              expiresAt:
                smaller && retry === 'expired' ? 0 : Date.now() + 60000,
            } as Step['quote'],
          }
        },
      })
      assert.deepEqual(calls.slice(0, 2), [994950n, 3979800n])
      assert.equal(calls.length, 3)
      assert.ok(calls[2] >= 1000000n && calls[2] < 1050000n)
      assert.equal(plan.steps[0].input, retry === 'ok' ? calls[2] : calls[1])
      assert.ok(plan.steps[0].output >= 994950n)
      assert.equal(plan.steps.length, held ? 1 : 2)
      assert.ok(hasCurrentQuotes(plan.steps))
    }
  }
})

test('mixed portfolios cover each debit before credit and reconcile the displayed reserves', async () => {
  // Fixed seed and integer units keep failures reproducible. The ledger below
  // applies steps in order, independently of the planner's balance calculation.
  let seed = 1212101
  const pick = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * limit)
  }
  const chains = ['BSC', 'Solana', 'Ethereum', 'Base', 'Avalanche'] as const
  const seen = new Set<Step['kind']>()
  for (let i = 0; i < 1024; i++) {
    const context = 'case ' + i
    const assets: Asset[] = []
    for (const chain of chains.slice(0, 2 + pick(4))) {
      for (const id of [undefined, 'USDC', 'XYZ'].slice(0, 1 + pick(3))) {
        const balance = BigInt(pick(4) ? pick(17500) : pick(30))
        assets.push({
          ...coin(chain, balance, id),
          decimals: 3,
          keep: !id && chain === 'Solana' ? 60n : 0n,
          gas: BigInt(1 + pick(100)),
          gasPrice: chain === 'BSC' ? 1n : undefined,
          excluded: pick(11) === 0,
        })
      }
    }
    const target = assets[pick(assets.length)]
    const native = (a: Asset) => assets.find(b => !b.id && b.chain === a.chain)!
    const fee = native(target)
    const amount = BigInt(1 + pick(21100))
    const sendGas = pick(10) ? (fee.keep ?? 0n) + BigInt(1 + pick(111)) : 0n
    const deep = !!pick(2)
    const bps = [20, 50, 100][pick(3)]
    const id = (a: Asset, b: Asset, n: bigint) =>
      [assets.indexOf(a), assets.indexOf(b), n].join('/')
    const quotes = new Map<string, { output: bigint; reserve: bigint } | null>()
    let calls = 0
    const plans = await planPayment({
      assets,
      target,
      amount,
      sendGas,
      bps,
      deep,
      signal: new AbortController().signal,
      quote: async (from, to, input) => {
        const output = input - BigInt(pick(30))
        const reserve = BigInt(1 + pick(220))
        const result = pick(10) && output > 0n ? { output, reserve } : null
        calls++
        quotes.set(id(from, to, input), result)
        return result && { ...result, provider: 'fixture' }
      },
    })
    assert.equal(quotes.size, calls, context)
    assert.ok(calls <= (deep ? 30 : 8), context)
    for (const { steps, gas } of plans) {
      const balances = new Map(assets.map(a => [a, a.balance]))
      const add = (a: Asset, n: bigint) => balances.set(a, balances.get(a)! + n)
      for (const step of steps) {
        const { from, to, input, output, kind } = step
        const fuel = native(from)
        seen.add(kind)
        assert.ok(!from.excluded && input > 0n && output > 0n, context)
        assert.deepEqual(
          quotes.get(id(from, to, input)),
          { output, reserve: step.reserve },
          context
        )
        add(from, -input)
        add(fuel, -stepReserve(step))
        assert.ok(balances.get(from)! >= 0n, context)
        assert.ok(balances.get(fuel)! >= (fuel.keep ?? 0n), context)
        add(to, output)
      }
      const need = amount + (target === fee ? sendGas : 0n) - target.balance
      const extra = need > 0n ? (need * BigInt(bps) + 9999n) / 10000n : 0n
      assert.ok(balances.get(fee)! >= sendGas, context)
      assert.ok(
        balances.get(target)! >=
          amount + extra + (target === fee ? sendGas : 0n),
        context
      )
      if (sendGas) {
        add(target, -amount)
        add(fee, (fee.keep ?? 0n) - sendGas)
      }
      for (const row of gas)
        assert.equal(row.remaining, balances.get(row.coin), context)
    }
  }
  assert.deepEqual(seen, new Set(['gas', 'via', 'swap']))
})

test('extended search leaves enough SOL to swap both tokens before spending native funds', async () => {
  const source = (balance: bigint, id?: string) => ({
    ...coin('Solana', balance, id),
    decimals: 6,
    gas: 182400n,
    keep: id ? 0n : 54000n,
  })
  const sol = source(4000000n)
  const usdc = source(2000000n, 'USDC')
  const usdt = source(2000000n, 'USDT')
  const target = { ...coin('BSC', 0n, 'USDT'), decimals: 6 }
  const fee = { ...coin('BSC', 0n), decimals: 6 }
  const assets = [target, fee, sol, usdt, usdc]
  let calls = 0
  const run = (deep: boolean) =>
    planPayment({
      target,
      assets,
      amount: 7000001n,
      sendGas: 3400n,
      bps: 100,
      deep,
      signal: new AbortController().signal,
      quote: async (a, b, n) => {
        calls++
        if (b !== fee && b !== target) return null
        // The fee can change after resizing the native input.
        return {
          provider: 'fixture',
          output: (n * (b === fee ? 970n : 998n)) / 1000n,
          reserve: a.id ? 182400n : 300n + (n % 500n),
          networkFee: 300n,
        }
      },
    })
  assert.deepEqual(await run(false), [])
  assert.ok(calls <= 8)
  calls = 0
  const plans = await run(true)
  assert.ok(plans.length && calls <= 30)
  for (const { steps, gas } of plans) {
    const [topup, ...swaps] = steps
    assert.equal(topup.kind, 'gas')
    assert.equal(topup.to, fee)
    assert.ok(topup.output >= 3434n)
    assert.deepEqual(
      new Set(swaps.map(s => s.from)),
      new Set([usdc, usdt, sol])
    )
    assert.equal(swaps.at(-1)?.from, sol)
    assert.ok(swaps.reduce((n, s) => n + s.output, 0n) >= 7070002n)
    const remaining = steps.reduce(
      (n, s) => n - stepReserve(s) - (s.from === sol ? s.input : 0n),
      sol.balance
    )
    assert.ok(remaining >= sol.keep)
    assert.equal(gas.find(row => row.coin === sol)?.remaining, remaining)
  }
  usdc.excluded = true
  assert.deepEqual(await run(true), [])
})
