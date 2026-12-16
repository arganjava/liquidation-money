/**
 * Binance XAUUSDT (Futures) 1m signal -> Telegram
 *
 * Syarat signal (semua harus selaras satu arah):
 *  1. MACD cross (MACD line vs Signal line)
 *  2. RSI cross (level 50 atau RSI vs MA RSI)
 *  3. MA Volume 10 > MA Volume 30
 *  4. MA Volume 10 candle terakhir > MA Volume 10 candle sebelumnya
 *  5. Cross MACD & RSI tidak boleh lebih tua dari MAX_CANDLE_AGE candle
 *
 * Jalankan:
 *   npm install
 *   TELEGRAM_BOT_TOKEN=xxx TELEGRAM_CHAT_ID=yyy npm start
 *   (atau: node --env-file=.env index.js  -> Node 20+)
 */

const { MACD, RSI, SMA } = require("technicalindicators");

// ================== KONFIGURASI ==================
const CONFIG = {
  symbol: "XAUUSDT", // Binance Futures (USDT-M). Spot tidak punya XAUUSD
  interval: "1m",
  limit: 200,
  baseUrl: "https://fapi.binance.com",

  macd: { fast: 12, slow: 26, signal: 9 },
  rsiPeriod: 14,
  rsiMode: "level", // "level" = RSI cross level | "ma" = RSI cross MA RSI
  rsiLevel: 50,
  rsiMaPeriod: 9, // dipakai jika rsiMode === "ma"

  volMaFast: 10,
  volMaSlow: 30,
  maxCandleAge: 2, // cross lebih dari 2 candle lalu -> skip

  telegramToken: process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId: process.env.TELEGRAM_CHAT_IDS|| "",
};
// =================================================

let lastSentKey = null; // anti-duplikat

/** Ambil kline & buang candle terakhir yang masih berjalan */
async function fetchKlines() {
  const url = `${CONFIG.baseUrl}/fapi/v1/klines?symbol=${CONFIG.symbol}&interval=${CONFIG.interval}&limit=${CONFIG.limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance ${res.status}: ${await res.text()}`);
  const raw = await res.json();
  return raw.slice(0, -1).map((k) => ({
    time: k[0],
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
  }));
}

/** technicalindicators mengembalikan array yang lebih pendek -> rata kanan dgn padding */
function align(arr, length) {
  return new Array(length - arr.length).fill(undefined).concat(arr);
}

function buildIndicators(candles) {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);

  const macdRaw = MACD.calculate({
    values: closes,
    fastPeriod: CONFIG.macd.fast,
    slowPeriod: CONFIG.macd.slow,
    signalPeriod: CONFIG.macd.signal,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  });
  const macdAligned = align(macdRaw, n);
  const macd = macdAligned.map((m) => (m ? m.MACD : undefined));
  const macdSignal = macdAligned.map((m) => (m ? m.signal : undefined));

  const rsiVals = RSI.calculate({ values: closes, period: CONFIG.rsiPeriod });
  const rsi = align(rsiVals, n);

  // MA dari RSI: sejajar dgn rsiVals dulu, baru dirata-kanan ke panjang n
  const rsiMaRaw = SMA.calculate({ values: rsiVals, period: CONFIG.rsiMaPeriod });
  const rsiMa = align(align(rsiMaRaw, rsiVals.length), n);

  const volMaFast = align(SMA.calculate({ values: volumes, period: CONFIG.volMaFast }), n);
  const volMaSlow = align(SMA.calculate({ values: volumes, period: CONFIG.volMaSlow }), n);

  return { macd, macdSignal, rsi, rsiMa, volMaFast, volMaSlow };
}

const isNum = (v) => typeof v === "number" && !Number.isNaN(v);

/**
 * Cari cross terbaru dalam maxCandleAge candle terakhir.
 * age 0 = candle closed terakhir, 1 = sebelumnya, dst.
 * Return { age, index } atau null.
 */
function findCross(a, b, direction, maxAge = CONFIG.maxCandleAge) {
  const n = a.length;
  for (let age = 0; age <= maxAge; age++) {
    const i = n - 1 - age;
    if (i < 1) break;
    const pa = a[i - 1], pb = b[i - 1], ca = a[i], cb = b[i];
    if (![pa, pb, ca, cb].every(isNum)) continue;
    if (direction === "LONG" && pa <= pb && ca > cb) return { age, index: i };
    if (direction === "SHORT" && pa >= pb && ca < cb) return { age, index: i };
  }
  return null;
}

