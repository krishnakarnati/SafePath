import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createServer } from 'vite'
import { checkDeployEnv } from '../deployEnv.ts'
import { inAppBrowser, installPlatform, type InstallPlatform } from '../src/hooks/useInstall.ts'

const FRONTEND = new URL('../', import.meta.url)
const INDEX_HTML = readFileSync(new URL('index.html', FRONTEND), 'utf8')

/** Width, height and colour type from a PNG's header; colour type 2 is RGB, with no alpha channel. */
function pngHeader(file: URL) {
  const png = readFileSync(file)
  assert.equal(png.toString('latin1', 1, 4), 'PNG', `${file.pathname} is a PNG`)
  assert.equal(png.toString('latin1', 12, 16), 'IHDR')
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), colorType: png[25] }
}

/** Sets globals for one test; returns a function that puts the old ones back. */
function stubGlobals(values: Record<string, unknown>) {
  const old = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  return () => {
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

/** Sets environment variables (undefined removes one); returns a function that puts the old values back. */
function stubEnv(values: Record<string, string | undefined>) {
  const old = Object.keys(values).map((key) => [key, process.env[key]] as const)
  const set = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const [key, value] of Object.entries(values)) set(key, value)
  return () => old.forEach(([key, value]) => set(key, value))
}

test('the manifest has what installing needs, and every icon has the size it claims', () => {
  const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', FRONTEND), 'utf8'))
  assert.equal(manifest.id, '/')
  assert.equal(manifest.name, 'SafePath')
  assert.equal(manifest.short_name, 'SafePath')
  assert.equal(manifest.description, INDEX_HTML.match(/name="description"\s+content="([^"]+)"/)![1])
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.scope, '/')
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.orientation, 'portrait')
  assert.equal(manifest.background_color, '#202124')
  assert.equal(manifest.theme_color, '#202124')
  assert.equal(manifest.lang, 'en-CA')
  assert.deepEqual(
    manifest.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`),
    ['192x192 any', '512x512 any', '512x512 maskable'],
  )
  for (const icon of manifest.icons) {
    const [width, height] = icon.sizes.split('x').map(Number)
    assert.equal(icon.type, 'image/png')
    const png = pngHeader(new URL(`public${icon.src}`, FRONTEND))
    assert.deepEqual([png.width, png.height], [width, height], icon.src)
    // Android crops maskable icons to its own shape, so that one must be full-bleed.
    if (icon.purpose === 'maskable') assert.equal(png.colorType, 2, 'the maskable icon is opaque')
  }
  // iOS rounds the corners itself and turns transparency black.
  assert.deepEqual(pngHeader(new URL('public/apple-touch-icon.png', FRONTEND)), { width: 180, height: 180, colorType: 2 })

  const head = new JSDOM(INDEX_HTML).window.document
  assert.equal(head.querySelector('link[rel="manifest"]')?.getAttribute('href'), '/manifest.webmanifest')
  assert.equal(head.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'), '/apple-touch-icon.png')
  assert.equal(head.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content'), 'SafePath')
})

test('the install steps match the phone and browser', () => {
  const ios = (browser: string) =>
    `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${browser} Mobile/15E148 Safari/604.1`
  const mac =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
  assert.equal(installPlatform(ios('Version/26.0'), 5), 'ios-safari')
  assert.equal(installPlatform(ios('CriOS/142.0.7444.77'), 5), 'ios-other')
  assert.equal(installPlatform(ios('FxiOS/145.0'), 5), 'ios-other')
  assert.equal(installPlatform(mac, 5), 'ios-safari', 'an iPad asking for the desktop site')
  assert.equal(installPlatform(mac, 0), 'other', 'a Mac')
  const android =
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36'
  assert.equal(installPlatform(android, 5), 'android')

  // Other browsers, with the user agents they really send (from DeviceAtlas's list, November 2026).
  const others: Record<string, [string, InstallPlatform]> = {
    'Samsung Internet': [
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/30.0 Chrome/143.0.0.0 Mobile Safari/537.36',
      'android-other',
    ],
    'Firefox on Android': ['Mozilla/5.0 (Android 16; Mobile; rv:155.0) Gecko/155.0 Firefox/155.0', 'android-other'],
    'Edge on Android': [
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36 EdgA/152.0.0.0',
      'android-other',
    ],
    'Opera on Android': [
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36 OPR/101.0.0.0',
      'android-other',
    ],
    'DuckDuckGo on Android': [
      'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/151.0.7922.199 Mobile DuckDuckGo/5 Safari/537.36',
      'android-other',
    ],
    'Opera on iPhone': [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1 OPT/6.7.2',
      'ios-other',
    ],
    'DuckDuckGo on iPhone': [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1 Ddg/26.6',
      'ios-other',
    ],
  }
  for (const [browser, [userAgent, platform]] of Object.entries(others)) {
    assert.equal(installPlatform(userAgent, 5), platform, browser)
    assert.equal(inAppBrowser(userAgent), false, browser)
  }

  // A browser inside another app has no Add to Home Screen, so the steps start by leaving it. User agents as the apps
  // send them (ua-parser-js, inapp-spy, matomo's device-detector and Pinterest's help, November 2026).
  const apps: Record<string, string> = {
    Instagram: ios('Instagram 389.0.0.29.80 (iPhone15,2; iOS 26_1; en_CA)'),
    Facebook: ios('[FBAN/FBIOS;FBAV/497.0.0.40.108]'),
    'Facebook, newer': ios('MetaIAB Facebook'),
    'Facebook on Android': `${android} [FB_IAB/FB4A;FBAV/35.0.0.48.273;]`,
    'WeChat on iPhone':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.61(0x18003d2d) NetType/WIFI Language/zh_CN',
    'WeChat on Android': `${android} XWEB/1380085 MMWEBSDK/20250201 MMWEBID/6533 MicroMessenger/8.0.61.2840(0x28003D3B) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64`,
    Threads: `${android} Barcelona 355.0.0.39.109 Android (34/14; 420dpi; 1080x2400; samsung; SM-S918B)`,
    TikTok:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 trill_43.0.0 BytedanceWebview/d8a21c6',
    'TikTok on Android': `${android} trill_330304 AppName/musical_ly app_version/33.3.4 ByteLocale/en`,
    Snapchat: ios('Snapchat/13.62.0.38 (like Safari/8621.1.15.10.7, panda)'),
    LinkedIn: ios('{useragents: [LinkedInApp]/9.30.1753'),
    Pinterest:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Pinterest/iOS',
    X: ios('Twitter for iPhone/10.70'),
    LINE: ios('Safari Line/15.19.1'),
    'the Google app': ios('GSA/389.0.786113021'),
    'WhatsApp’s link viewer': ios('Version/26.6 [WAiOS/2.26.31]'),
    'WhatsApp’s link viewer on Android': `${android} WA4A/2.26.30.97`,
    'an Android web view': android.replace('K)', 'K; wv)'),
  }
  for (const [app, userAgent] of Object.entries(apps)) assert.equal(inAppBrowser(userAgent, {}), true, app)
  // Telegram's says nothing in its user agent; the bridge it adds to the page gives it away.
  assert.equal(inAppBrowser(ios('Version/26.0'), { TelegramWebviewProxy: {} }), true, 'Telegram on iPhone')
  assert.equal(inAppBrowser(android, { TelegramWebview: {} }), true, 'Telegram on Android')
  for (const browser of [ios('Version/26.0'), ios('CriOS/142.0.7444.77'), android, mac]) {
    assert.equal(inAppBrowser(browser), false, browser)
  }
})

test('both theme-color tags follow the chosen theme, from first paint on', async () => {
  let systemDark = false
  const matchMedia = (query: string) => ({
    matches: query === '(prefers-color-scheme: dark)' && systemDark,
    addEventListener() {},
    removeEventListener() {},
  })
  const colours = (doc: Document) =>
    [...doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map((meta) => meta.content)

  // index.html's own script, before the app loads: Dark was chosen on a light system.
  const firstPaint = new JSDOM(INDEX_HTML, {
    url: 'http://localhost/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.matchMedia = matchMedia as typeof window.matchMedia
      window.localStorage.setItem('safepath.theme', 'dark')
    },
  })
  assert.deepEqual(colours(firstPaint.window.document), ['#202124', '#202124'])
  firstPaint.window.close()

  // Nothing chosen yet: dark from first paint, even on a light system.
  const firstVisit = new JSDOM(INDEX_HTML, {
    url: 'http://localhost/',
    runScripts: 'dangerously',
    beforeParse(window) {
      window.matchMedia = matchMedia as typeof window.matchMedia
    },
  })
  assert.deepEqual(colours(firstVisit.window.document), ['#202124', '#202124'], 'dark by default at first paint')
  assert.equal(firstVisit.window.document.documentElement.classList.contains('dark'), true)
  firstVisit.window.close()

  const dom = new JSDOM(INDEX_HTML, { url: 'http://localhost/' })
  dom.window.matchMedia = matchMedia as typeof dom.window.matchMedia
  const restore = stubGlobals({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const { useTheme } = await import('../src/hooks/useTheme.ts')
  const root = createRoot(dom.window.document.getElementById('root')!)
  try {
    // The theme's setter, published from an effect for the steps below.
    const view = { set: (() => {}) as ReturnType<typeof useTheme>['set'] }
    function Probe() {
      const { set } = useTheme()
      React.useEffect(() => {
        Object.assign(view, { set })
      }, [set])
      return null
    }
    await act(async () => root.render(React.createElement(Probe)))
    assert.deepEqual(colours(dom.window.document), ['#202124', '#202124'], 'dark by default on a light system')
    await act(async () => view.set('system'))
    assert.deepEqual(colours(dom.window.document), ['#ffffff', '#ffffff'], 'following a light system')
    await act(async () => view.set('dark'))
    assert.deepEqual(colours(dom.window.document), ['#202124', '#202124'], 'Dark against a light system')
    systemDark = true
    await act(async () => view.set('light'))
    assert.deepEqual(colours(dom.window.document), ['#ffffff', '#ffffff'], 'Light against a dark system')
    await act(async () => view.set('system'))
    assert.deepEqual(colours(dom.window.document), ['#202124', '#202124'], 'following a dark system')
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    restore()
  }
})

test('over the map the page and both theme-color tags take the map’s colour, satellite dark whatever the theme', async () => {
  const dom = new JSDOM(INDEX_HTML, { url: 'http://localhost/' })
  dom.window.matchMedia = (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof dom.window.matchMedia
  const restore = stubGlobals({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const { useMapBars, useTheme } = await import('../src/hooks/useTheme.ts')
  const html = dom.window.document.documentElement
  // The theme-color tags, then the page colour (iPhone and iPad colour the status bar from it).
  const colours = () => [
    ...[...dom.window.document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map((meta) => meta.content),
    html.style.getPropertyValue('--bg'),
  ]
  const root = createRoot(dom.window.document.getElementById('root')!)
  // As in the app: the theme above the planner, so on a theme change the theme's effect runs after the planner's.
  const view = { set: (() => {}) as ReturnType<typeof useTheme>['set'] }
  type Map = Parameters<typeof useMapBars>[0]
  function Planner({ map }: { map: Map }) {
    useMapBars(map)
    return null
  }
  function App({ map, planner = true }: { map: Map; planner?: boolean }) {
    const { set } = useTheme()
    React.useEffect(() => {
      Object.assign(view, { set })
    }, [set])
    return planner ? React.createElement(Planner, { map }) : null
  }
  const render = (props: { map: Map; planner?: boolean }) => act(async () => root.render(React.createElement(App, props)))
  try {
    await render({ map: 'roadmap' })
    assert.deepEqual(colours(), ['#133949', '#133949', '#133949'], 'dark by default, even on a light system')
    await act(async () => view.set('system'))
    assert.deepEqual(colours(), ['#d3f8e2', '#d3f8e2', '#d3f8e2'], 'the map’s land on a light system')
    await act(async () => view.set('dark'))
    assert.deepEqual(colours(), ['#133949', '#133949', '#133949'], 'the dark map’s land')
    await render({ map: 'satellite' })
    assert.deepEqual(colours(), ['#17181b', '#17181b', '#17181b'], 'satellite')
    await act(async () => view.set('light'))
    assert.deepEqual(colours(), ['#17181b', '#17181b', '#17181b'], 'choosing Light keeps satellite dark')
    await render({ map: null })
    assert.deepEqual(colours(), ['#ffffff', '#ffffff', ''], 'no Google map: the theme’s colours')
    await render({ map: 'roadmap' })
    await render({ map: 'roadmap', planner: false })
    assert.deepEqual(colours(), ['#ffffff', '#ffffff', ''], 'leaving the planner, e.g. for /study')
    assert.equal(html.dataset.map, undefined)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
    restore()
  }
})

test('Chrome’s install prompt waits for the menu, and the menu item goes once SafePath runs installed', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
  let standalone = false
  dom.window.matchMedia = ((query: string) => ({
    matches: query === '(display-mode: standalone)' && standalone,
    addEventListener() {},
    removeEventListener() {},
  })) as typeof dom.window.matchMedia
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  const restore = stubGlobals({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const server = await createServer({
    // A cache of its own (test files run side by side) and no dependency scan, so the dev server's cache is left alone.
    cacheDir: 'node_modules/.vite-test/install',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
  })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.window.document.getElementById('root')!)
  const buttons = (name: string) =>
    [...dom.window.document.querySelectorAll('button')].filter(
      (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
    )
  const click = (name: string) => act(async () => buttons(name)[0].click())
  try {
    const { useInstall } = await server.ssrLoadModule('/src/hooks/useInstall.ts')
    const { AppMenu } = await server.ssrLoadModule('/src/components/menu/AppMenu.tsx')
    // What useInstall last reported, published from an effect for the assertions below.
    const install = { installed: null as boolean | null, canPrompt: null as boolean | null }
    function Page() {
      const { installed, canPrompt } = useInstall()
      React.useEffect(() => {
        Object.assign(install, { installed, canPrompt })
      }, [installed, canPrompt])
      return React.createElement(AppMenu, { theme: 'system', onTheme() {}, onAbout() {} })
    }
    const render = () => act(async () => root.render(React.createElement(Page)))
    await render()
    assert.equal(install.installed, false)
    assert.equal(install.canPrompt, false)

    // Opened from the home screen: the display mode says so, and on iOS also navigator.standalone.
    standalone = true
    await render()
    assert.equal(install.installed, true)
    await click('Menu')
    assert.equal(buttons('Install SafePath').length, 0, 'nothing to install from the installed app')
    await click('Menu')
    standalone = false
    Object.defineProperty(dom.window.navigator, 'standalone', { configurable: true, value: true })
    await render()
    assert.equal(install.installed, true)
    Reflect.deleteProperty(dom.window.navigator, 'standalone')
    await render()
    assert.equal(install.installed, false)

    // No prompt from Chrome (Safari, or none offered yet): the menu opens the steps.
    await click('Menu')
    await click('Install SafePath')
    const sheet = [...dom.window.document.querySelectorAll('dialog')].find((d) => d.open)!
    assert.equal(sheet.parentElement, dom.window.document.body, 'outside the map overlay the menu sits in')
    assert.match(sheet.textContent!, /Install SafePath/)
    assert.match(sheet.textContent!, /Add to Home Screen/)
    assert.match(sheet.textContent!, /keeps its own settings/)
    const titles = () => [...sheet.querySelectorAll('h3')].map((h) => h.textContent)
    assert.deepEqual(
      titles(),
      [
        'iPhone or iPad with Safari',
        'iPhone or iPad with another browser',
        'Android with Chrome',
        'Android with another browser',
      ],
      'on a computer, each kind of phone',
    )
    const installed = sheet.textContent!.match(/Already installed\? Open SafePath from your home screen\./g)
    assert.equal(installed?.length, 1, 'Chrome offers no prompt then; said once for both Android guides')
    assert.doesNotMatch(sheet.textContent!, /first, then|No Add to Home Screen|No Install app/)
    await click('Done')
    assert.equal(sheet.open, false)
    assert.equal(dom.window.document.activeElement, buttons('Menu')[0], 'focus is back on the ⋯ button')

    // Instagram's own browser on an iPhone: Safari first, then its steps.
    Object.defineProperty(dom.window.navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 389.0.0.29.80',
    })
    await click('Menu')
    await click('Install SafePath')
    assert.match(
      sheet.textContent!,
      /Open this page in Safari first \(in this app’s menu, look for Open in Safari or Open in browser\), then:iPhone or iPad with Safari/,
    )
    assert.doesNotMatch(sheet.textContent!, /Android|Already installed|No Add to Home Screen/)
    await click('Done')

    // Safari as far as SafePath can tell, which a view of Safari inside another app looks like too.
    Object.defineProperty(dom.window.navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
    })
    await click('Menu')
    await click('Install SafePath')
    assert.match(
      sheet.textContent!,
      /Keep Open as Web App on, then tap Add\.No Add to Home Screen\? This page may be open inside another app: open it in Safari first\./,
    )
    assert.doesNotMatch(sheet.textContent!, /first \(in this app/)
    await click('Done')
    // And Chrome on Android, which a view of Chrome inside another app looks like.
    Object.defineProperty(dom.window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
    })
    await click('Menu')
    await click('Install SafePath')
    assert.match(sheet.textContent!, /No Install app\? This page may be open inside another app: tap Open in Chrome first\./)
    await click('Done')

    // Samsung Internet: steps that work there, with nothing about Chrome, Safari or iPhones.
    Object.defineProperty(dom.window.navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/30.0 Chrome/143.0.0.0 Mobile Safari/537.36',
    })
    await click('Menu')
    await click('Install SafePath')
    assert.deepEqual(titles(), ['Android with another browser'])
    assert.match(sheet.textContent!, /Open the browser's menu\.Tap Install or Add to Home screen\.Already installed\?/)
    assert.doesNotMatch(sheet.textContent!, /Chrome|Safari|iPhone|first, then/)
    await click('Done')
    Reflect.deleteProperty(dom.window.navigator, 'userAgent')

    // Chrome offers its prompt: nothing shows on its own, and "Install SafePath" shows it once.
    let prompts = 0
    const offer = Object.assign(new dom.window.Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => {
        prompts++
      },
    })
    await act(async () => dom.window.dispatchEvent(offer))
    assert.equal(offer.defaultPrevented, true, 'Chrome’s own banner stays hidden')
    assert.equal(install.canPrompt, true)
    await click('Menu')
    await click('Install SafePath')
    assert.equal(prompts, 1)
    assert.equal(sheet.open, false, 'no steps needed')
    assert.equal(install.canPrompt, false, 'a prompt can only be shown once')

    // Installed from this tab: the tab stays a browser tab, but there's nothing left to install.
    await act(async () => dom.window.dispatchEvent(new dom.window.Event('appinstalled')))
    assert.equal(install.installed, true)
    await click('Menu')
    assert.equal(buttons('Install SafePath').length, 0)
  } finally {
    await act(async () => root.unmount())
    await server.close()
    dom.window.close()
    restore()
  }
})

test('a build on Render stops when a production setting is missing; other builds are not checked', async () => {
  const ready = {
    VITE_GOOGLE_MAPS_API_KEY: 'test-key',
    VITE_GOOGLE_MAP_ID: '8e0a97af9386fef',
    VITE_API_URL: 'https://safepath-api.onrender.com',
    VITE_USE_MOCK: 'false',
  }
  checkDeployEnv(ready)
  checkDeployEnv({ ...ready, VITE_USE_MOCK: undefined })
  const fails = (change: Record<string, string>, problem: RegExp) =>
    assert.throws(() => checkDeployEnv({ ...ready, ...change }), problem, JSON.stringify(change))
  fails({ VITE_GOOGLE_MAPS_API_KEY: ' ' }, /VITE_GOOGLE_MAPS_API_KEY is empty/)
  fails({ VITE_API_URL: '' }, /VITE_API_URL must be/)
  fails({ VITE_API_URL: 'http://safepath-api.onrender.com' }, /VITE_API_URL must be/)
  fails({ VITE_API_URL: 'safepath-api.onrender.com' }, /VITE_API_URL must be/)
  fails({ VITE_GOOGLE_MAP_ID: '' }, /VITE_GOOGLE_MAP_ID must be/)
  fails({ VITE_GOOGLE_MAP_ID: 'DEMO_MAP_ID' }, /VITE_GOOGLE_MAP_ID must be/)
  fails({ VITE_USE_MOCK: 'TRUE' }, /VITE_USE_MOCK is true/)
  checkDeployEnv({ ...ready, VITE_CANONICAL_ORIGIN: 'https://safepathmaps.ca' })
  checkDeployEnv({ ...ready, VITE_CANONICAL_ORIGIN: 'https://safepathmaps.ca/' })
  fails({ VITE_CANONICAL_ORIGIN: 'http://safepathmaps.ca' }, /VITE_CANONICAL_ORIGIN must be/)
  fails({ VITE_CANONICAL_ORIGIN: 'safepathmaps.ca' }, /VITE_CANONICAL_ORIGIN must be/)
  fails({ VITE_CANONICAL_ORIGIN: 'https://safepathmaps.ca/study' }, /VITE_CANONICAL_ORIGIN must be/)
  assert.throws(
    () => checkDeployEnv({ VITE_USE_MOCK: 'true' }),
    (e: Error) => e.message.split('\n- ').length === 5,
    'every problem at once',
  )

  // vite.config.ts loads the values with loadEnv, where the environment wins over .env files.
  const { default: config } = await import('../vite.config.ts')
  const build = { command: 'build', mode: 'production', isSsrBuild: false, isPreview: false }
  const restore = stubEnv({ RENDER: undefined, ...ready, VITE_GOOGLE_MAP_ID: 'DEMO_MAP_ID' })
  try {
    assert.ok(config(build).plugins, 'local and CI builds are not checked')
    process.env.RENDER = 'true'
    assert.throws(() => config(build), /VITE_GOOGLE_MAP_ID must be/)
    assert.ok(config({ ...build, command: 'serve' }).plugins, 'nor is the dev server')
    process.env.VITE_GOOGLE_MAP_ID = ready.VITE_GOOGLE_MAP_ID
    assert.ok(config(build).plugins)
  } finally {
    restore()
  }
})
