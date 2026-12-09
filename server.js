'use strict';

const express = require('express');
const multer = require('multer');
const fs = require('node:fs/promises');
const path = require('node:path');

const { detectImageFormat } = require('./utils/magicBytes');
const {
  processImage,
  MediaValidationError,
  MAX_WATERMARK_LENGTH
} = require('./services/mediaService');
const { ManifestStore } = require('./services/manifestStore');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : path.join(__dirname, 'uploads');

const MAX_FILE_SIZE = 5 * 1024 * 1024;

if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  throw new Error(`Некорректный PORT: ${process.env.PORT}`);
}

const app = express();
const manifestStore = new ManifestStore(UPLOAD_DIR);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 1,
    fields: 4,
    fieldSize: 2048
  }
});

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function ensureUploads() {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
}

async function safeUnlink(filePath) {
  // На Windows файл может быть кратковременно занят antivirus/индексатором
  // или libvips сразу после чтения. Несколько повторов делают DELETE устойчивым.
  const retryableCodes = new Set(['EBUSY', 'EPERM', 'EACCES']);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await fs.unlink(filePath);
      return;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return;
      }

      if (!retryableCodes.has(error.code) || attempt === 5) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value)
  );
}

function isManifestRequest(rawPath) {
  let current = String(rawPath);

  // express.static декодирует URL; проверяем и исходный, и декодированный путь,
  // чтобы manifest.json нельзя было получить как manifest%2Ejson.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (path.basename(current).toLowerCase() === 'manifest.json') {
      return true;
    }

    try {
      current = decodeURIComponent(current);
    } catch {
      return true;
    }
  }

  return path.basename(current).toLowerCase() === 'manifest.json';
}

app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );
  next();
});

// Реестр лежит внутри uploads, но не должен быть доступен по HTTP.
app.use(
  '/uploads',
  (req, res, next) => {
    if (isManifestRequest(req.path)) {
      return res.status(404).json({ error: 'Файл не найден' });
    }
    next();
  },
  express.static(UPLOAD_DIR, {
    index: false,
    dotfiles: 'deny',
    maxAge: '1y',
    immutable: true
  })
);

app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'node-media-pipeline' });
});

app.post(
  '/api/images',
  upload.single('image'),
  asyncHandler(async (req, res) => {
    if (!req.file || !Buffer.isBuffer(req.file.buffer)) {
      return res.status(400).json({
        error: 'Файл не передан. Используйте поле формы "image"'
      });
    }

    const format = detectImageFormat(req.file.buffer);

    if (!format) {
      return res.status(400).json({
        error: 'Файл не является допустимым изображением (JPEG, PNG или WebP)',
        code: 'UNSUPPORTED_FORMAT'
      });
    }

    const image = await processImage(req.file.buffer, {
      watermarkText: req.body.watermark,
      quality: req.body.quality,
      uploadDir: UPLOAD_DIR
    });

    const record = {
      ...image,
      createdAt: new Date().toISOString()
    };

    try {
      await manifestStore.add(record);
    } catch (error) {
      // Если реестр записать не удалось, не оставляем бесхозные файлы.
      await Promise.allSettled([
        safeUnlink(path.join(UPLOAD_DIR, image.thumbName)),
        safeUnlink(path.join(UPLOAD_DIR, image.fullName))
      ]);
      throw error;
    }

    return res.status(201).json({
      ok: true,
      image: record
    });
  })
);

app.get(
  '/api/images',
  asyncHandler(async (req, res) => {
    const images = await manifestStore.list();

    res.json({
      ok: true,
      count: images.length,
      images
    });
  })
);

app.delete(
  '/api/images/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;

    if (!isUuid(id)) {
      return res.status(404).json({ error: 'Изображение не найдено' });
    }

    const image = await manifestStore.get(id);

    if (!image) {
      return res.status(404).json({ error: 'Изображение не найдено' });
    }

    // Пути собираются из проверенного UUID, а не из данных манифеста:
    // это исключает path traversal даже при повреждённом/подменённом manifest.json.
    await safeUnlink(path.join(UPLOAD_DIR, `${id}-thumb.webp`));
    await safeUnlink(path.join(UPLOAD_DIR, `${id}-full.webp`));
    await manifestStore.remove(id);

    return res.json({ ok: true, id });
  })
);

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API-маршрут не найден' });
});

app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

app.use((req, res) => {
  res.status(404).type('text/plain').send('404 — страница не найдена');
});

// Обязательно 4 аргумента, иначе Express не считает middleware error-handling.
app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: 'Файл превышает лимит 5 МБ',
        code: error.code
      });
    }

    const messages = {
      LIMIT_FILE_COUNT: 'Можно загрузить только один файл',
      LIMIT_UNEXPECTED_FILE: 'Неожиданное поле файла. Используйте поле "image"',
      LIMIT_FIELD_VALUE: `Слишком длинное текстовое поле (водяной знак — до ${MAX_WATERMARK_LENGTH} символов)`,
      LIMIT_FIELD_COUNT: 'Слишком много полей формы',
      LIMIT_PART_COUNT: 'Слишком много частей формы'
    };

    return res.status(400).json({
      error: messages[error.code] || `Ошибка загрузки: ${error.code}`,
      code: error.code
    });
  }

  if (error instanceof MediaValidationError || error.statusCode === 400) {
    return res.status(error.statusCode || 400).json({
      error: error.message,
      code: error.code || 'VALIDATION_ERROR'
    });
  }

  if (error.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Запрос слишком большой' });
  }

  console.error('[media-pipeline]', error);

  return res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

async function start() {
  await ensureUploads();

  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, HOST, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : PORT;

      console.log(`Media pipeline запущен: http://${HOST}:${actualPort}`);
      console.log(`Каталог загрузок: ${UPLOAD_DIR}`);
      resolve(server);
    });

    server.once('error', reject);
  });
}

if (require.main === module) {
  start()
    .then((server) => {
      let shuttingDown = false;

      const shutdown = (signal) => {
        if (shuttingDown) {
          return;
        }

        shuttingDown = true;
        console.log(`\n${signal}: останавливаю сервер...`);
        server.close(() => process.exit(0));

        setTimeout(() => process.exit(1), 5000).unref();
      };

      process.on('SIGINT', () => shutdown('SIGINT'));
      process.on('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch((error) => {
      console.error('Не удалось запустить сервер:', error);
      process.exit(1);
    });
}

module.exports = {
  app,
  start,
  ensureUploads,
  manifestStore,
  UPLOAD_DIR,
  PUBLIC_DIR,
  MAX_FILE_SIZE
};
