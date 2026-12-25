// Disposable Chromium profiles only. Stop before entering any wallet data.
import { chromium, expect } from '@playwright/test'
import { resolve } from 'node:path'

process.env.TMPDIR = '/tmp'
const dir = resolve(process.argv[2])
for (const mode of ['unsupported', 'context-lost', 'missing-art']) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    locale: 'en-US',
    viewport: { width: 360, height: 640 },
    args: [
      ...(mode === 'context-lost' ? [] : ['--disable-webgl']),
      '--disable-extensions-except=' + dir,
      '--load-extension=' + dir,
      '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  })
  try {
    await context.route(/^https?:/, route => route.abort())
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'))
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(mode => {
      if (mode === 'missing-art') {
        const fetch = window.fetch
        window.fetch = (input, init) =>
          String(input instanceof Request ? input.url : input).endsWith('.riv')
            ? Promise.resolve(new Response(null, { status: 404 }))
            : fetch(input, init)
      }
      if (mode !== 'context-lost') return
      const original = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = new Proxy(original, {
        apply(target, el, args) {
          const gl = Reflect.apply(target, el, args)
          if (args[0] === 'webgl2' && gl)
            window.addEventListener(
              'lose-test-context',
              () => gl.getExtension('WEBGL_lose_context').loseContext(),
              { once: true }
            )
          return gl
        },
      })
    }, mode)
    const start = page.getByRole('button', { name: /get started/i })
    const picker = page.getByTestId('device-count-picker')
    const options = picker.getByRole('button')
    const events = async () =>
      worker.evaluate(
        async () =>
          (await chrome.storage.session.get('forgeDiagnostics'))
            .forgeDiagnostics ?? []
      )
    const has = (stage: string, result: string) =>
      expect
        .poll(
          async () =>
            (await events()).some(
              (r: { stage: string; result: string }) =>
                r.stage === stage && r.result === result
            ),
          { timeout: 12000 }
        )
        .toBe(true)
    await page.goto(new URL('index.html', worker.url()).href)
    await page.getByTestId('new-vault-create').click()
    await expect(options).toHaveCount(4)
    await expect(options.first()).toHaveAttribute('aria-pressed', 'true')
    const secure = mode !== 'unsupported'
    if (secure) await options.nth(2).click()
    const art = picker.locator('canvas')
    // Rive copies the shared WebGL surface into a 2D canvas. A successful
    // WASM load alone does not establish that any pixels were drawn.
    const frame = () =>
      art.evaluate((c: HTMLCanvasElement) =>
        c
          .getContext('2d')
          ?.getImageData(0, 0, c.width, c.height)
          .data.some(v => v)
      )
    if (mode === 'context-lost') {
      await expect.poll(frame, { timeout: 12000 }).toBe(true)
      expect(await events()).not.toContainEqual(
        expect.objectContaining({ stage: 'rive.canvas' })
      )
      await page.evaluate(() =>
        window.dispatchEvent(new Event('lose-test-context'))
      )
    }
    if (mode !== 'missing-art') {
      await has('rive.webgl2', mode)
      await has('rive.canvas', 'ok')
      await expect.poll(frame, { timeout: 12000 }).toBe(true)
      const first = await art.screenshot()
      await expect
        .poll(async () => first.equals(await art.screenshot()))
        .toBe(false)
    } else {
      await has('rive.canvas', 'load-error')
    }
    await expect(options.nth(secure ? 2 : 0)).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await start.click()
    await expect(
      page.getByTestId('vault-setup-overview-content')
    ).toContainText(secure ? '3-device vault' : 'Fast Vault')
    await start.click()
    await expect(page.getByTestId('vault-name-input')).toBeVisible()
    expect(errors).toEqual([])
    console.log(mode, secure ? 'Secure Vault (3 devices) OK' : 'Fast Vault OK')
  } finally {
    await context.close()
  }
}
