# Node Media Pipeline

Практическая работа №4.2: **безопасная загрузка файлов, magic bytes и медиа-пайплайн на multer + sharp**.

Сервис принимает изображение через `multipart/form-data`, проверяет реальный формат по сигнатуре байтов, перекодирует файл через sharp, удаляет EXIF/GPS, применяет EXIF-ориентацию, создаёт квадратное превью и оптимизированную WebP-версию с SVG-водяным знаком. На диске файлы получают случайные UUID-имена; исходное имя пользователя не используется.

![Галерея обработанных изображений](docs/screenshots/02-gallery.png)

## Быстрый старт

Требования: **Node.js 20.9+** (рекомендуется LTS 22/24; проверено на Node.js 24), npm. Версия sharp 0.35.6 выбрана как исправленная с точки зрения безопасности; `npm audit --omit=dev` не находит уязвимостей.

```bash
npm install
npm start
```

Откройте <http://127.0.0.1:3000>. Порт можно изменить:

```bash
PORT=3107 npm start
```

В PowerShell:

```powershell
$env:PORT=3107; npm start
```

Папка `uploads/` создаётся автоматически при старте и исключена из Git. При первом запросе там появится `manifest.json`.

### Тестовые файлы

В `test/fixtures/` уже лежат готовые материалы:

| Файл | Назначение |
|---|---|
| `fake.jpg` | Текст с расширением `.jpg` — должен получить **400** |
| `demo-1.jpg` | 1800 × 1200, пейзаж |
| `demo-2.jpg` | 1800 × 1200, геометрическая композиция |
| `demo-3.jpg` | 1800 × 1200, пустыня |

Перегенерировать их можно командой:

```bash
npm run demo:assets
```

## Проверка

```bash
npm test
```

Встроенный smoke-тест поднимает приложение на случайном порту и проверяет 13 сценариев:

- пустой/короткий буфер, текст и WAV с `RIFF` не определяются как изображение;
- `fake.jpg` → 400, в `uploads/` ничего не появляется;
- настоящий JPEG → 201, обе WebP-версии, отсутствие EXIF;
- второе изображение попадает в начало `manifest.json`;
- JPEG с EXIF Orientation 6 физически поворачивается в 400 × 800;
- файл больше 5 МБ → 413 `LIMIT_FILE_SIZE`;
- битые байты с сигнатурой JPEG → 400 без «сиротских» файлов;
- `manifest.json` не раздаётся через `/uploads`;
- `DELETE` удаляет оба файла и запись;
- несуществующий `id` → 404;
- качество вне диапазона 30–95 → 400.

Ожидаемый результат: `pass 13`, `fail 0`.

## API

### `POST /api/images`

`multipart/form-data`:

| Поле | Обязательно | Описание |
|---|---|---|
| `image` | да | JPEG, PNG или WebP, не более 5 МБ |
| `watermark` | нет | текст водяного знака, обрезается до 30 символов |
| `quality` | нет | целое число 30–95, по умолчанию 80 |

Успех — `201 Created`:

```json
{
  "ok": true,
  "image": {
    "id": "0a5f5e3a-6d5e-4d6e-8f4b-5f3f4f0d4d8c",
    "originalFormat": "jpeg",
    "originalBytes": 143229,
    "outputBytes": 9222,
    "thumbBytes": 1494,
    "savedBytes": 134007,
    "compressionPercent": 93.6,
    "originalWidth": 1800,
    "originalHeight": 1200,
    "width": 1200,
    "height": 800,
    "thumbWidth": 300,
    "thumbHeight": 300,
    "quality": 80,
    "watermarkText": "MEDIA LAB",
    "thumbName": "0a5f5e3a-...-thumb.webp",
    "fullName": "0a5f5e3a-...-full.webp",
    "thumbUrl": "/uploads/0a5f5e3a-...-thumb.webp",
    "fullUrl": "/uploads/0a5f5e3a-...-full.webp",
    "createdAt": "2026-12-09T19:00:00.000Z"
  }
}
```

Ошибки:

```json
{ "error": "Файл не является допустимым изображением (JPEG, PNG или WebP)", "code": "UNSUPPORTED_FORMAT" }
```

| Статус | Причина |
|---|---|
| `400` | нет файла, подделка, битое изображение, неверное качество |
| `413` | размер файла больше 5 МБ |
| `500` | внутренняя ошибка / повреждённый `manifest.json` |

### `GET /api/images`

Возвращает `{ ok, count, images }`, новые изображения первыми.

### `DELETE /api/images/:id`

Удаляет `<id>-thumb.webp`, `<id>-full.webp` и запись из реестра. Для несуществующего или невалидного `id` — `404`.

## Структура

```text
node-media-pipeline/
  utils/
    magicBytes.js       # JPEG / PNG / WebP по первым байтам
  services/
    mediaService.js     # rotate, resize, WebP, SVG-водяной знак
    manifestStore.js    # атомарный реестр uploads/manifest.json
  public/
    index.html          # форма, ошибки, галерея, удаление
  scripts/
    create-demo-assets.js
    capture-screenshots.js
  test/
    fixtures/           # fake.jpg и три демо-изображения
    smoke.test.js
  docs/
    screenshots/        # три основных скриншота + бонус Network
    REPORT.md
  uploads/              # создаётся при старте, в Git не попадает
  .gitignore
  package.json
  server.js
```

## Как устроена защита

### 1. multer: память и лимиты

```js
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 }
});
```

Файл не пишется на диск до полной проверки. `MulterError` перехватывается отдельным error-middleware с четырьмя аргументами; `LIMIT_FILE_SIZE` возвращает `413`.

