/**
 * XAUUSDT Perp 1m Signal Monitor -> Telegram (Node.js)
 * - Data: Binance Futures public API (tanpa API key)
 * - Indikator: technicalindicators (SMA, MACD, ATR)
 * - Trigger: MA5 cross MA50 + open candle di sisi MA5 yang searah
 * - Konfirmasi: slope MA50, MA100, MA200, MACD, volume, CVD, Open Interest
 * - Alert only, TIDAK melakukan order.
 *
 * Butuh Node 18+ (fetch bawaan).
 */
const { SMA, MACD, ATR } = require("technicalindicators");
const dotenv = require('dotenv');
dotenv.config();
// ================== CONFIG ==================
const env = process.env;
const CFG = {
  token: env.TELEGRAM_BOT_TOKEN || "",
  chatId: env.TELEGRAM_CHAT_IDS || "",
  symbol: env.SYMBOL || "XAUUSDT",
  baseUrl: env.BINANCE_FAPI || "https://fapi.binance.com",
  minScore: Number(env.MIN_SCORE || 2),
  volMult: Number(env.VOL_MULT || 1.3),
  slAtr: Number(env.SL_ATR || 1.5),
  tp1R: Number(env.TP1_R || 1.0),
  tp2R: Number(env.TP2_R || 2.0),
  cooldown: Number(env.COOLDOWN || 5), // candle
  minRangePct: Number(env.MIN_RANGE_PCT || 0.1),
  sendWeak: env.SEND_WEAK === "1",
};

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ================== DATA ==================
async function getKlines(limit = 300) {
  const url = `${CFG.baseUrl}/fapi/v1/klines?symbol=${CFG.symbol}&interval=1m&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`klines ${res.status}`);
  const raw = await res.json();
  const now = Date.now();
  return raw
    .filter((k) => k[6] < now) // buang candle yang masih berjalan
    .map((k) => ({
      openTime: k[0],
      open: +k[1],
      high: +k[2],
      low: +k[3],
      close: +k[4],
      volume: +k[5],
      closeTime: k[6],
      takerBuyBase: +k[9],
    }));
}

async function getOpenInterest() {
  try {
    const res = await fetch(`${CFG.baseUrl}/fapi/v1/openInterest?symbol=${CFG.symbol}`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`OI ${res.status}`);
    return +(await res.json()).openInterest;
  } catch (e) {
    log("OI error:", e.message);
    return null;
  }
}

// ================== INDICATORS ==================
// ambil nilai ke-k dari belakang (0 = terakhir)
const at = (arr, k = 0) => arr[arr.length - 1 - k];

function computeIndicators(candles) {
  const close = candles.map((c) => c.close);
  const high = candles.map((c) => c.high);
  const low = candles.map((c) => c.low);
  const volume = candles.map((c) => c.volume);

  const sma = (p, v = close) => SMA.calculate({ period: p, values: v });
  const macd = MACD.calculate({
    values: close,
    fastPeriod: 12,
    slowPeriod: 26,
    signalPeriod: 9,
    SimpleMAOscillator: false,
    SimpleMASignal: false,
  }).filter((m) => m.histogram !== undefined);

  const atr = ATR.calculate({ high, low, close, period: 14 });

  // CVD dari taker buy/sell: delta = 2*takerBuy - volume
  const delta = candles.map((c) => 2 * c.takerBuyBase - c.volume);
  const cvd = [];
  delta.reduce((acc, d, i) => (cvd[i] = acc + d), 0);

  return {
    ma5: sma(5),
    ma50: sma(50),
    ma100: sma(100),
    ma200: sma(200),
    volMa20: sma(20, volume),
    macd,
    atr,
    delta,
    cvd,
  };
}

// ================== SIGNAL LOGIC ==================
function crossed(ind, dir, lookback = 2) {
  for (let i = 0; i < lookback; i++) {
    const m5c = at(ind.ma5, i), m5p = at(ind.ma5, i + 1);
    const m50c = at(ind.ma50, i), m50p = at(ind.ma50, i + 1);
    if (dir === "SHORT" && m5p >= m50p && m5c < m50c) return true;
    if (dir === "LONG" && m5p <= m50p && m5c > m50c) return true;
  }
  return false;
}

function evaluate(candles, oiChangePct = null) {
  if (candles.length < 210) return null;
  const ind = computeIndicators(candles);
  const c = at(candles);
  const ma5 = at(ind.ma5), ma50 = at(ind.ma50), ma100 = at(ind.ma100), ma200 = at(ind.ma200);
  const atr = at(ind.atr);
  const volRatio = c.volume / at(ind.volMa20);
  const hist = at(ind.macd).histogram;
  const histPrev = at(ind.macd, 1).histogram;

  // filter sideways rapat
  const last30 = candles.slice(-30);
  const rangePct =
    ((Math.max(...last30.map((x) => x.high)) - Math.min(...last30.map((x) => x.low))) / c.close) * 100;
  if (rangePct < CFG.minRangePct) return null;

  const delta3 = ind.delta.slice(-3).reduce((a, b) => a + b, 0);
  const slope50 = ma50 - at(ind.ma50, 5);
  const cvdNow = at(ind.cvd);
  const cvdWin = ind.cvd.slice(-15, -1);

  for (const dir of ["SHORT", "LONG"]) {
    const trigger =
      dir === "SHORT"
        ? ma5 < ma50 && c.open < ma5 && crossed(ind, "SHORT")
        : ma5 > ma50 && c.open > ma5 && crossed(ind, "LONG");
    if (!trigger) continue;

    const s = dir === "LONG" ? 1 : -1;
    const checks = {
      "Slope MA50 searah": s * slope50 > 0,
      "Harga di sisi benar MA100": s * (c.close - ma100) > 0,
      "Harga di sisi benar MA200": s * (c.close - ma200) > 0,
      "MACD hist searah & melebar": s * hist > 0 && s * (hist - histPrev) > 0,
      [`Volume >= ${CFG.volMult}x & candle searah`]: volRatio >= CFG.volMult && s * (c.close - c.open) > 0,
      "CVD searah (3 candle) & break 15 candle":
        s * delta3 > 0 &&
        (dir === "SHORT" ? cvdNow <= Math.min(...cvdWin) : cvdNow >= Math.max(...cvdWin)),
    };
    if (oiChangePct !== null) checks["OI naik (posisi baru masuk)"] = oiChangePct > 0.02;

    const vals = Object.values(checks);
    const score = vals.filter(Boolean).length;
    if (score < CFG.minScore && !CFG.sendWeak) {
      log(`${dir} cross ketemu tapi skor ${score}/${vals.length} < ${CFG.minScore}, skip`);
      continue;
    }

    const entry = c.close;
    const risk = CFG.slAtr * atr;
    const k = dir === "SHORT" ? -1 : 1;
    return {
      direction: dir,
      weak: score < CFG.minScore,
      score,
      total: vals.length,
      checks,
      entry,
      sl: entry - k * risk,
      tp1: entry + k * CFG.tp1R * risk,
      tp2: entry + k * CFG.tp2R * risk,
      atr,
      ma5, ma50, ma100, ma200,
      volRatio,
      hist,
      oiChangePct,
      closeTime: c.closeTime,
    };
  }
  return null;
}

// ================== TELEGRAM ==================
async function sendTelegram(text) {
  if (!CFG.token || !CFG.chatId) {
    log("TELEGRAM_TOKEN / TELEGRAM_CHAT_ID belum di-set");
    return;
  }
  CFG.chatId.split(",").forEach(async (id) => {
      try {
    const res = await fetch(`https://api.telegram.org/bot${CFG.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: id,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) log("Telegram error:", await res.text());
  } catch (e) {
    log("Telegram exception:", e.message);
  }
  });
}

