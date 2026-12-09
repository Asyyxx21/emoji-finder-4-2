'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const PROJECT_ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures');
const TEST_UPLOAD_DIR = path.join(PROJECT_ROOT, '.test-uploads');

process.env.UPLOAD_DIR = TEST_UPLOAD_DIR;
process.env.PORT = '0';

const { detectImageFormat } = require('../utils/magicBytes');
const { app, ensureUploads } = require('../server');

let server;
let baseUrl;

function formWithImage(buffer, filename, type, fields = {}) {
  const form = new FormData();
  form.append('image', new Blob([buffer], { type }), filename);

  for (const [key, value] of Object.entries(fields)) {
    form.append(key, String(value));
  }

  return form;
}

async function listUploadFiles() {
  try {
    return await fs.readdir(TEST_UPLOAD_DIR);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

before(async () => {
  await fs.rm(TEST_UPLOAD_DIR, { recursive: true, force: true });
  await ensureUploads();

  server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });

  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }

  await fs.rm(TEST_UPLOAD_DIR, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100
  });
});

test('magic bytes: короткие буферы и WebP', () => {
  assert.equal(detectImageFormat(Buffer.alloc(0)), null);
  assert.equal(detectImageFormat(Buffer.alloc(11)), null);
  assert.equal(detectImageFormat(Buffer.from('plain text fake.jpg')), null);

  const webp = Buffer.alloc(16);
  webp.write('RIFF', 0, 'ascii');
  webp.write('WEBP', 8, 'ascii');
  assert.equal(detectImageFormat(webp), 'webp');

  const wav = Buffer.alloc(16);
  wav.write('RIFF', 0, 'ascii');
  wav.write('WAVE', 8, 'ascii');
  assert.equal(detectImageFormat(wav), null);
});

