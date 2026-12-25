// Run in an isolated Chromium profile. Stop before entering any wallet data.
import { chromium, expect } from '@playwright/test'
import { resolve } from 'node:path'

process.env.TMPDIR = '/tmp'
const dir = resolve(process.argv[2])
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'en-US',
  viewport: { width: 400, height: 740 },
  args: [
    '--disable-webgl',
    '--disable-extensions-except=' + dir,
    '--load-extension=' + dir,
    '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
})
try {
  await context.route(/^https?:/, route => route.abort())
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  const page = await context.newPage()
  const start = page.getByRole('button', { name: /get started/i })
  const options = page.getByTestId('manual-device-picker').getByRole('button')
  for (const secure of [false, true]) {
    await worker.evaluate(() => chrome.storage.local.remove('persistedView'))
    await page.goto(new URL('index.html', worker.url()).href)
    await page.getByTestId('new-vault-create').click()
    await expect(options).toHaveCount(4, { timeout: 12000 })
    await expect(options.first()).toHaveAttribute('aria-pressed', 'true')
    if (secure) await options.nth(2).click()
    await start.click()
    const overview = page.getByTestId('vault-setup-overview-content')
    await expect(overview).toContainText(
      secure ? '3-device vault' : 'Fast Vault'
    )
    await start.click()
    await expect(page.getByTestId('vault-name-input')).toBeVisible()
    console.log(secure ? 'Secure Vault (3 devices) OK' : 'Fast Vault OK')
  }
} finally {
  await context.close()
}