function checkSignal(candles, ind) {
  const n = candles.length;
  const last = n - 1;
  const prev = n - 2;

  // Syarat volume
  const vf = ind.volMaFast[last];
  const vs = ind.volMaSlow[last];
  const vfPrev = ind.volMaFast[prev];
  if (![vf, vs, vfPrev].every(isNum)) return null;
  if (!(vf > vs && vf > vfPrev)) return null;

  const levelArr = new Array(n).fill(CONFIG.rsiLevel);

  for (const direction of ["LONG", "SHORT"]) {
    const macdCross = findCross(ind.macd, ind.macdSignal, direction);
    if (!macdCross) continue;

    const rsiCross =
      CONFIG.rsiMode === "level"
        ? findCross(ind.rsi, levelArr, direction)
        : findCross(ind.rsi, ind.rsiMa, direction);
    if (!rsiCross) continue;

    return {
      direction,
      macdAge: macdCross.age,
      rsiAge: rsiCross.age,
      macdTime: candles[macdCross.index].time,
      rsiTime: candles[rsiCross.index].time,
      candleTime: candles[last].time,
      price: candles[last].close,
      macd: ind.macd[last],
      macdSignal: ind.macdSignal[last],
      rsi: ind.rsi[last],
      volFast: vf,
      volSlow: vs,
      volFastPrev: vfPrev,
    };
  }
  return null;
}

const fmtTime = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const fmtHM = (ms) => new Date(ms).toISOString().slice(11, 16);

function formatMessage(s) {
  const icon = s.direction === "LONG" ? "🟢" : "🔴";
  return (
    `SCALPING ${icon} <b>${CONFIG.symbol} ${CONFIG.interval} — ${s.direction}</b>\n` +
    `Harga: <b>${s.price.toFixed(2)}</b>\n` +
    `Candle: ${fmtTime(s.candleTime)} UTC\n\n` +
    `MACD cross: ${s.macdAge} candle lalu (${fmtHM(s.macdTime)})\n` +
    `RSI cross: ${s.rsiAge} candle lalu (${fmtHM(s.rsiTime)}) | RSI ${s.rsi.toFixed(1)}\n` +
    `MACD ${s.macd.toFixed(4)} / Signal ${s.macdSignal.toFixed(4)}\n` +
    `MA Vol10 ${s.volFast.toFixed(1)} > MA Vol30 ${s.volSlow.toFixed(1)}\n` +
    `MA Vol10 naik: ${s.volFastPrev.toFixed(1)} → ${s.volFast.toFixed(1)}`
  );
}

async function sendTelegram(text) {
  if (!CONFIG.telegramToken || !CONFIG.telegramChatId) {
    console.warn("[WARN] TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID belum diset");
    console.log(text);
    return;
  }
  const chatIds = CONFIG.telegramChatId.split(",").map((id) => id.trim());
  for (const chatId of chatIds) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${CONFIG.telegramToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: "HTML",
        }),
      });
    } catch (e) {
      console.error("[ERROR] Telegram", e.message);
    }
    //
   // if (!res.ok) console.error(`[ERROR] Telegram ${res.status}: ${await res.text()}`);
  }
}

async function runOnce() {
  const now = new Date().toISOString().slice(11, 19);
  const candles = await fetchKlines();
  const ind = buildIndicators(candles);
  const sig = checkSignal(candles, ind);

  if (!sig) return console.log(`[${now}] tidak ada signal`);

  const key = `${sig.direction}|${sig.macdTime}|${sig.rsiTime}`;
  if (key === lastSentKey) {
    return console.log(`[${now}] signal ${sig.direction} sudah pernah dikirim, skip`);
  }
  lastSentKey = key;
  await sendTelegram(formatMessage(sig));
  console.log(`[${now}] signal ${sig.direction} terkirim`);
}

/** Jadwalkan tiap menit, 2 detik setelah candle closed */
function scheduleNext() {
  const delay = 60000 - (Date.now() % 60000) + 2000;
  setTimeout(async () => {
    try {
      await runOnce();
    } catch (e) {
      console.error("[ERROR]", e.message);
    }
    scheduleNext();
  }, delay);
}

if (require.main === module) {
  console.log(`Scanner ${CONFIG.symbol} ${CONFIG.interval} berjalan... (Ctrl+C untuk berhenti)`);
  runOnce()
    .catch((e) => console.error("[ERROR]", e.message))
    .finally(scheduleNext);
}

module.exports = { buildIndicators, checkSignal, findCross, CONFIG };