test('полный сценарий медиа-пайплайна', async (t) => {
  const uploadedIds = [];

  await t.test('поддельный fake.jpg отклоняется со статусом 400 и не создаёт файлов', async () => {
    const fake = await fs.readFile(path.join(FIXTURES, 'fake.jpg'));
    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(fake, 'fake.jpg', 'image/jpeg')
    });
    const payload = await response.json();

    assert.equal(response.status, 400);
    assert.match(payload.error, /допустимым изображением/);
    assert.deepEqual(await listUploadFiles(), []);
  });

  await t.test('WAV с контейнером RIFF отклоняется: проверяется WEBP в байтах 8..11', async () => {
    const wav = Buffer.alloc(64);
    wav.write('RIFF', 0, 'ascii');
    wav.write('WAVE', 8, 'ascii');

    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(wav, 'sound.jpg', 'image/jpeg')
    });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /допустимым изображением/);
  });

  await t.test('настоящий JPEG обрабатывается, получает UUID и две WebP-версии', async () => {
    const image = await fs.readFile(path.join(FIXTURES, 'demo-1.jpg'));
    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(image, 'моё фото & <test>.jpg', 'image/jpeg', {
        watermark: 'Test & <logo>',
        quality: 80
      })
    });
    const payload = await response.json();

    assert.equal(response.status, 201);
    assert.equal(payload.ok, true);

    const result = payload.image;
    uploadedIds.push(result.id);

    assert.match(result.id, /^[0-9a-f-]{36}$/i);
    assert.equal(result.originalFormat, 'jpeg');
    assert.equal(result.quality, 80);
    assert.equal(result.watermarkText, 'Test & <logo>');
    assert.equal(result.originalWidth, 1800);
    assert.equal(result.originalHeight, 1200);
    assert.equal(result.width, 1200);
    assert.equal(result.height, 800);
    assert.equal(result.thumbWidth, 300);
    assert.equal(result.thumbHeight, 300);
    assert.ok(result.outputBytes > 0);
    assert.ok(result.thumbBytes > 0);
    assert.ok(result.compressionPercent > 0);
    assert.match(result.fullUrl, /^\/uploads\/[0-9a-f-]+-full\.webp$/i);
    assert.match(result.thumbUrl, /^\/uploads\/[0-9a-f-]+-thumb\.webp$/i);

    const files = await listUploadFiles();
    assert.ok(files.includes(`${result.id}-thumb.webp`));
    assert.ok(files.includes(`${result.id}-full.webp`));
    assert.ok(files.includes('manifest.json'));

    const fullPath = path.join(TEST_UPLOAD_DIR, `${result.id}-full.webp`);
    // Читаем файл в Buffer: на Windows sharp(path) может держать дескриптор
    // до завершения процесса, что мешает последующему DELETE в этом же тесте.
    const metadata = await sharp(await fs.readFile(fullPath)).metadata();
    assert.equal(metadata.format, 'webp');
    assert.equal(metadata.width, 1200);
    assert.equal(metadata.height, 800);
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.orientation, undefined);
  });

  await t.test('второе изображение добавляется в начало реестра', async () => {
    const image = await fs.readFile(path.join(FIXTURES, 'demo-2.jpg'));
    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(image, 'second.png', 'image/png', { quality: 55 })
    });
    const payload = await response.json();

    assert.equal(response.status, 201);
    uploadedIds.push(payload.image.id);

    const listResponse = await fetch(`${baseUrl}/api/images`);
    const list = await listResponse.json();

    assert.equal(listResponse.status, 200);
    assert.equal(listResponse.headers.get('content-type').includes('application/json'), true);
    assert.equal(list.count, 2);
    assert.equal(list.images[0].id, payload.image.id);
    assert.equal(list.images[1].id, uploadedIds[0]);
  });

  await t.test('файл больше 5 МБ перехватывается MulterError со статусом 413', async () => {
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1024, 0);
    Buffer.from([0xff, 0xd8, 0xff]).copy(oversized);

    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(oversized, 'too-big.jpg', 'image/jpeg')
    });
    const payload = await response.json();

    assert.equal(response.status, 413);
    assert.equal(payload.code, 'LIMIT_FILE_SIZE');
    assert.match(payload.error, /5 МБ/);
  });

  await t.test('битые байты с сигнатурой JPEG не проходят декодирование sharp', async () => {
    const broken = Buffer.alloc(256, 0x11);
    broken[0] = 0xff;
    broken[1] = 0xd8;
    broken[2] = 0xff;

    const beforeFiles = await listUploadFiles();
    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(broken, 'broken.jpg', 'image/jpeg')
    });

    assert.equal(response.status, 400);
    const afterFiles = await listUploadFiles();
    assert.deepEqual(afterFiles.sort(), beforeFiles.sort());
  });

  await t.test('manifest.json не раздаётся через /uploads, включая URL-кодирование', async () => {
    const direct = await fetch(`${baseUrl}/uploads/manifest.json`);
    assert.equal(direct.status, 404);

    const encodedDot = await fetch(`${baseUrl}/uploads/manifest%2Ejson`);
    assert.equal(encodedDot.status, 404);

    const encodedName = await fetch(`${baseUrl}/uploads/%6Danifest.json`);
    assert.equal(encodedName.status, 404);
  });

  await t.test('DELETE удаляет оба файла и запись из реестра', async () => {
    const id = uploadedIds[0];
    const response = await fetch(`${baseUrl}/api/images/${id}`, { method: 'DELETE' });

    assert.equal(response.status, 200);
    assert.equal((await response.json()).id, id);

    const files = await listUploadFiles();
    assert.equal(files.includes(`${id}-thumb.webp`), false);
    assert.equal(files.includes(`${id}-full.webp`), false);

    const listResponse = await fetch(`${baseUrl}/api/images`);
    const list = await listResponse.json();
    assert.equal(list.count, 1);
    assert.equal(list.images.some((image) => image.id === id), false);
  });

  await t.test('DELETE несуществующего id возвращает 404', async () => {
    const response = await fetch(
      `${baseUrl}/api/images/00000000-0000-4000-8000-000000000000`,
      { method: 'DELETE' }
    );

    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /не найдено/i);
  });

  await t.test('качество вне диапазона 30..95 отклоняется', async () => {
    const image = await fs.readFile(path.join(FIXTURES, 'demo-3.jpg'));
    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(image, 'quality.jpg', 'image/jpeg', { quality: 200 })
    });

    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'INVALID_QUALITY');
  });

  await t.test('EXIF Orientation 6: фото физически поворачивается и не остаётся на боку', async () => {
    const source = await sharp({
      create: {
        width: 800,
        height: 400,
        channels: 3,
        background: '#c84b31'
      }
    })
      .jpeg()
      .toBuffer();

    const oriented = await sharp(source)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();

    const response = await fetch(`${baseUrl}/api/images`, {
      method: 'POST',
      body: formWithImage(oriented, 'portrait.jpg', 'image/jpeg', {
        watermark: 'Поворот',
        quality: 80
      })
    });
    const payload = await response.json();

    assert.equal(response.status, 201);
    assert.equal(payload.image.originalWidth, 400);
    assert.equal(payload.image.originalHeight, 800);
    assert.equal(payload.image.width, 400);
    assert.equal(payload.image.height, 800);

    const fullBytes = await fs.readFile(
      path.join(TEST_UPLOAD_DIR, `${payload.image.id}-full.webp`)
    );
    const metadata = await sharp(fullBytes).metadata();
    assert.equal(metadata.orientation, undefined);
    assert.equal(metadata.exif, undefined);

    const deleteResponse = await fetch(`${baseUrl}/api/images/${payload.image.id}`, {
      method: 'DELETE'
    });
    assert.equal(deleteResponse.status, 200);
  });
});
