const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const sharp = require('sharp');

const execFileAsync = promisify(execFile);

const ROOT_DIR = path.resolve(__dirname, '../..');
const BACKEND_DIR = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(BACKEND_DIR, '.env') });

const Product = require('../models/Product');

const OCR_BIN = path.join(ROOT_DIR, 'scripts/ocr');
const OUTPUT_MAP_PATH = path.join(BACKEND_DIR, 'output/techshop_clean_map.json');
const UPLOAD_DIRS = [
  path.join(ROOT_DIR, 'backend/uploads'),
  path.join(ROOT_DIR, 'api/uploads'),
  path.join(ROOT_DIR, 'storefront/public/uploads'),
  path.join(ROOT_DIR, 'frontend/public/uploads'),
];
const JSON_PRODUCT_FILES = [
  path.join(ROOT_DIR, 'backend/data/products.json'),
  path.join(ROOT_DIR, 'api/data/products.json'),
];

const TECHSHOP_LOGO_RE = /(?:tech\s*shop|techsh[o0]p|bd\.com)/i;
const RAW_GITHUB_BASE = 'https://raw.githubusercontent.com/Rashedul705/maxit_ecom/main/backend/uploads';
const CONCURRENCY = 16;

function ensureDirs() {
  for (const dir of [...UPLOAD_DIRS, path.dirname(OUTPUT_MAP_PATH)]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

async function fetchBufferWithRetry(url, retries = 1) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
      });
      if (!res.ok) {
        if (attempt < retries && res.status >= 500) continue;
        return { error: `HTTP_${res.status}` };
      }
      const arr = await res.arrayBuffer();
      return { buffer: Buffer.from(arr) };
    } catch (err) {
      if (attempt < retries) continue;
      return { error: err.name === 'AbortError' ? 'TIMEOUT' : err.message };
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: 'UNKNOWN' };
}

