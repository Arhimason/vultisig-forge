// Exercise the packaged extension on an ephemeral, offline Chromium profile.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium, expect as match } from '@playwright/test'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { getRecordKeys } from '@vultisig/lib-utils/record/getRecordKeys'
import { encodeAbiParameters, parseAbiParameters, toHex } from 'viem'
import { createSeededVault } from './clients/extension/tests/e2e/helpers/seeded-vault.ts'

const expect = match.configure({ timeout: 20000 })
const dir = resolve(process.argv[2] || 'clients/extension/dist')
process.env.TMPDIR = '/tmp'
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'en-US',
  reducedMotion: 'reduce',
  args: [
    '--disable-extensions-except=' + dir,
    '--load-extension=' + dir,
    '--no-first-run',
    '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
  viewport: { width: 420, height: 760 },
})
const page = await context.newPage()
page.setDefaultTimeout(20000)
const errors: string[] = []
page.on('pageerror', error => errors.push(error.message))
const id = (value: string) => page.getByTestId(value)
const label = (value: string) => page.getByText(value, { exact: true })
const tab = (value: 'Wallet' | 'Earn') =>
  id('bottom-navigation-tabs').getByText(value, { exact: true }).click()
const balance = (amount: number) =>
  expect(id('balance-value')).toHaveText('$' + amount.toFixed(2))

// $23 spendable TRX + $11 frozen + $2 ready to claim + $7 Circle USDC.
const circleAddress = '0x0000000000000000000000000000000000000002'
const usdc = toHex(7_000_000n, { size: 32 })
const multicall = encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [
  [[true, usdc]],
])

const future = 'v65535.0.0-forge.10'
const reads = new Set<string>()
const prices = new Set<string>()
const resetReads = () => {
  reads.clear()
  prices.clear()
}
await context.route(/^https?:/, route => {
  const request = route.request()
  const url = new URL(request.url())
  const path = url.pathname
  const send = (json: unknown) => route.fulfill({ json })
  if (
    url.href ===
    'https://api.github.com/repos/Arhimason/vultisig-forge/releases/latest'
  )
    return send({ tag_name: future, html_url: 'https://example.invalid' })
  if (path.endsWith('/simple/price')) {
    const ids = (url.searchParams.get('ids') || '').split(',')
    ids.forEach(asset => prices.add(asset))
    return send(Object.fromEntries(ids.map(asset => [asset, { usd: 1 }])))
  }
  if (path.endsWith('/wallet/getaccount')) {
    // Normal wallet balance also needs this endpoint.
    return send({
      balance: 23_000_000,
      frozenV2: [{ amount: 11_000_000, type: 'ENERGY' }],
      unfrozenV2: [{ unfreeze_amount: 2_000_000, unfreeze_expire_time: 1 }],
    })
  }
  if (path.endsWith('/wallet/getaccountresource')) {
    reads.add('resources')
    return send({ freeNetLimit: 700, EnergyLimit: 5000 })
  }
  if (path.endsWith('/circle/wallet')) {
    reads.add('circle')
    return send([{ id: 'fixture', address: circleAddress }])
  }
  if (/\/eth\/?$/.test(path) && request.method() === 'POST') {
    const payload = request.postDataJSON()
    const reply = ({ id, method, params }: typeof payload) => {
      const data = params?.[0]?.data || ''
      if (method === 'eth_call' && data.includes(circleAddress.slice(2))) {
        reads.add('circle-usdc')
        return {
          jsonrpc: '2.0',
          id,
          result: data.startsWith('0x82ad56cb') ? multicall : usdc,
        }
      }
      return {
        jsonrpc: '2.0',
        id,
        result: method === 'eth_chainId' ? '0x1' : '0x0',
      }
    }
    return send(Array.isArray(payload) ? payload.map(reply) : reply(payload))
  }
  // Upstream can query other chains when Earn or the combined total is active.
  if (path.includes('/delegations/')) {
    reads.add('delegations')
    return send({ delegation_responses: [] })
  }
  if (path.includes('/staking/nominator/')) {
    reads.add('ton')
    return send({ pools: [] })
  }
  if (path.endsWith('/solana/') && request.method() === 'POST') {
    const { id, method } = request.postDataJSON()
    if (method === 'getProgramAccounts') {
      reads.add('solana-stake')
      return send({ id, jsonrpc: '2.0', result: [] })
    }
    if (method === 'getBalance')
      return send({
        id,
        jsonrpc: '2.0',
        result: { context: { slot: 1 }, value: 0 },
      })
    if (method === 'getTokenAccountsByOwner')
      return send({
        id,
        jsonrpc: '2.0',
        result: { context: { slot: 1 }, value: [] },
      })
  }
  if (path.includes('/qbtc/v1/')) reads.add('qbtc')
  return route.abort()
})

