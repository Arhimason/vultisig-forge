// Standalone, offline comparison. Run from Forge with Node 24 and Git.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const file = 'core/ui/vault/swap/magic/plan.ts'
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' })

// The planner has only type imports. Replay its hunks in isolation, including
// any later patches touching it, without a checkout or SDK installation.
async function planner(tag) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-split-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    const names = tag
      ? git('ls-tree', '--name-only', tag + ':patches').split('\n')
      : readdirSync(join(root, 'patches'))
    for (const name of names.filter(n => n.endsWith('.patch')).sort()) {
      const path = 'patches/' + name
      const input = tag
        ? git('show', tag + ':' + path)
        : readFileSync(join(root, path), 'utf8')
      if (input.includes('diff --git a/' + file + ' '))
        execFileSync('git', ['apply', '--include=' + file], { cwd: dir, input })
    }
    return (await import(pathToFileURL(join(dir, file)).href)).planPayment
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const released = await planner('v1.0.81-forge.8')
const current = await planner()
// Each unit costs $1. All balances and reserves use six decimal places.
const unit = 1000000n
const ceil = (n, d) => (n + d - 1n) / d
const net = (n, loss) => (n * (unit - loss)) / unit
const coin = (chain, balance, id, gas) => ({
  chain,
  balance,
  id,
  ticker: id ?? chain,
  gas,
  address: 'fixture',
  price: 1,
  decimals: 6,
})

async function compare(variable, runs) {
  let state = 921147
  const rand = n => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state * n) / 2 ** 32)
  }
  const stats = {
    runs,
    before: 0,
    after: 0,
    gained: 0,
    lost: 0,
    cheaper: 0,
    dearer: 0,
    maxIncreaseUsd: 0,
  }
  const minimums = [0, 10000, 15000, 28000, 46000, 84000]
  if (variable) minimums.push(97000, 105000, 145000, 250000, 305000, 750000)
  for (let i = 0; i < runs; i++) {
    const seed = state
    const sendGas = BigInt(2200 + rand(12000))
    const target = coin('BSC', 0n, 'USDT', 5200n)
    const fee = coin('BSC', 0n, undefined, 5200n)
    const count = 1 + rand(2)
    const amount = 7000001n
    const bps = [20, 50, 100][rand(3)]
    const need = amount + ceil(amount * BigInt(bps), 10000n)
    const minimum = BigInt(minimums[rand(minimums.length)])
    const spread = BigInt(1000 + rand(9500))
    const rent = 182400n
    const keep = 54000n
    const tokens = Array.from({ length: count }, (_, j) => {
      const balance = BigInt(
        count === 1 ? 1500000 + rand(4000000) : 1750000 + rand(950000)
      )
      const ids = variable
        ? [rand(3) ? 'USDC' : 'XYZ', rand(3) ? 'USDT' : 'ABC']
        : ['USDC', 'USDT']
      return coin('Solana', balance, ids[j], rent)
    })
    const rest = tokens.reduce((n, t) => n - net(t.balance, spread), need)
    const extra =
      (minimum > 20000n ? 100000n : 20000n) +
      BigInt(rand(variable ? 1600000 : 860000))
    const balance =
      ceil(rest * unit, unit - spread) +
      keep +
      rent * BigInt(count) +
      600n +
      extra
    const sol = { ...coin('Solana', balance, undefined, rent), keep }
    const assets = [target, fee, sol, ...tokens]
    async function run(plan) {
      const requests = []
      const plans = await plan({
        assets,
        target,
        amount,
        sendGas,
        bps,
        deep: true,
        signal: new AbortController().signal,
        quote: async (a, b, n) => {
          requests.push(n)
          if (b !== target && (b !== fee || n < minimum)) return null
          // Vary by input, never by the order in which the planner asks.
          const key =
            Number(n % 2147483647n) +
            seed +
            assets.indexOf(a) * 1777 +
            assets.indexOf(b) * 1131
          const code = variable ? Math.imul(key, 0x45d9f3b) >>> 0 : 0
          if (variable && code % 37 === 0) return null
          return {
            provider: 'fixture',
            output: net(n, (b === fee ? 30000n : spread) + BigInt(code % 6000)),
            reserve: (a.id ? rent : 300n) + BigInt(code % 700),
            networkFee: 300n,
          }
        },
      })
      // The planner treats thrown quote errors as unavailable offers.
      assert.ok(requests.length <= 30 && requests.every(n => n > 0n))
      for (const { steps, cost } of plans) {
        assert.ok(Number.isFinite(cost))
        const funds = new Map(assets.map(a => [a, a.balance]))
        for (const s of steps) {
          funds.set(s.from, funds.get(s.from) - s.input)
          funds.set(sol, funds.get(sol) - s.reserve)
          assert.ok(funds.get(s.from) >= 0n && funds.get(sol) >= keep)
          funds.set(s.to, funds.get(s.to) + s.output)
        }
        assert.ok(funds.get(target) >= need && funds.get(fee) >= sendGas)
      }
      return plans[0]
    }
    const before = await run(released)
    const after = await run(current)
    if (before) stats.before++
    if (after) stats.after++
    if (after && !before) stats.gained++
    if (before && !after) stats.lost++
    if (before && after) {
      const change = Math.round((after.cost - before.cost) * Number(unit))
      if (change > 0) stats.dearer++
      if (change < 0) stats.cheaper++
      stats.maxIncreaseUsd = Math.max(
        stats.maxIncreaseUsd,
        change / Number(unit)
      )
    }
  }
  return stats
}

console.table({
  fixed: await compare(false, 5500),
  variable: await compare(true, 20000),
})