### 2. Magic bytes, а не расширение

`detectImageFormat(buffer)`:

- безопасно возвращает `null` для пустого буфера или буфера короче 12 байт;
- JPEG — `FF D8 FF`;
- PNG — `89 50 4E 47 0D 0A 1A 0A`;
- WebP — одновременно `RIFF` в байтах 0..3 **и** `WEBP` в байтах 8..11.

Проверка только `RIFF` пропустила бы WAV/AVI, поэтому проверяются оба фрагмента. При `null` маршрут сразу возвращает `400`, не запуская sharp.

### 3. Полное перекодирование

Даже если сигнатура совпала, sharp декодирует изображение и собирает файл заново. Битые/усечённые файлы падают на декодировании и дают `400`. Дополнительно задан `limitInputPixels: 40_000_000` — защита от decompression bomb.

### 4. EXIF, GPS и ориентация

```js
sharp(buffer).rotate(); // физически применяет EXIF Orientation
```

Без аргументов `.rotate()` поворачивает пиксели по EXIF, после чего метаданные не переносятся в выходной WebP. Проверено тестом: у результата `exif` и `orientation` отсутствуют.

### 5. Уникальные имена и безопасное удаление

```js
const id = crypto.randomUUID();
```

На диске только `<uuid>-thumb.webp` и `<uuid>-full.webp`. `req.file.originalname` не используется. При удалении путь собирается из проверенного UUID, а не из данных манифеста, — это исключает path traversal даже при подменённом `manifest.json`. `manifest.json` закрыт от HTTP-раздачи.

### 6. SVG-водяной знак

- XML-спецсимволы (`& < > " '`) экранируются;
- текст ограничен 30 символами;
- размеры SVG вычисляются от фактических размеров итоговой картинки, поэтому ошибка `Image to composite must have same dimensions or smaller` невозможна;
- для слишком маленьких изображений (< 24 × 18) водяной знак пропускается, чтобы не ломать пайплайн.

### 7. Атомарный реестр

`manifest.json` читается и пишется через очередь операций; запись идёт во временный файл и `rename`. Параллельные POST/DELETE не перетирают друг друга.

## Скриншоты

### 1. Поддельный `fake.jpg`: ошибка в интерфейсе и HTTP 400

![Поддельный файл — 400](docs/screenshots/01-fake-file-400.png)

Под формой виден журнал ответа: `POST /api/images` → **400**. В DevTools → Network этот же запрос также имеет статус `400`, а `uploads/` остаётся пустой.

### 1a. Вкладка Network (дополнительно)

![Network: 400](docs/screenshots/04-network-400.png)

Фильтр `method:POST status-code:400` оставляет единственный запрос `images` со статусом **400**.

### 2. Галерея

![Галерея](docs/screenshots/02-gallery.png)

Видны превью, исходный формат, размер «было → стало», процент экономии, водяной знак и кнопки удаления.

### 3. Полная версия `-full.webp` с водяным знаком

![Полная версия](docs/screenshots/03-full-watermark.png)

## Ответы на вопросы для самопроверки

1. **Почему нельзя сохранять под `req.file.originalname`?**  
   В имени могут быть битая кириллица, пробелы, `../`, одинаковые имена от разных пользователей. Это даёт конфликты, перезапись чужих файлов и path traversal. UUID исключает всё это.

2. **Чем `req.file.mimetype` отличается от magic bytes?**  
   `mimetype` присылает клиент (браузер — по расширению), его можно подделать через curl/Postman. Magic bytes — байты самого файла; переименование их не меняет.

3. **Зачем перекодировать через sharp после magic bytes?**  
   Сигнатура подтверждает только начало файла. Внутри может быть повреждённый или полиглотный файл со скрытыми данными. sharp декодирует пиксели и собирает новый WebP без EXIF, встроенных скриптов и «хвостов».

4. **Зачем `.rotate()` без аргументов?**  
   Он применяет EXIF Orientation к пикселям. Если просто удалить EXIF, вертикальные фото смартфонов лягут на бок. `.rotate()` сохраняет правильный визуальный поворот и позволяет безопасно выбросить метаданные.

5. **Какие риски несут EXIF-метаданные?**  
   GPS-координаты, модель камеры, серийный номер, дата съёмки. По ним можно определить место жительства/работы и другие чувствительные данные.

6. **Почему в fetch с FormData нельзя вручную задавать `Content-Type`?**  
   Браузер должен сам добавить `multipart/form-data; boundary=...`. Если задать заголовок вручную, boundary не появится, и multer не сможет разобрать тело.

## Публикация на GitHub

```bash
git init
git add .
git commit -m "Практическая работа 4.2: media pipeline"
git branch -M main
git remote add origin https://github.com/USERNAME/node-media-pipeline.git
git push -u origin main
```

`.gitignore` уже исключает `node_modules/`, `uploads/`, логи и локальные профили. Скриншоты в `docs/screenshots/` нужно оставить в репозитории.

## Соответствие критериям

| Критерий | Где реализовано |
|---|---|
| multer 5 МБ, `MulterError` → 413, `randomUUID()` | `server.js`, `services/mediaService.js` |
| `utils/magicBytes.js`, подделки → 400 | `utils/magicBytes.js`, `POST /api/images` |
| `.rotate()`, превью 300×300, WebP ≤ 1200 px, SVG-водяной знак | `services/mediaService.js` |
| GET, DELETE с удалением файлов, `manifest.json` | `server.js`, `services/manifestStore.js` |
| Интерфейс без `alert`, репозиторий, 3 скриншота | `public/index.html`, `docs/screenshots/` |