// Stop at the name form. No server registration, signing or submission.
async function checkSetup(secure: boolean) {
  await id('new-vault-create').click()
  const picker = id('device-count-picker')
  await expect(picker).toHaveAttribute('data-selection-index', '0')
  if (secure) {
    await expect(picker).toHaveAttribute('data-selection-ready', 'true')
    const canvas = picker.locator('canvas')
    const box = await canvas.boundingBox()
    assert.ok(box)
    await canvas.click({ position: { x: box.width / 3, y: box.height * 0.4 } })
    await expect(picker).toHaveAttribute('data-selection-index', '1')
  }
  const start = page.getByRole('button', { name: /get started/i })
  await start.click()
  await expect(id('vault-setup-overview-content')).toContainText(
    secure ? 'Secure Vault' : 'Fast Vault'
  )
  await start.click()
  await expect(id('vault-name-input')).toBeVisible()
  await expect(label('Add Referral')).toHaveCount(0)
}

try {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: 20000 }))
  const url = new URL('index.html', worker.url()).href
  await page.goto(url)
  const reloadHome = async () => {
    await page.evaluate(() => chrome.storage.local.remove('persistedView'))
    resetReads()
    await page.reload()
  }
  await checkSetup(false)
  await reloadHome()
  await checkSetup(true)
  console.log('Fast and Secure Vault forms open without a referral prompt')

  const { vault, vaultId } = await createSeededVault({ name: 'Forge home' })
  const addresses = {
    Tron: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    Bitcoin: '1BitcoinEaterAddressDontSendf59kuE',
    Ethereum: '0x0000000000000000000000000000000000000001',
    THORChain: 'thor1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq4yeyjz',
    Solana: '11111111111111111111111111111111',
  }
  const coins = getRecordKeys(addresses).map(chain => ({
    ...chainFeeCoin[chain],
    address: addresses[chain],
    isNativeToken: true,
  }))
  const version = await page.evaluate(
    () => chrome.runtime.getManifest().version
  )
  const seed = async (overrides: Record<string, unknown> = {}) => {
    await page.evaluate(data => chrome.storage.local.set(data), {
      currentVaultId: vaultId,
      hasFinishedOnboarding: true,
      latestInstalledVersion: version,
      latestMigration: 'removeDuplicateCoins',
      vaults: [vault],
      vaultsCoins: { [vaultId]: [coins[0]] },
      homeDisplay: 'separate',
      defiChains: ['Tron'],
      isCircleVisible: false,
      ...overrides,
    })
    await reloadHome()
    await expect(id('vault-action-swap')).toBeVisible()
  }
  await page.addLocatorHandler(label('Not now'), () => label('Not now').click())

  await seed({ isCircleVisible: true })
  await expect(id('forge-update')).toHaveAttribute(
    'href',
    'https://github.com/Arhimason/vultisig-forge/releases/tag/' + future
  )
  await balance(23)
  // Exceed upstream's 2-second idle deadline, even on a busy builder.
  await page.waitForTimeout(2200)
  await expect(id('defi-page')).toHaveCount(0)
  assert.deepEqual([...reads], [])
  assert.deepEqual([...prices], ['tron'])
  await tab('Earn')
  await balance(20)
  await expect(id('DefiChainItem-Panel')).toContainText('$13.00')
  await expect(label('Circle')).toBeVisible()
  for (const source of ['resources', 'circle', 'circle-usdc'])
    assert.ok(reads.has(source), source)
  resetReads()
  await tab('Wallet')
  await balance(23)
  await expect(id('defi-page')).toBeHidden()
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange'))
  )
  await page.waitForTimeout(450)
  assert.deepEqual([...reads], [])
  console.log('Separate totals, first visit to Earn and return to Wallet OK')

  await id('settings-button').click()
  await id('home-display-settings-link').click()
  await label('Wallet + DeFi').click()
  await page.waitForFunction(
    async () =>
      (await chrome.storage.local.get('homeDisplay')).homeDisplay === 'combined'
  )
  await page.evaluate(() =>
    chrome.storage.local.set({
      forgeRelease: {
        time: Date.now(),
        tag: chrome.runtime.getManifest().version_name,
      },
    })
  )
  await reloadHome()
  await balance(43)
  await expect(id('forge-update')).toHaveCount(0)
  console.log('Update link pinned to Forge and current release hidden')
  // The shared header still needs Earn data before the first visit.
  assert.ok(reads.has('circle') && reads.has('resources'))
  await expect(id('defi-page')).toHaveCount(0)
  await tab('Earn')
  await balance(43)
  await id('manage-defi-chains-button').click()
  await label('Circle').click()
  await page.waitForFunction(
    async () =>
      (await chrome.storage.local.get('isCircleVisible')).isCircleVisible ===
      false
  )
  await id('manage-chains-done').click()
  await balance(36)
  await expect(label('Circle')).toHaveCount(0)
  await reloadHome()
  await balance(36)
  await tab('Earn')
  await id('DefiChainItem-Panel').click()
  for (const text of ['Energy', 'Bandwidth', 'Freeze', 'Unfreeze', 'Claim'])
    await expect(label(text).first()).toBeVisible()
  console.log(
    'Combined total $43, Circle off $36, TRON controls including Claim OK'
  )

  const multi = { vaultsCoins: { [vaultId]: coins } }
  await seed({
    ...multi,
    vaults: [{ ...vault, isBackedUp: false, libType: 'KeyImport' }],
  })
  await expect(id('vaultBackup-promo-banner')).toHaveCount(1)
  await expect(id('migrate-promo-banner')).toHaveCount(1)
  await expect(page.locator('[data-testid$="-promo-banner"]')).toHaveCount(2)
  await seed(multi)
  await expect(id('VaultChainItem-Panel')).toHaveCount(coins.length)
  await expect(page.locator('[data-testid$="-promo-banner"]')).toHaveCount(0)
  await id('VaultChainItem-Panel').filter({ hasText: 'Bitcoin' }).click()
  await expect(id('chain-transaction-history-button')).toBeVisible()
  await expect(id('qbtc-claim-banner')).toHaveCount(0)
  assert.ok(!reads.has('qbtc'))
  console.log(
    'Backup and migration kept, five home promos and BTC cross-promotion absent'
  )

  const friendKey = 'friendReferral:' + vaultId
  await seed({ ...multi, [friendKey]: 'fixture' })
  await id('settings-button').click()
  await expect(label('Vault Settings')).toBeVisible()
  for (const text of [
    'Prioritize Vultisig',
    'Blockaid Security Scan',
    'Open as Side Panel',
    'Expand View',
    'Security',
    'Notifications',
    'Language',
    'Currency',
    'Home display',
    'Address Book',
    'Revoke Approvals',
    'Version ' + version,
  ])
    await expect(label(text)).toBeVisible()
  for (const text of [
    '$VULT Discount Tiers',
    'Vultisig Community',
    'Discord',
    'GitHub',
    'Website',
    'Rate the App',
    'Share The App',
    'Support',
    'FAQ',
    'Vultisig Education',
    'Legal',
    'Privacy Policy',
    'Terms of Service',
  ])
    await expect(label(text)).toHaveCount(0)
  await label('Vault Settings').click()
  for (const text of [
    'Details',
    'Rename',
    'Backup Vault Share',
    'Advanced',
    'Delete',
  ])
    await expect(label(text)).toBeVisible()
  await expect(label('Referral Code')).toHaveCount(0)
  assert.equal(
    await page.evaluate(
      async key => (await chrome.storage.local.get(key))[key],
      friendKey
    ),
    'fixture'
  )
  await id('page-header-back').click()
  await label('Version ' + version).click({ clickCount: 3, delay: 70 })
  await expect(id('push-server-url-input')).toBeVisible()
  console.log(
    'Settings B, Vault Settings, stored referral and developer menu OK'
  )
  assert.deepEqual(errors, [])
} finally {
  await context.close()
}