async function scanAndCleanUrl(url, idx) {
  const hash = crypto.createHash('md5').update(url).digest('hex').slice(0, 12);
  const outName = `clean_ts_${hash}.jpg`;
  const tmpPath = `/tmp/ts_bot_${process.pid}_${idx}.jpg`;

  const downloaded = await fetchBufferWithRetry(url, 1);
  if (!downloaded.buffer) {
    return { status: 'fetch_error', error: downloaded.error, url };
  }

  try {
    const { data: normBuf, info } = await sharp(downloaded.buffer)
      .rotate()
      .toBuffer({ resolveWithObject: true });

    const w = info.width;
    const h = info.height;
    if (!w || !h || w < 120 || h < 120) {
      return { status: 'skipped_small', url, w, h };
    }

    const stripTop = Math.floor(h * 0.75);
    const stripHeight = h - stripTop;
    if (stripHeight < 30) {
      return { status: 'skipped_small', url, w, h };
    }

    await sharp(normBuf)
      .extract({ left: 0, top: stripTop, width: w, height: stripHeight })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90 })
      .toFile(tmpPath);

    let ocrOut = '';
    try {
      const { stdout } = await execFileAsync(OCR_BIN, [tmpPath], { timeout: 10000 });
      ocrOut = (stdout || '').trim();
    } catch {
      return { status: 'ocr_error', url };
    }

    if (!ocrOut || ocrOut === 'FAILED_TO_LOAD') {
      return { status: ocrOut === 'FAILED_TO_LOAD' ? 'ocr_failed_load' : 'clean', url };
    }

    const matches = [];
    for (const line of ocrOut.split('\n')) {
      const sepIdx = line.indexOf('|');
      if (sepIdx === -1) continue;
      const coords = line.slice(0, sepIdx).split(',').map(Number);
      const text = line.slice(sepIdx + 1).trim();
      if (coords.length !== 4 || coords.some(Number.isNaN)) continue;

      if (TECHSHOP_LOGO_RE.test(text)) {
        const [, yV, , hV] = coords;
        const boxTopInStrip = (1.0 - (yV + hV)) * stripHeight;
        const boxTopInFull = stripTop + boxTopInStrip;
        matches.push({ text, yV, hV, boxTopInFull });
      }
    }

    if (matches.length === 0) {
      return { status: 'no_logo', url };
    }

    const minTopInFull = Math.min(...matches.map((m) => m.boxTopInFull));
    const pad = Math.max(6, Math.round(h * 0.006));
    let cropY = Math.round(minTopInFull - pad);
    cropY = Math.max(Math.round(h * 0.72), Math.min(Math.round(h * 0.94), cropY));

    const outBuf = await sharp(normBuf)
      .extract({ left: 0, top: 0, width: w, height: cropY })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 92 })
      .toBuffer();

    for (const dir of UPLOAD_DIRS) {
      fs.writeFileSync(path.join(dir, outName), outBuf);
    }

    return {
      status: 'cropped',
      url,
      localUrl: `${RAW_GITHUB_BASE}/${outName}`,
      w,
      h,
      cropY,
      matches: matches.map((m) => `${m.text} @yFull=${Math.round(m.boxTopInFull)}`),
    };
  } catch (err) {
    return { status: 'process_error', error: err.message, url };
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

async function collectTechShopUrls() {
  const products = await Product.find(
    {
      $or: [
        { image: { $regex: 'techshopbd\\.com', $options: 'i' } },
        { images: { $regex: 'techshopbd\\.com', $options: 'i' } },
      ],
    },
    { _id: 1, id: 1, name: 1, slug: 1, image: 1, images: 1 }
  ).lean();

  const urlSet = new Set();
  for (const p of products) {
    if (typeof p.image === 'string' && /techshopbd\.com/i.test(p.image)) {
      urlSet.add(p.image);
    }
    if (Array.isArray(p.images)) {
      for (const img of p.images) {
        if (typeof img === 'string' && /techshopbd\.com/i.test(img)) {
          urlSet.add(img);
        }
      }
    }
  }

  return { productCount: products.length, urls: Array.from(urlSet) };
}

async function runScan(urls) {
  const stats = {
    totalUrls: urls.length,
    cropped: 0,
    no_logo: 0,
    fetch_error: 0,
    process_error: 0,
    skipped_small: 0,
    ocr_error: 0,
    ocr_failed_load: 0,
  };
  const map = {};
  const details = [];
  const errors = [];

  let cursor = 0;
  let processed = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= urls.length) break;
      const res = await scanAndCleanUrl(urls[idx], idx);
      processed++;
      stats[res.status] = (stats[res.status] || 0) + 1;

      if (res.status === 'cropped') {
        map[res.url] = res.localUrl;
        details.push({
          url: res.url,
          localUrl: res.localUrl,
          w: res.w,
          h: res.h,
          cropY: res.cropY,
          matches: res.matches,
        });
      } else if (res.status === 'fetch_error' || res.status === 'process_error') {
        if (errors.length < 30) errors.push(res);
      }

      if (processed % 250 === 0 || processed === urls.length) {
        console.log(
          `Progress: ${processed}/${urls.length} | cropped=${stats.cropped} no_logo=${stats.no_logo} fetch_err=${stats.fetch_error} proc_err=${stats.process_error}`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const payload = {
    generatedAt: new Date().toISOString(),
    stats,
    map,
    details,
    sampleErrors: errors,
  };
  fs.writeFileSync(OUTPUT_MAP_PATH, JSON.stringify(payload, null, 2));
  console.log(`Saved map to ${OUTPUT_MAP_PATH}`);
  return payload;
}

async function applyUpdates(map) {
  const entriesCount = Object.keys(map).length;
  if (entriesCount === 0) {
    console.log('No mappings to apply.');
    return;
  }

  const products = await Product.find(
    {
      $or: [
        { image: { $regex: 'techshopbd\\.com', $options: 'i' } },
        { images: { $regex: 'techshopbd\\.com', $options: 'i' } },
      ],
    },
    { _id: 1, image: 1, images: 1 }
  ).lean();

  const bulkOps = [];
  let mainUpdated = 0;
  let galleryUpdated = 0;

  for (const p of products) {
    const update = {};
    if (typeof p.image === 'string' && map[p.image]) {
      update.image = map[p.image];
      mainUpdated++;
    }
    if (Array.isArray(p.images)) {
      let changed = false;
      const nextImages = p.images.map((img) => {
        if (typeof img === 'string' && map[img]) {
          changed = true;
          galleryUpdated++;
          return map[img];
        }
        return img;
      });
      if (changed) {
        update.images = nextImages;
      }
    }
    if (Object.keys(update).length > 0) {
      bulkOps.push({
        updateOne: {
          filter: { _id: p._id },
          update: { $set: update },
        },
      });
    }
  }

  if (bulkOps.length > 0) {
    const res = await Product.bulkWrite(bulkOps);
    console.log(
      `MongoDB updated ${res.modifiedCount} products (matched=${res.matchedCount}, mainFields=${mainUpdated}, galleryEntries=${galleryUpdated}).`
    );
  } else {
    console.log('MongoDB already up to date (0 products needed changes).');
  }

  for (const jsonPath of JSON_PRODUCT_FILES) {
    if (!fs.existsSync(jsonPath)) continue;
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(raw)) continue;
    let fileChanged = 0;
    for (const item of raw) {
      let itemChanged = false;
      if (typeof item.image === 'string' && map[item.image]) {
        item.image = map[item.image];
        itemChanged = true;
      }
      if (Array.isArray(item.images)) {
        item.images = item.images.map((img) => {
          if (typeof img === 'string' && map[img]) {
            itemChanged = true;
            return map[img];
          }
          return img;
        });
      }
      if (itemChanged) fileChanged++;
    }
    if (fileChanged > 0) {
      fs.writeFileSync(jsonPath, JSON.stringify(raw, null, 2));
      console.log(`Updated ${fileChanged} products in ${jsonPath}`);
    } else {
      console.log(`No mapped URLs found in ${jsonPath}`);
    }
  }
}

async function main() {
  ensureDirs();
  const args = new Set(process.argv.slice(2));
  const shouldApply = args.has('--apply');
  const applyOnly = args.has('--apply-only');

  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to MongoDB');

  try {
    let payload;
    if (applyOnly && fs.existsSync(OUTPUT_MAP_PATH)) {
      payload = JSON.parse(fs.readFileSync(OUTPUT_MAP_PATH, 'utf8'));
      console.log(`Loaded existing map (${Object.keys(payload.map || {}).length} entries)`);
    } else {
      const { productCount, urls } = await collectTechShopUrls();
      console.log(`Found ${productCount} TechShop products with ${urls.length} distinct techshopbd.com URLs.`);
      payload = await runScan(urls);
    }

    if (shouldApply || applyOnly) {
      await applyUpdates(payload.map || {});
    } else {
      console.log('Dry-run complete (MongoDB untouched). Run with --apply-only after reviewing cropped samples.');
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
