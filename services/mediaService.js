'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const { detectImageFormat } = require('../utils/magicBytes');

const DEFAULT_QUALITY = 80;
const MIN_QUALITY = 30;
const MAX_QUALITY = 95;
const MAX_WATERMARK_LENGTH = 30;
const FULL_MAX_WIDTH = 1200;
const THUMB_SIZE = 300;
const MAX_INPUT_PIXELS = 40_000_000;

class MediaValidationError extends Error {
  constructor(message, code = 'INVALID_IMAGE') {
    super(message);
    this.name = 'MediaValidationError';
    this.code = code;
    this.statusCode = 400;
  }
}

/**
 * Экранирует XML-спецсимволы, чтобы текст водяного знака не сломал SVG.
 */
function escapeXml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => {
    const entities = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&apos;',
      '"': '&quot;'
    };

    return entities[character];
  });
}

/**
 * Создаёт SVG-слой, гарантированно помещающийся внутри итогового изображения.
 * Без этого sharp выбрасывает: "Image to composite must have same dimensions or smaller".
 */
function createWatermarkSvg(text, imageWidth, imageHeight) {
  const safeWidth = Math.max(1, Math.floor(Number(imageWidth)));
  const safeHeight = Math.max(1, Math.floor(Number(imageHeight)));

  const margin = Math.round(Math.min(safeWidth, safeHeight) * 0.015);
  const availableWidth = Math.max(1, safeWidth - margin * 2);
  const availableHeight = Math.max(1, safeHeight - margin * 2);

  const boxWidth = Math.max(
    1,
    Math.min(380, Math.round(safeWidth * 0.55), availableWidth)
  );
  const boxHeight = Math.max(
    1,
    Math.min(52, Math.round(boxWidth * 0.14), availableHeight)
  );

  const radius = Math.max(0, Math.min(9, Math.round(boxHeight * 0.18)));
  const fontSize = Math.max(5, Math.min(18, Math.round(boxHeight * 0.38)));
  const horizontalPadding = Math.max(4, Math.round(boxWidth * 0.035));

  // Приблизительно ограничиваем строку по ширине бокса, чтобы длинный текст
  // (до 30 символов) не вылезал за пределы подложки.
  const maxChars = Math.max(
    1,
    Math.floor((boxWidth - horizontalPadding * 2) / Math.max(1, fontSize * 0.58))
  );
  const visibleText =
    text.length > maxChars ? `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…` : text;

  const svg = `<svg width="${boxWidth}" height="${boxHeight}" viewBox="0 0 ${boxWidth} ${boxHeight}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="${boxWidth}" height="${boxHeight}" rx="${radius}" fill="rgba(10, 18, 16, 0.62)" />
  <rect x="0.5" y="0.5" width="${Math.max(0, boxWidth - 1)}" height="${Math.max(0, boxHeight - 1)}" rx="${radius}" fill="none" stroke="rgba(255, 255, 255, 0.22)" stroke-width="1" />
  <text x="${Math.round(boxWidth / 2)}" y="${Math.round(boxHeight / 2 + fontSize * 0.35)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="600" fill="rgba(255, 255, 255, 0.94)">${escapeXml(visibleText)}</text>
</svg>`;

  return Buffer.from(svg, 'utf8');
}

function normalizeQuality(value) {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_QUALITY;
  }

  const quality = Number(value);

  if (!Number.isInteger(quality) || quality < MIN_QUALITY || quality > MAX_QUALITY) {
    throw new MediaValidationError(
      `Качество должно быть целым числом от ${MIN_QUALITY} до ${MAX_QUALITY}`,
      'INVALID_QUALITY'
    );
  }

  return quality;
}

function normalizeWatermark(value) {
  if (value === undefined || value === null) {
    return '';
  }

  const normalized = String(value).replace(/\s+/g, ' ').trim();

  // Array.from считает Unicode code points, а не UTF-16 units: эмодзи
  // не разрежется пополам на 30-м символе.
  return Array.from(normalized).slice(0, MAX_WATERMARK_LENGTH).join('');
}

/**
 * Возвращает размеры изображения после автоориентации.
 * Для orientation 5..8 sharp меняет местами width и height.
 */
function getOrientedDimensions(metadata) {
  const orientation = Number(metadata.orientation) || 1;
  const swapAxis = orientation >= 5 && orientation <= 8;

  return {
    width: swapAxis ? metadata.height : metadata.width,
    height: swapAxis ? metadata.width : metadata.height
  };
}

function safeUploadName(id, suffix) {
  return `${id}-${suffix}.webp`;
}

/**
 * Полный медиа-пайплайн: проверка, автоориентация, превью, WebP и водяной знак.
 *
 * @param {Buffer} buffer сырые байты загруженного файла
 * @param {object} [options]
 * @param {string} [options.watermarkText] текст водяного знака (до 30 символов)
 * @param {number|string} [options.quality] качество WebP, 30..95
 * @param {string} [options.uploadDir] каталог для результатов
 * @returns {Promise<object>} метаданные готовых файлов
 */
