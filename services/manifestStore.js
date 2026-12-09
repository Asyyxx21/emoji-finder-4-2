'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

/**
 * Небольшое хранилище реестра изображений в uploads/manifest.json.
 * Все операции сериализуются, а запись выполняется через временный файл + rename,
 * чтобы не оставить повреждённый JSON при параллельных запросах.
 */
class ManifestStore {
  constructor(uploadDir) {
    this.uploadDir = path.resolve(uploadDir);
    this.manifestPath = path.join(this.uploadDir, 'manifest.json');
    this.queue = Promise.resolve();
  }

  async ensureDirectory() {
    await fs.mkdir(this.uploadDir, { recursive: true });
  }

  /**
   * Выполняет операцию строго после предыдущей операции над манифестом.
   */
  withLock(task) {
    const result = this.queue.then(task, task);
    this.queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  async readFromDisk() {
    let raw;

    try {
      raw = await fs.readFile(this.manifestPath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }

    try {
      const parsed = JSON.parse(raw);

      if (Array.isArray(parsed)) {
        return parsed;
      }

      if (parsed && Array.isArray(parsed.images)) {
        return parsed.images;
      }

      throw new Error('Корень manifest.json должен быть массивом или объектом { images: [] }');
    } catch (error) {
      const manifestError = new Error(
        `Не удалось прочитать реестр uploads/manifest.json: ${error.message}`
      );
      manifestError.code = 'MANIFEST_CORRUPTED';
      manifestError.statusCode = 500;
      throw manifestError;
    }
  }

  async writeToDisk(images) {
    await this.ensureDirectory();

    const temporaryPath = `${this.manifestPath}.${process.pid}.${Date.now()}.tmp`;
    const payload = `${JSON.stringify(images, null, 2)}\n`;

    await fs.writeFile(temporaryPath, payload, 'utf8');
    await fs.rename(temporaryPath, this.manifestPath);
  }

  async list() {
    return this.withLock(async () => {
      const images = await this.readFromDisk();

      return images
        .filter((image) => image && typeof image === 'object' && typeof image.id === 'string')
        .sort((left, right) => {
          const leftTime = Date.parse(left.createdAt) || 0;
          const rightTime = Date.parse(right.createdAt) || 0;
          return rightTime - leftTime;
        });
    });
  }

  async get(id) {
    return this.withLock(async () => {
      const images = await this.readFromDisk();
      return images.find((image) => image.id === id) || null;
    });
  }

  async add(record) {
    return this.withLock(async () => {
      const images = await this.readFromDisk();
      const withoutDuplicate = images.filter((image) => image.id !== record.id);

      withoutDuplicate.unshift(record);
      await this.writeToDisk(withoutDuplicate);

      return record;
    });
  }

  async remove(id) {
    return this.withLock(async () => {
      const images = await this.readFromDisk();
      const index = images.findIndex((image) => image.id === id);

      if (index === -1) {
        return null;
      }

      const [removed] = images.splice(index, 1);
      await this.writeToDisk(images);

      return removed;
    });
  }
}

module.exports = { ManifestStore };
