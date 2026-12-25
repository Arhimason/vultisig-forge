// Run in the temporary checkout against the same total used by both home headers.
import assert from 'node:assert/strict'
import test from 'node:test'
import { getHomeBalanceQuery } from './core/ui/defi/home/getHomeBalanceQuery.ts'

const settled = {
  isPending: false,
  isUpdating: false,
  isIncomplete: false,
  error: null,
}
const wallet = { ...settled, data: 23 }
const defi = { ...settled, data: 13 }
const sources = { wallet, defi, walletHeldDefiFiat: 4 }

test('separate totals retain the full receipt value on each tab', () => {
  for (const tab of ['wallet', 'defi'] as const) {
    const query = getHomeBalanceQuery({ ...sources, display: 'separate', tab })
    assert.deepEqual(query, sources[tab])
  }
})

test('both combined totals count a wallet-held receipt only once', () => {
  for (const tab of ['wallet', 'defi'] as const) {
    const query = getHomeBalanceQuery({ ...sources, display: 'combined', tab })
    assert.deepEqual(query, { ...settled, data: 32 })
  }
})

test('a pending DeFi read keeps the wallet subtotal marked as updating', () => {
  const query = getHomeBalanceQuery({
    ...sources,
    tab: 'wallet',
    display: 'combined',
    defi: { ...defi, data: undefined, isPending: true, isUpdating: true },
  })
  assert.deepEqual(query, { ...wallet, isUpdating: true })
})

test('a failed DeFi read marks the wallet subtotal as incomplete', () => {
  const query = getHomeBalanceQuery({
    ...sources,
    tab: 'wallet',
    display: 'combined',
    defi: { ...defi, data: undefined, error: new Error('offline') },
  })
  assert.deepEqual(query, { ...wallet, isIncomplete: true })
})
