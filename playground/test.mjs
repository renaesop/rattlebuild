import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'
import { chromium } from 'playwright-core'

const types = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
}

async function serve(t) {
  const server = createServer(async (req, res) => {
    try {
      const name = req.url === '/rattlebuild/' ? 'index.html' : req.url.slice('/rattlebuild/'.length)
      if (!/^([\w-]+\/)*[\w.-]+$/.test(name) || !types[extname(name)]) throw Error()
      const file = await readFile(new URL('../_site/' + name, import.meta.url))
      res.writeHead(200, { 'content-type': types[extname(name)] })
      res.end(file)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port + '/rattlebuild/'
}

test('GitHub Pages playground', { timeout: 120000 }, async (t) => {
  const url = process.env.PLAYGROUND_URL || (await serve(t))
  const executablePath =
    process.env.CHROME_BIN || ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync)
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (!r.ok() && r.status() !== 304) errors.push(r.url())
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const frame = page.frameLocator('iframe')
  const status = (text) => page.locator('footer').getByText(text, { exact: true }).waitFor()
  const replace = async (text) => {
    await page.locator('.editor .cm-content').click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.insertText(text)
  }

  await t.test('mounts React in an isolated frame and sends console events', async () => {
    await page.goto(url)
    await frame.getByText('Moraine Lake').waitFor()
    assert.equal(await page.locator('iframe').getAttribute('sandbox'), 'allow-scripts')
    await frame.getByLabel('Next trail').click()
    await frame.getByText('Sunset Ridge').waitFor()
    await frame.getByLabel('Save trail').click()
    await page.getByText('Saved Sunset Ridge').waitFor()
    await button('Clear console').click()
    assert.equal(await page.getByText('Saved Sunset Ridge').count(), 0)
  })

  await t.test('switches between preserved JSX and the automatic React runtime', async () => {
    for (const mode of ['preserve', 'automatic', 'transform']) {
      await button('Settings').click()
      await page.getByLabel('JSX', { exact: true }).selectOption(mode)
      await button('Close').click()
      await status('Compiled')
      if (mode === 'preserve') {
        assert.equal(await page.locator('iframe').count(), 0)
        await page.locator('.output .cm-content').waitFor()
      } else {
        await frame.getByText('Moraine Lake').waitFor()
      }
    }
  })

  await t.test('edits files, rebuilds automatically and shows both outputs', async () => {
    await button('New file').click()
    await page.getByLabel('File name').fill('title.ts')
    await button('Create file').click()
    await replace('export const title: string = "Instant update"')
    await page.locator('.tabs').getByText('App.tsx').click()
    await replace(`import {title} from './title'
import './styles.css'
export default function App(){return <h1>{title}</h1>}`)
    await frame.getByText('Instant update').waitFor()
    await page.locator('.tabs').getByText('styles.css').click()
    await replace('h1 { font-size: 43px }')
    await status('Compiled')
    await button('Output').click()
    await page
      .locator('.output .cm-content')
      .getByText(/Instant update/)
      .first()
      .waitFor()
    await button('bundle.css').click()
    await page.locator('.output .cm-content').getByText(/43px/).first().waitFor()
    await button('Preview').click()
    await frame.getByText('Instant update').waitFor()
    assert.equal(await frame.locator('h1').evaluate((h) => getComputedStyle(h).fontSize), '43px')
  })

  await t.test('recovers from build and runtime errors and supports manual runs', async () => {
    await page.locator('.tabs').getByText('App.tsx').click()
    await replace('const =')
    await page.getByRole('alert').getByText('Build error').waitFor()
    await replace('throw new Error("Runtime test")')
    await page.getByRole('alert').getByText('Runtime error').waitFor()
    await button('Settings').click()
    await page.getByLabel('Run automatically').uncheck()
    await button('Close').click()
    await replace('export default function App(){return <h2>Recovered</h2>}')
    await status('Modified')
    await button('Run').click()
    await frame.getByText('Recovered').waitFor()
  })

  await t.test('compiles all 15 original templates', async () => {
    await button('Templates').click()
    const names = await page
      .getByRole('menuitem')
      .evaluateAll((items) => items.map((el) => el.getAttribute('aria-label')))
    assert.equal(names.length, 16)
    for (const name of names.slice(1)) {
      await page.getByRole('menuitem', { name, exact: true }).click()
      await page.locator('.output .cm-content, [role=alert]').first().waitFor()
      assert.equal(await page.getByRole('alert').count(), 0, name + ' failed to compile')
      assert.ok((await page.locator('.output .cm-content').innerText()).trim(), name)
      await button('Templates').click()
    }
    await page.keyboard.press('Escape')
  })

  await t.test('fits a phone and switches between code and preview', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await button('Run').click()
    await frame.getByText('Moraine Lake').waitFor()
    assert.equal(await page.locator('main').evaluate((el) => el.scrollWidth), 390)
    await button('Code').click()
    await button('Toggle files').click()
    await page.locator('.files').getByText('trails.ts').click()
    await page.locator('.editor [aria-label="Edit trails.ts"]').waitFor()
  })

  assert.deepEqual(errors, [])
})
