'use strict';

/**
 * Генерирует тестовые материалы без внешних стоковых файлов:
 *   test/fixtures/demo-1.jpg ... demo-3.jpg — крупные JPEG 1800 × 1200;
 *   test/fixtures/fake.jpg — обычный текст с расширением .jpg.
 *
 * Запуск: npm run demo:assets
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const OUTPUT_DIR = path.join(__dirname, '..', 'test', 'fixtures');

const scenes = [
  {
    name: 'demo-1.jpg',
    svg: `
      <svg width="1800" height="1200" viewBox="0 0 1800 1200" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#0b1f2a"/>
            <stop offset="0.46" stop-color="#24505a"/>
            <stop offset="0.78" stop-color="#9b7d72"/>
            <stop offset="1" stop-color="#efb08a"/>
          </linearGradient>
          <linearGradient id="front" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#132b30"/>
            <stop offset="1" stop-color="#071317"/>
          </linearGradient>
          <filter id="soft" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="55"/>
          </filter>
          <filter id="grain">
            <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/>
            <feColorMatrix type="saturate" values="0"/>
          </filter>
        </defs>
        <rect width="1800" height="1200" fill="url(#sky)"/>
        <circle cx="1335" cy="430" r="180" fill="#ffb47e" opacity="0.40" filter="url(#soft)"/>
        <circle cx="1335" cy="430" r="92" fill="#ffd7b0"/>
        <path d="M0 810 L245 610 L420 735 L675 500 L905 730 L1145 560 L1380 710 L1610 540 L1800 690 V1200 H0Z" fill="#264b50" opacity="0.64"/>
        <path d="M0 900 L230 745 L485 865 L760 650 L1010 860 L1260 705 L1510 840 L1800 700 V1200 H0Z" fill="#18383d" opacity="0.86"/>
        <path d="M0 1030 L270 865 L520 970 L845 805 L1110 970 L1390 850 L1640 970 L1800 900 V1200 H0Z" fill="url(#front)"/>
        <path d="M0 1110 Q430 1030 820 1105 T1800 1060 V1200 H0Z" fill="#040d10" opacity="0.78"/>
        <rect width="1800" height="1200" filter="url(#grain)" opacity="0.07"/>
      </svg>`
  },
  {
    name: 'demo-2.jpg',
    svg: `
      <svg width="1800" height="1200" viewBox="0 0 1800 1200" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="paper" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#f4ead9"/>
            <stop offset="1" stop-color="#e6d2b8"/>
          </linearGradient>
          <linearGradient id="arch" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#d9623e"/>
            <stop offset="1" stop-color="#a83220"/>
          </linearGradient>
          <pattern id="grid" width="90" height="90" patternUnits="userSpaceOnUse">
            <path d="M90 0H0V90" fill="none" stroke="#173c31" stroke-width="1" opacity="0.12"/>
          </pattern>
          <filter id="grain">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" stitchTiles="stitch"/>
            <feColorMatrix type="saturate" values="0"/>
          </filter>
        </defs>
        <rect width="1800" height="1200" fill="url(#paper)"/>
        <rect width="1800" height="1200" fill="url(#grid)"/>
        <circle cx="1350" cy="330" r="255" fill="#173c31"/>
        <circle cx="1350" cy="330" r="120" fill="#e9b872" opacity="0.95"/>
        <path d="M330 1020 V680 Q330 430 580 430 Q830 430 830 680 V1020Z" fill="url(#arch)"/>
        <path d="M470 1020 V710 Q470 575 580 575 Q690 575 690 710 V1020Z" fill="#f4ead9" opacity="0.86"/>
        <rect x="1050" y="710" width="510" height="310" rx="4" fill="#274f42"/>
        <rect x="1100" y="760" width="410" height="210" rx="2" fill="#f4ead9" opacity="0.13"/>
        <line x1="105" y1="1020" x2="1695" y2="1020" stroke="#173c31" stroke-width="5"/>
        <rect width="1800" height="1200" filter="url(#grain)" opacity="0.055"/>
      </svg>`
  },
  {
    name: 'demo-3.jpg',
    svg: `
      <svg width="1800" height="1200" viewBox="0 0 1800 1200" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="desert" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#f6c58d"/>
            <stop offset="0.52" stop-color="#e88b5b"/>
            <stop offset="1" stop-color="#9b3d2b"/>
          </linearGradient>
          <linearGradient id="dune1" x1="0" y1="0" x2="0.7" y2="1">
            <stop offset="0" stop-color="#e9a263"/>
            <stop offset="1" stop-color="#b74f32"/>
          </linearGradient>
          <linearGradient id="dune2" x1="0" y1="0" x2="0.8" y2="1">
            <stop offset="0" stop-color="#c96941"/>
            <stop offset="1" stop-color="#70261f"/>
          </linearGradient>
          <filter id="sun-glow" x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation="60"/>
          </filter>
          <filter id="grain">
            <feTurbulence type="fractalNoise" baseFrequency="0.95" numOctaves="3" stitchTiles="stitch"/>
            <feColorMatrix type="saturate" values="0"/>
          </filter>
        </defs>
        <rect width="1800" height="1200" fill="url(#desert)"/>
        <circle cx="470" cy="360" r="190" fill="#ffe3b0" opacity="0.50" filter="url(#sun-glow)"/>
        <circle cx="470" cy="360" r="112" fill="#ffe8bd"/>
        <path d="M0 770 Q330 590 660 740 T1260 700 T1800 790 V1200 H0Z" fill="url(#dune1)"/>
        <path d="M0 910 Q390 730 780 900 T1520 840 L1800 920 V1200 H0Z" fill="#a8402c" opacity="0.80"/>
        <path d="M0 1060 Q410 860 870 1035 T1800 990 V1200 H0Z" fill="url(#dune2)"/>
        <path d="M980 936 Q1210 875 1450 940 Q1600 982 1800 940 V1000 Q1540 1045 1340 1000 Q1160 958 980 1000Z" fill="#4d1716" opacity="0.30"/>
        <rect width="1800" height="1200" filter="url(#grain)" opacity="0.065"/>
      </svg>`
  }
];

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  for (const scene of scenes) {
    const outputPath = path.join(OUTPUT_DIR, scene.name);
    const info = await sharp(Buffer.from(scene.svg))
      .jpeg({ quality: 90, chromaSubsampling: '4:4:4' })
      .toFile(outputPath);

    console.log(`${scene.name}: ${info.width} × ${info.height}, ${(info.size / 1024).toFixed(0)} КБ`);
  }

  const fakePath = path.join(OUTPUT_DIR, 'fake.jpg');
  await fs.writeFile(
    fakePath,
    [
      'Это обычный текстовый файл.',
      'Он переименован в fake.jpg, чтобы проверить защиту по magic bytes.',
      'Браузер отправит Content-Type: image/jpeg, но сигнатуры JPEG внутри нет.',
      'Сервер обязан ответить 400 и ничего не записать в uploads/.'
    ].join('\n'),
    'utf8'
  );

  console.log('fake.jpg: текстовый файл для проверки magic bytes');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