async function processImage(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new MediaValidationError('Файл пуст или не передан');
  }

  const originalFormat = detectImageFormat(buffer);

  if (!originalFormat) {
    throw new MediaValidationError(
      'Файл не является допустимым изображением (поддерживаются JPEG, PNG и WebP)',
      'UNSUPPORTED_FORMAT'
    );
  }

  const quality = normalizeQuality(options.quality);
  const watermarkText = normalizeWatermark(options.watermarkText);
  const uploadDir = options.uploadDir
    ? path.resolve(options.uploadDir)
    : path.join(__dirname, '..', 'uploads');

  await fs.mkdir(uploadDir, { recursive: true });

  const id = crypto.randomUUID();
  const thumbName = safeUploadName(id, 'thumb');
  const fullName = safeUploadName(id, 'full');
  const thumbPath = path.join(uploadDir, thumbName);
  const fullPath = path.join(uploadDir, fullName);

  let thumbCreated = false;
  let fullCreated = false;

  try {
    const inputOptions = {
      failOn: 'error',
      limitInputPixels: MAX_INPUT_PIXELS,
      animated: false
    };

    // .rotate() без аргументов физически применяет EXIF Orientation к пикселям.
    // После этого метаданные (включая GPS) в выходной WebP не попадают.
    const metadata = await sharp(buffer, inputOptions).rotate().metadata();

    if (!metadata.width || !metadata.height) {
      throw new MediaValidationError('Не удалось определить размеры изображения');
    }

    const originalDimensions = getOrientedDimensions(metadata);

    // Версия 1: квадратная миниатюра 300 × 300.
    const thumbInfo = await sharp(buffer, inputOptions)
      .rotate()
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover', position: 'centre' })
      .webp({ quality: 75, effort: 4 })
      .toFile(thumbPath);

    thumbCreated = true;

    const targetWidth = Math.min(FULL_MAX_WIDTH, originalDimensions.width);
    const targetHeight = Math.max(
      1,
      Math.round((originalDimensions.height * targetWidth) / originalDimensions.width)
    );

    // Версия 2: WebP по ширине не более 1200 px. withoutEnlargement не даёт
    // растягивать маленькие изображения.
    let fullPipeline = sharp(buffer, inputOptions)
      .rotate()
      .resize({
        width: Math.min(FULL_MAX_WIDTH, originalDimensions.width),
        withoutEnlargement: true,
        fit: 'inside'
      });

    if (watermarkText && targetWidth >= 24 && targetHeight >= 18) {
      const watermark = createWatermarkSvg(watermarkText, targetWidth, targetHeight);

      fullPipeline = fullPipeline.composite([
        {
          input: watermark,
          gravity: 'southeast'
        }
      ]);
    }

    const fullInfo = await fullPipeline
      .webp({ quality, effort: 4, smartSubsample: true })
      .toFile(fullPath);

    fullCreated = true;

    const savedBytes = buffer.length - fullInfo.size;
    const compressionPercent = Number(((savedBytes / buffer.length) * 100).toFixed(1));

    return {
      id,
      originalFormat,
      originalBytes: buffer.length,
      outputBytes: fullInfo.size,
      thumbBytes: thumbInfo.size,
      savedBytes,
      compressionPercent,
      originalWidth: originalDimensions.width,
      originalHeight: originalDimensions.height,
      width: fullInfo.width,
      height: fullInfo.height,
      thumbWidth: thumbInfo.width,
      thumbHeight: thumbInfo.height,
      quality,
      watermarkText,
      thumbName,
      fullName,
      thumbUrl: `/uploads/${thumbName}`,
      fullUrl: `/uploads/${fullName}`
    };
  } catch (error) {
    // Не оставляем «сиротские» файлы, если вторая версия не собралась.
    await Promise.allSettled([
      thumbCreated ? fs.unlink(thumbPath) : Promise.resolve(),
      fullCreated ? fs.unlink(fullPath) : Promise.resolve()
    ]);

    if (error instanceof MediaValidationError) {
      throw error;
    }

    const wrapped = new MediaValidationError(
      'Не удалось обработать изображение: файл повреждён или не поддерживается',
      'IMAGE_PROCESSING_FAILED'
    );
    wrapped.cause = error;
    throw wrapped;
  }
}

module.exports = {
  DEFAULT_QUALITY,
  MIN_QUALITY,
  MAX_QUALITY,
  MAX_WATERMARK_LENGTH,
  FULL_MAX_WIDTH,
  THUMB_SIZE,
  MediaValidationError,
  processImage,
  createWatermarkSvg,
  escapeXml,
  normalizeQuality,
  normalizeWatermark,
  getOrientedDimensions
};
