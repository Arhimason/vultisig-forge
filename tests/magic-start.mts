// Fresh profiles only. The invoice is already open when Chrome loads Forge.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'

process.env.TMPDIR = '/tmp'
const dir = resolve(process.argv[2])
const invoice = `<section><h2>Send 3 USDT</h2>
  <p>BNB Smart Chain (BEP20). Address: 0x74aab10000000000000000000000000000000001.
    Send exactly 3 USDT on BSC.</p><b>Waiting for payment</b></section>`
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'en-US',
  args: ['--enable-unsafe-extension-debugging', '--no-first-run'],
  ignoreDefaultArgs: ['--disable-extensions'],
})
try {
  const page = context.pages()[0]
  page.setDefaultTimeout(20000)
  const button = page.locator('[data-vultisig-magic]')
  const visit = async (url: string) => {
    await page.bringToFront()
    await page.goto(url)
  }
  await context.route(/^https?:/, route =>
    route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: invoice })
      : route.abort()
  )
  await visit('https://invoice.test/before')
  const cdp = await context.browser()!.newBrowserCDPSession()
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: dir })
  await button.waitFor()
  assert.equal(await button.count(), 1)
  console.log(
    'Existing invoice detected on installation without opening Wallet'
  )
  assert.equal(await button.getAttribute('data-vultisig-magic'), '')
  const before = await page.evaluate(() => performance.timeOrigin)
  const previous = await button.elementHandle()
  const loaded = await cdp.send('Extensions.loadUnpacked', { path: dir })
  assert.equal(loaded.id, id)
  await previous!.waitForElementState('hidden')
  await button.waitFor()
  assert.equal(await button.count(), 1)
  assert.equal(await page.evaluate(() => performance.timeOrigin), before)
  console.log(
    'Extension reload replaced the old button without reloading the page'
  )
  await visit('https://invoice.test/fresh')
  await button.waitFor()
  assert.equal(context.pages().length, 1)
  console.log('New invoice detected before any extension UI')
  await page.evaluate(() => {
    document.body.replaceChildren()
  })
  await page.waitForTimeout(700)
  await page.evaluate(html => {
    document.body.innerHTML = html
    document.body.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 2000,
      easing: 'steps(1, end)',
      fill: 'forwards',
    })
  }, invoice)
  await page.waitForTimeout(900)
  assert.equal(await button.count(), 0)
  await button.waitFor()
  console.log('Invoice visible after animation detected without DOM changes')
  const worker = context.serviceWorkers().find(w => w.url().includes(id))!
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      files: ['magic.js'],
    })
  })
  await page.waitForTimeout(800)
  assert.equal(await button.count(), 1)
  await worker.evaluate(() => chrome.storage.local.set({ magicOnPages: false }))
  await button.waitFor({ state: 'detached' })
  await visit('https://invoice.test/off')
  await page.waitForTimeout(900)
  assert.equal(await button.count(), 0)
  await worker.evaluate(() => chrome.storage.local.set({ magicOnPages: true }))
  await button.waitFor()
  await page.waitForTimeout(800)
  assert.equal(await button.count(), 1)
  console.log('Duplicate injection and off/on preference OK')
  for (const address of [
    'http://invoice.test/pay',
    'https://www.google.com/pay',
  ]) {
    await visit(address)
    await page.waitForTimeout(900)
    assert.equal(await button.count(), 0)
  }
  const settings = await context.newPage()
  await settings.goto('chrome://extensions/?id=' + id)
  const access = settings.locator('select#hostAccess')
  await access.selectOption('ON_CLICK')
  await settings.waitForTimeout(700)
  await visit('https://invoice.test/withheld')
  await page.waitForTimeout(1100)
  assert.equal(await button.count(), 0)
  console.log('On-click site access respected')
  await settings.bringToFront()
  await access.selectOption('ON_SPECIFIC_SITES')
  await settings
    .getByRole('textbox', { name: 'Site', exact: true })
    .fill('https://invoice.test')
  await settings.getByRole('button', { name: 'Add', exact: true }).click()
  await page.bringToFront()
  await button.waitFor()
  await visit('https://another.test/withheld')
  await page.waitForTimeout(1100)
  assert.equal(await button.count(), 0)
  console.log('Single-site permission restored only the allowed invoice')
  await settings.bringToFront()
  await access.selectOption('ON_ALL_SITES')
  await page.bringToFront()
  await button.waitFor()
  assert.equal(await button.count(), 1)
  console.log('Restoring site access reactivates the existing document')
} finally {
  await context.close()
}

// Open the first invoice immediately on browser launch and again in the
// same disposable profile after restarting Chrome. Never load a wallet view.
const profile = await mkdtemp(join(tmpdir(), 'forge-start-'))
try {
  for (let run = 0; run < 2; run++) {
    const browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [
        '--disable-extensions-except=' + dir,
        '--load-extension=' + dir,
        '--no-first-run',
      ],
    })
    try {
      const page = browser.pages()[0]
      await browser.route(/^https?:/, route =>
        route.request().isNavigationRequest()
          ? route.fulfill({ contentType: 'text/html', body: invoice })
          : route.abort()
      )
      await page.goto('https://invoice.test/start')
      const button = page.locator('[data-vultisig-magic]')
      await button.waitFor({ timeout: 10000 })
      await page.waitForTimeout(750)
      assert.equal(await button.count(), 1)
      assert.equal(browser.pages().length, 1)
    } finally {
      await browser.close()
    }
  }
  console.log('First tab on cold launch and browser restart OK')
} finally {
  await rm(profile, { recursive: true, force: true })
}
