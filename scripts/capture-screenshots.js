'use strict';

/**
 * Создаёт три скриншота для отчёта через Chrome DevTools Protocol.
 *
 * Требования:
 *   - Chrome запущен с --remote-debugging-port=9333;
 *   - сервер приложения запущен на http://127.0.0.1:3107;
 *   - в uploads/ пока нет изображений (скриншот ошибки — на пустой галерее).
 *
 * Запуск: node scripts/capture-screenshots.js
 */

const fs = require('node:fs/promises');
const path = require('node:path');

const CDP_HTTP = process.env.CDP_HTTP || 'http://127.0.0.1:9333';
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:3107';
const OUTPUT_DIR = path.join(__dirname, '..', 'docs', 'screenshots');
const FIXTURES = path.join(__dirname, '..', 'test', 'fixtures');

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

class CdpClient {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const socket = new WebSocket(this.webSocketUrl);
      this.socket = socket;

      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });

      socket.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);

        if (message.id && this.pending.has(message.id)) {
          const { resolve: resolveRequest, reject: rejectRequest } = this.pending.get(message.id);
          this.pending.delete(message.id);

          if (message.error) {
            rejectRequest(new Error(`${message.error.message} (${message.error.code})`));
          } else {
            resolveRequest(message.result);
          }
          return;
        }

        if (message.method) {
          const callbacks = this.listeners.get(message.method);

          if (callbacks) {
            callbacks.forEach((callback) => callback(message.params));
          }
        }
      });
    });
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));

      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 30_000).unref();
    });
  }

  on(method, callback) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, new Set());
    }
    this.listeners.get(method).add(callback);
  }

  waitForEvent(method, timeout = 15_000) {
    return new Promise((resolve, reject) => {
      const callback = (params) => {
        clearTimeout(timer);
        this.listeners.get(method).delete(callback);
        resolve(params);
      };

      const timer = setTimeout(() => {
        this.listeners.get(method).delete(callback);
        reject(new Error(`CDP event timeout: ${method}`));
      }, timeout);

      this.on(method, callback);
    });
  }

  close() {
    if (this.socket) {
      this.socket.close();
    }
  }
}

async function createTarget() {
  const response = await fetch(`${CDP_HTTP}/json/new?about:blank`, { method: 'PUT' });

  if (!response.ok) {
    throw new Error(`Не удалось создать вкладку Chrome: HTTP ${response.status}`);
  }

  return response.json();
}

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const target = await createTarget();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();

  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Network.enable');
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 1140,
    deviceScaleFactor: 1,
    mobile: false
  });

  const evaluate = async (expression, awaitPromise = false) => {
    const result = await client.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true
    });

    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'Ошибка выполнения JavaScript');
    }

    return result.result.value;
  };

  const waitFor = async (expression, timeout = 20_000) => {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeout) {
      if (await evaluate(expression)) {
        return;
      }
      await sleep(120);
    }

    throw new Error(`Не дождались условия: ${expression}`);
  };

  const navigate = async (url) => {
    const loaded = client.waitForEvent('Page.loadEventFired');
    await client.send('Page.navigate', { url });
    await loaded;
    await waitFor("document.readyState === 'complete'");
    await sleep(500);
  };

  const screenshot = async (filename) => {
    const { data } = await client.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false
    });

    const outputPath = path.join(OUTPUT_DIR, filename);
    await fs.writeFile(outputPath, Buffer.from(data, 'base64'));
    console.log(`Скриншот: ${outputPath}`);
  };

  const setFile = async (filename) => {
    const documentNode = await client.send('DOM.getDocument', { depth: -1, pierce: true });
    const inputNode = await client.send('DOM.querySelector', {
      nodeId: documentNode.root.nodeId,
      selector: '#image-file'
    });

    await client.send('DOM.setFileInputFiles', {
      nodeId: inputNode.nodeId,
      files: [path.join(FIXTURES, filename)]
    });

    await evaluate("document.getElementById('image-file').dispatchEvent(new Event('change', { bubbles: true }))");
  };

  const upload = async (filename, watermark, quality, expectedCount) => {
    await setFile(filename);
    await evaluate(`(() => {
      const watermark = document.getElementById('watermark');
      watermark.value = ${JSON.stringify(watermark)};
      watermark.dispatchEvent(new Event('input', { bubbles: true }));

      const quality = document.getElementById('quality');
      quality.value = ${JSON.stringify(String(quality))};
      quality.dispatchEvent(new Event('input', { bubbles: true }));

      document.getElementById('submit-button').click();
      return true;
    })()`);

    await waitFor(
      `document.querySelectorAll('#gallery-grid .image-card').length === ${expectedCount} && !document.getElementById('submit-button').disabled`,
      30_000
    );
    await sleep(600);
  };

  try {
    await navigate(APP_URL);
    await waitFor("document.getElementById('upload-form') !== null");
    await evaluate("document.documentElement.style.scrollBehavior = 'auto'; true");

    // 1. Поддельный fake.jpg: ошибка на странице + статус 400 в журнале ответа.
    await setFile('fake.jpg');
    await evaluate("document.getElementById('submit-button').click()");
    await waitFor(
      "!document.getElementById('form-message').hidden && document.getElementById('form-message').classList.contains('error') && document.getElementById('form-message').textContent.includes('400')",
      15_000
    );
    await sleep(400);
    await screenshot('01-fake-file-400.png');

    // 2. Загружаем три настоящих изображения и снимаем галерею.
    await upload('demo-1.jpg', 'NORTH / 01', 78, 1);
    await upload('demo-2.jpg', 'FORM & GRID', 82, 2);
    await upload('demo-3.jpg', 'DUNE 03', 74, 3);

    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false
    });

    // Ждём применения нового viewport, иначе браузер ограничит scroll
    // старым значением максимальной прокрутки.
    await sleep(600);

    const scrollToGallery = `(() => {
      const section = document.getElementById('gallery');
      window.scrollTo(0, section.offsetTop);
      return Math.round(window.scrollY);
    })()`;

    await evaluate(scrollToGallery);
    await sleep(500);
    await evaluate(scrollToGallery);

    await waitFor(
      "Array.from(document.querySelectorAll('#gallery-grid img')).length === 3 && Array.from(document.querySelectorAll('#gallery-grid img')).every((image) => image.complete && image.naturalWidth > 0)",
      15_000
    );
    await sleep(800);
    await evaluate(scrollToGallery);
    await sleep(250);
    await screenshot('02-gallery.png');

    // 3. Открываем полную версию с водяным знаком.
    const fullUrl = await evaluate(
      `fetch('/api/images').then((response) => response.json()).then((payload) => payload.images[0].fullUrl)`,
      true
    );

    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false
    });
    await navigate(APP_URL + fullUrl);
    await waitFor("document.readyState === 'complete'");
    await sleep(600);
    await screenshot('03-full-watermark.png');
  } finally {
    client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