const f1 = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function formatSignal(sig) {
  const emoji = sig.direction === "SHORT" ? "🔴" : "🟢";
  const t = new Date(sig.closeTime).toLocaleString("sv-SE", { timeZone: "Asia/Jakarta" }).slice(0, 16);
  const lines = [
    `${emoji} <b>${CFG.symbol} 1m ${sig.direction}${sig.weak ? " (WEAK)" : ""}</b>`,
    `🕒 ${t} WIB`,
    `Skor konfirmasi: <b>${sig.score}/${sig.total}</b>`,
    "",
    `Entry (close): <code>${f1(sig.entry)}</code>`,
    `SL: <code>${f1(sig.sl)}</code>  (${CFG.slAtr}x ATR = ${f1(CFG.slAtr * sig.atr)})`,
    `TP1: <code>${f1(sig.tp1)}</code>  (${CFG.tp1R}R)`,
    `TP2: <code>${f1(sig.tp2)}</code>  (${CFG.tp2R}R)`,
    "",
    `MA5 ${f1(sig.ma5)} | MA50 ${f1(sig.ma50)}`,
    `MA100 ${f1(sig.ma100)} | MA200 ${f1(sig.ma200)}`,
    `Vol ratio: ${sig.volRatio.toFixed(2)}x | MACD hist: ${sig.hist.toFixed(1)}`,
  ];
  if (sig.oiChangePct !== null) lines.push(`OI change (~5m): ${sig.oiChangePct >= 0 ? "+" : ""}${sig.oiChangePct.toFixed(3)}%`);
  lines.push("");
  for (const [name, ok] of Object.entries(sig.checks)) lines.push(`${ok ? "✅" : "❌"} ${name}`);
  lines.push("", "<i>Alert only, bukan saran trading. Pasang SL & manage risk sendiri.</i>");
  return lines.join("\n");
}

// ================== MAIN LOOP ==================
async function main() {
  await sendTelegram(`✅ Bot signal <b>${CFG.symbol} 1m</b> aktif.\nMIN_SCORE=${CFG.minScore}, SL=${CFG.slAtr}xATR`);
  const oiHist = [];
  const lastSignal = { LONG: 0, SHORT: 0 };

  for (;;) {
    try {
      const candles = await getKlines();
      const oi = await getOpenInterest();
      let oiChange = null;
      if (oi !== null) {
        if (oiHist.length >= 5) oiChange = ((oi - oiHist[0]) / oiHist[0]) * 100;
        oiHist.push(oi);
        if (oiHist.length > 6) oiHist.shift();
      }

      const sig = evaluate(candles, oiChange);
      const lastClose = at(candles).closeTime;
      if (sig) {
        const since = (lastClose - lastSignal[sig.direction]) / 60000;
        if (since >= CFG.cooldown) {
          await sendTelegram(formatSignal(sig));
          lastSignal[sig.direction] = lastClose;
          log(`Signal ${sig.direction} dikirim`);
        } else log(`Signal ${sig.direction} ditahan (cooldown)`);
      } else {
        log(`Tidak ada signal | close=${at(candles).close}`);
      }
    } catch (e) {
      log("Loop error:", e.message);
      await sleep(5000);
    }
    // tunggu candle berikutnya + 2 detik
    await sleep(60000 - (Date.now() % 60000) + 2000);
  }
}

module.exports = { evaluate, formatSignal, CFG };

if (require.main === module) main();