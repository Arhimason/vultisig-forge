// Isolated Chromium, synthetic invoices and vault. Block all external requests.
import { expect } from '@playwright/test'
import { initWasm } from '@trustwallet/wallet-core'
import { getChainAddress } from '@vultisig/core-chain/publicKey/address/getChainAddress'
import { chromium } from 'playwright'
import { knownTokens } from '@vultisig/core-chain/coin/knownTokens'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { createSeededVault } from './clients/extension/tests/e2e/helpers/seeded-vault.ts'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'

// Keep Chrome's Unix socket below the path length limit on Linux.
process.env.TMPDIR = '/tmp'
const dir = resolve(process.argv[2] || 'clients/extension/dist')
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'en-US',
  args: [
    '--disable-extensions-except=' + dir,
    '--load-extension=' + dir,
    '--no-first-run',
  ],
  viewport: { width: 1220, height: 760 },
})
const page = await context.newPage()
const errors: string[] = []
page.on('pageerror', e => errors.push(e.message))
page.setDefaultTimeout(30000)
try {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: 15000 }))
  const url = new URL('index.html', worker.url()).href
  await context.route(/^https?:/, route => route.abort())
  await page.goto(url)
  await page.waitForFunction(() => document.body.innerText.trim().length > 5)
  const version = await page.evaluate(
    () => chrome.runtime.getManifest().version
  )
  console.log('Manifest', version, 'service worker and welcome screen loaded')
  const { vault, vaultId } = await createSeededVault({ name: 'Forge QA' })
  const address = getChainAddress({
    chain: chainFeeCoin.BSC.chain,
    walletCore: await initWasm(),
    hexChainCode: vault.hexChainCode,
    publicKeys: vault.publicKeys,
  })

  const token = knownTokens.BSC.find(c => c.ticker === 'USDT')!
  const coins = [{ ...chainFeeCoin.Ethereum, address, isNativeToken: true }]
  await worker.evaluate(data => chrome.storage.local.set(data), {
    currentVaultId: vaultId,
    hasFinishedOnboarding: true,
    latestInstalledVersion: version,
    latestMigration: 'removeDuplicateCoins',
    vaults: [vault],
    vaultsCoins: { [vaultId]: coins },
  })
  await page.addLocatorHandler(
    page.getByText('Not now', { exact: true }),
    async () => {
      await page.getByText('Not now', { exact: true }).click()
    }
  )
  await page.reload()
  await page.getByTestId('settings-button').click()
  const toggle = page.getByText('Magic on payment pages', { exact: true })
  await toggle.waitFor()
  const setting = page.getByTestId('magic-enable-assets')
  await expect(setting).toContainText(
    'Automatically enable networks and assets for Magic'
  )
  const autoEnable = setting.getByRole('switch')
  await expect(autoEnable).toHaveAttribute('aria-checked', 'true')
  const setAutoEnable = async (value: boolean) => {
    await setting.click()
    await expect(autoEnable).toHaveAttribute('aria-checked', String(value))
    assert.equal(
      await worker.evaluate(
        async () =>
          (await chrome.storage.local.get('magicEnableAssets'))
            .magicEnableAssets
      ),
      value
    )
  }
  await setAutoEnable(false)
  // The extension restores the current settings view across a reload.
  await page.reload()
  await setting.waitFor()
  await expect(autoEnable).toHaveAttribute('aria-checked', 'false')
  const recipient = '0x74aab10000000000000000000000000000000001'
  const tab = await context.newPage()
  const cdp = await context.newCDPSession(tab)
  const button = tab.locator('[data-vultisig-magic]')
  const label = async (text: string) => {
    for (let i = 0; i < 40; i++) {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree')
      if (
        nodes.some(
          n => n.role?.value === 'button' && n.name?.value?.includes(text)
        )
      )
        return
      await tab.waitForTimeout(100)
    }
    throw Error('Missing button label: ' + text)
  }
  // Inspect the closed shadow button through Chromium's accessibility tree.
  const appearance = async (name: string) => {
    await label(name)
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    const target = nodes.find(
      n => n.role?.value === 'button' && n.name?.value === name
    )
    assert.ok(target?.backendDOMNodeId)
    const { object } = await cdp.send('DOM.resolveNode', {
      backendNodeId: target.backendDOMNodeId,
    })
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `function() {
        const icon = getComputedStyle(this, '::before')
        return [this.disabled, icon.animationName, icon.content, getComputedStyle(this).backgroundColor]
      }`,
      returnByValue: true,
    })
    await cdp.send('Runtime.releaseObject', { objectId: object.objectId! })
    if (name === 'Check details in Magic') {
      assert.match(result.value[2], /⚠/)
      assert.equal(result.value[3], 'rgb(133, 73, 7)')
    }
    return result.value.slice(0, 2)
  }
  await tab.route('https://invoice.test/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main>Checkout</main>',
    })
  )
  await tab.goto('https://invoice.test/pay')
  // Let the initial scan end before a client-side navigation renders the bill.
  await tab.waitForTimeout(900)
  assert.equal(await button.count(), 0)
  const delay = await tab.evaluate(async recipient => {
    const main = document.querySelector('main')!
    const start = performance.now()
    const detected = new Promise<number>(resolve => {
      const observer = new MutationObserver(() => {
        if (main.querySelector('[data-vultisig-magic]')) {
          observer.disconnect()
          resolve(performance.now() - start)
        }
      })
      observer.observe(main, { childList: true, subtree: true })
      setTimeout(() => resolve(-1), 6000)
    })
    main.innerHTML = `<section>Choose 5 USDT on Polygon</section>
      <section id="card"><h2>Send 3 USDT</h2><span>28:35 left</span>
      <p id="address">BNB Smart Chain (BEP20). Address: ${recipient}.
      Send exactly 3 USDT on BSC. Do not send this invoice on Polygon.</p>
      <label>Transaction reference, if confirmation is delayed<input></label>
      <strong id="state">Waiting for payment</strong></section>
      <section>History: 6 USDT Paid, 10 USDT Expired</section>`
    return detected
  }, recipient)
  assert.ok(delay > 0, 'Missing Magic button after client-side navigation')
  console.log(
    'Late invoice detected without reload in',
    Math.round(delay),
    'ms'
  )
  await button.waitFor()
  await label('Pay with Magic')
  assert.equal(await tab.locator('#address + [data-vultisig-magic]').count(), 1)
  assert.ok((await button.boundingBox())!.height >= 50)
  await page.bringToFront()
  await toggle.click()
  await button.waitFor({ state: 'detached' })
  assert.equal(
    (await worker.evaluate(() => chrome.storage.local.get('magicOnPages')))
      .magicOnPages,
    false
  )
  await toggle.click()
  await tab.bringToFront()
  await button.waitFor()
  await tab.locator('#card').evaluate(el => {
    const extra = document.createElement('p')
    extra.id = 'second'
    extra.textContent = 'Or send to 0x74aab10000000000000000000000000000000002'
    el.append(extra)
  })
  await button.waitFor({ state: 'detached' })
  await tab.locator('#second').evaluate(el => el.remove())
  await button.waitFor()
  await tab.locator('#state').evaluate(el => (el.textContent = 'Expired'))
  await button.waitFor({ state: 'detached' })
  await tab
    .locator('#state')
    .evaluate(el => (el.textContent = 'Waiting for payment'))
  await button.waitFor()
  assert.equal(await button.count(), 1)
  console.log(
    'Default visibility, setting, ambiguity, expiry and SPA refresh OK'
  )
  const inventory = () =>
    worker.evaluate(
      async id =>
        (await chrome.storage.local.get('vaultsCoins')).vaultsCoins[id],
      vaultId
    )
  const readEvents = () =>
    worker.evaluate(
      async () =>
        (await chrome.storage.session.get('forgeDiagnostics'))
          .forgeDiagnostics ?? []
    )
  await button.click()
  await expect.poll(readEvents, { timeout: 20000 }).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        stage: 'magic.asset',
        result: 'disabled',
        chain: 'BSC',
      }),
    ])
  )
  assert.deepEqual(await inventory(), coins)
  await page.waitForFunction(() =>
    chrome.extension
      .getViews()
      .some(
        w =>
          w !== window &&
          w.document.body.innerText.includes(
            'Enable the payment network and asset'
          )
      )
  )
  await label('Check Magic')
  console.log('Disabled setting survived reload and prevented both additions')
  await page.bringToFront()
  await setAutoEnable(true)
  await tab.bringToFront()
  assert.deepEqual(await inventory(), coins)
  await button.click()
  // The side panel is an extension view, not a Playwright tab.
  await page.waitForFunction(() =>
    chrome.extension
      .getViews()
      .some(
        w =>
          w !== window &&
          w.document.querySelector('[data-testid="magic-invoice"]')
      )
  )
  const match = await page.evaluate(() => {
    const panel = chrome.extension
      .getViews()
      .find(
        w => w !== window && w.document.querySelector('[data-testid="magic"]')
      )!
    const magic = panel.document.querySelector<HTMLElement>(
      '[data-testid="magic"]'
    )!
    return {
      address: magic.querySelector('textarea')?.value,
      value: magic.querySelector<HTMLInputElement>('input[placeholder="0.00"]')
        ?.value,
      text: magic.innerText.toLowerCase(),
    }
  })
  const saved = await inventory()
  assert.equal(saved.length, 3)
  assert.deepEqual(
    saved.find(c => c.chain === 'BSC' && !c.id),
    { ...chainFeeCoin.BSC, address }
  )
  assert.deepEqual(
    saved.find(c => c.chain === 'Ethereum'),
    coins[0]
  )
  assert.deepEqual(
    saved.find(c => c.id === token.id),
    { ...token, address }
  )
  assert.equal(match.address, recipient)
  assert.equal(match.value, '3')
  await expect.poll(readEvents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ stage: 'magic.page', result: 'shown' }),
      expect.objectContaining({ stage: 'magic.panel', result: 'clicked' }),
      expect.objectContaining({ stage: 'magic.panel', result: 'opened' }),
      expect.objectContaining({
        stage: 'magic.network',
        result: 'ok',
        chain: 'BSC',
      }),
      expect.objectContaining({
        stage: 'magic.asset',
        result: 'ok',
        chain: 'BSC',
      }),
      expect.objectContaining({
        stage: 'magic.invoice',
        result: 'ok',
        chain: 'BSC',
      }),
    ])
  )
  const events = await readEvents()
  for (const value of [
    recipient,
    address,
    vaultId,
    'invoice.test',
    'Send exactly',
  ]) {
    assert.ok(!JSON.stringify(events).includes(value))
  }
  assert.ok(match.text.includes(token.id.toLowerCase()))
  assert.ok(match.text.includes('https://invoice.test'))
  assert.equal(await page.getByTestId('magic').count(), 0)
  assert.equal(
    (await worker.evaluate(() => chrome.sidePanel.getPanelBehavior()))
      .openPanelOnActionClick,
    false
  )
  console.log(
    'Magic added BSC and USDT together after a click and filled the invoice'
  )
  const source = await page.evaluate(async () => {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
    const snapshot = await chrome.tabs.sendMessage(
      t.id!,
      'forge.magic.invoice',
      { frameId: 0 }
    )
    return {
      tab: t.id,
      documentKey: snapshot.documentKey,
      ticket: snapshot.ticket,
    }
  })
  assert.ok(source.ticket)
  // Keep the panel open while an unrelated tab becomes active. Only the
  // document-bound request may read the original page in the background.
  const otherTab = await context.newPage()
  await otherTab.goto('data:text/html,Other')
  await otherTab.bringToFront()
  const backgroundRead = () =>
    page.evaluate(async ({ tab, documentKey }) => {
      const panel = chrome.extension
        .getViews()
        .find(
          w =>
            w !== window &&
            w.document.querySelector('[data-testid="magic-invoice"]')
        )!
      const api = panel.chrome.tabs
      const wrong = await api.sendMessage(
        tab!,
        'forge.magic.recheck:different',
        {
          frameId: 0,
        }
      )
      const current = await api.sendMessage(
        tab!,
        'forge.magic.recheck:' + documentKey,
        { frameId: 0 }
      )
      return {
        active: (await api.get(tab!)).active,
        wrong: !!wrong,
        same: current?.documentKey === documentKey,
        lines: current?.rows.map(row => row.text).join(' '),
      }
    }, source)
  const hidden = await backgroundRead()
  assert.equal(hidden.active, false)
  assert.equal(hidden.wrong, false)
  assert.equal(hidden.same, true)
  assert.match(hidden.lines, /Send exactly 3 USDT/)
  await tab
    .locator('#state')
    .evaluate(el => (el.textContent = 'Awaiting funds'))
  assert.match((await backgroundRead()).lines, /Awaiting funds/)
  await tab
    .locator('#state')
    .evaluate(el => (el.textContent = 'Waiting for payment'))
  await otherTab.close()
  await tab.bringToFront()
  console.log(
    'Side panel reads the bound inactive document and observes changes OK'
  )
  // Exercise only the status relay with an isolated synthetic task.
  const scope = 'forge.magic.fixture'
  const stage = async (phase: string, credit = false) => {
    await worker.evaluate(data => chrome.storage.session.set(data), {
      [scope]: {
        phase,
        goal: { source },
        leg: { credit: credit ? {} : undefined },
      },
    })
  }
  const channel = await page.evaluateHandle(
    ({ tab, ticket }) =>
      chrome.tabs.connect(tab!, { name: 'forge.magic.' + ticket, frameId: 0 }),
    source
  )
  const live = (phase: string) =>
    channel.evaluate((port, value) => port.postMessage(value), phase)
  await live('search')
  await label('Finding a route')
  await live('route')
  await label('Review route in Magic')
  await stage('review')
  await label('Checking payment')
  await live('automatic')
  assert.deepEqual(await appearance('Auto Fast Sign…'), [false, 'orbit'])
  await live('approve')
  assert.deepEqual(await appearance('Confirm in Magic'), [false, 'none'])
  await stage('signing')
  await label('Signing')
  await live('automatic')
  await tab.emulateMedia({ reducedMotion: 'reduce' })
  assert.deepEqual(await appearance('Signing…'), [false, 'none'])
  await tab.emulateMedia({ reducedMotion: 'no-preference' })
  assert.deepEqual(await appearance('Signing…'), [false, 'orbit'])
  await stage('waiting', true)
  await label('Swapping')
  await live('paused')
  assert.deepEqual(await appearance('Paused · Check Magic'), [false, 'none'])
  await live('swap')
  await label('Swapping')
  await stage('replan')
  await label('Updating route')
  await channel.evaluate(port => port.disconnect())
  await label('Paused · Check Magic')
  await stage('waiting')
  await label('Confirming')
  // Detaching the card revokes the click. The same invoice still displays
  // the progress of the payment that was already sent.
  await tab.locator('#card').evaluate(el => el.setAttribute('hidden', ''))
  await button.waitFor({ state: 'detached' })
  await tab.locator('#card').evaluate(el => el.removeAttribute('hidden'))
  await label('Confirming')
  await stage('failed')
  await label('Transfer failed')
  await worker.evaluate(k => chrome.storage.session.remove(k), scope)
  await label('Pay with Magic')
  await stage('waiting')
  await label('Confirming')
  await stage('done')
  assert.deepEqual(await appearance('Transfer confirmed'), [true, 'none'])
  await worker.evaluate(k => chrome.storage.session.remove(k), scope)
  await stage('review')
  await tab.waitForTimeout(500)
  assert.deepEqual(await appearance('Transfer confirmed'), [true, 'none'])
  await tab.locator('#address').evaluate(el => {
    el.textContent = el.textContent!.replace('exactly 3', 'exactly 4')
  })
  await tab.locator('h2').evaluate(el => (el.textContent = 'Send 4 USDT'))
  await label('Pay with Magic')
  await page.waitForFunction(
    async old => {
      const [t] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      })
      const snapshot = await chrome.tabs.sendMessage(
        t.id!,
        'forge.magic.invoice'
      )
      return snapshot?.ticket && snapshot.ticket !== old
    },
    source.ticket,
    { polling: 200 }
  )
  await stage('done')
  await tab.waitForTimeout(500)
  await label('Pay with Magic')
  await worker.evaluate(k => chrome.storage.session.remove(k), scope)
  // An uncertain invoice opens a review, with no implicit network choice,
  // wallet mutation, route calculation or automatic signature.
  const showReview = async (description: string) => {
    await tab.locator('main').evaluate((main, html) => {
      main.innerHTML = html
    }, `<section><p>${description}</p><p>Address</p><code>${recipient}</code></section>`)
    const name = 'Check details in Magic'
    assert.deepEqual(await appearance(name), [false, 'none'])
    await button.click()
    await page.waitForFunction(() =>
      chrome.extension
        .getViews()
        .some(
          w =>
            w !== window &&
            w.document.querySelector('[data-testid="magic-draft"]')
        )
    )
  }
  await showReview('Pay 3 USDC')
  const draftView = () =>
    page.evaluate(() => {
      const magic = chrome.extension
        .getViews()
        .find(
          w => w !== window && w.document.querySelector('[data-testid="magic"]')
        )!
        .document.querySelector('[data-testid="magic"]')!
      return {
        draft: magic.querySelector<HTMLElement>('[data-testid="magic-draft"]')
          ?.innerText,
        value: magic.querySelector<HTMLInputElement>(
          'input[placeholder="0.00"]'
        )?.value,
        address: magic.querySelector('textarea')?.value,
        invoice: !!magic.querySelector('[data-testid="magic-invoice"]'),
        automatic: !!magic.querySelector('#magic-auto-sign:checked'),
      }
    })
  const missing = await draftView()
  assert.ok(missing.draft?.includes('No matching asset is available'))
  assert.equal(missing.address, '')
  assert.equal(missing.value, '')
  assert.deepEqual(await inventory(), saved)
  await showReview('Pay 3 USDT')
  await expect.poll(async () => (await draftView()).draft).toContain('3 USDT')
  const draft = await draftView()
  assert.ok(draft.draft?.includes(recipient) && draft.draft.includes('3 USDT'))
  assert.ok(draft.draft.includes('USDT · BSC'))
  assert.equal(draft.value, '')
  assert.equal(draft.address, '')
  const useDraft = () =>
    page.evaluate(() => {
      const choice = chrome.extension
        .getViews()
        .flatMap(w =>
          Array.from(
            w.document.querySelectorAll<HTMLButtonElement>(
              '[data-testid="magic-draft"] button'
            )
          )
        )[0]
      choice.click()
    })
  await tab
    .locator('section p')
    .first()
    .evaluate(el => (el.textContent = 'Pay 4 USDT'))
  await useDraft()
  await expect
    .poll(draftView)
    .toMatchObject({ address: '', value: '', invoice: false })
  await page.waitForFunction(() =>
    chrome.extension
      .getViews()
      .some(
        w =>
          w !== window &&
          w.document.body.innerText.includes('The invoice changed')
      )
  )
  await showReview('Pay 3 USDT')
  await useDraft()
  await expect.poll(draftView).toMatchObject({
    address: recipient,
    value: '3',
    invoice: false,
    automatic: false,
  })
  await showReview('Payment amount: ≈ 5 USDT on BSC')
  await useDraft()
  await expect.poll(draftView).toMatchObject({
    address: recipient,
    value: '',
    invoice: false,
    automatic: false,
  })
  assert.deepEqual(await inventory(), saved)
  console.log(
    'Uncertain drafts require selection, leave unclear amounts empty and preserve wallet assets'
  )
  assert.deepEqual(errors, [])
  console.log('Status labels, reset and isolation from stale confirmations OK')
} catch (error) {
  console.error(
    await page.evaluate(() =>
      chrome.extension
        .getViews()
        .map(w => w.document.body.innerText.slice(0, 360))
    )
  )
  throw error
} finally {
  await context.close()
}
