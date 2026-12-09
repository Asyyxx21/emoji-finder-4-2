'use strict';

/**
 * Проверка реального формата изображения по сигнатуре первых байтов.
 *
 * Расширение файла и HTTP-заголовок Content-Type контролируются клиентом,
 * поэтому доверять им нельзя. Сигнатура (magic bytes) находится внутри самого
 * файла и не меняется при простом переименовании.
 */

const MIN_SIGNATURE_LENGTH = 12;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function toBuffer(value) {
  if (Buffer.isBuffer(value)) {
    return value;
  }

  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }

  return null;
}

function isJpeg(buffer) {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function isPng(buffer) {
  return buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE);
}

function isWebp(buffer) {
  if (buffer.length < MIN_SIGNATURE_LENGTH) {
    return false;
  }

  // RIFF-контейнер используют также WAV и AVI, поэтому одной проверки RIFF мало.
  // Формат WebP подтверждает только сочетание RIFF в байтах 0..3 и WEBP в 8..11.
  return (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

/**
 * Определяет формат изображения по первым байтам буфера.
 *
 * @param {Buffer|Uint8Array} input сырые байты файла
 * @returns {'jpeg'|'png'|'webp'|null} формат или null для пустых,
 *   слишком коротких и неизвестных данных
 */
function detectImageFormat(input) {
  const buffer = toBuffer(input);

  // Пустой/слишком короткий буфер не может содержать ни одну из сигнатур.
  // Возвращаем null вместо исключения: это обычный результат валидации.
  if (!buffer || buffer.length < MIN_SIGNATURE_LENGTH) {
    return null;
  }

  if (isJpeg(buffer)) {
    return 'jpeg';
  }

  if (isPng(buffer)) {
    return 'png';
  }

  if (isWebp(buffer)) {
    return 'webp';
  }

  return null;
}

module.exports = {
  MIN_SIGNATURE_LENGTH,
  detectImageFormat,
  isJpeg,
  isPng,
  isWebp
};
