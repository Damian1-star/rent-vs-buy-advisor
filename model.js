/* Rent or Buy Advisor: location weighting, a deterministic historical backtest and a small neural network.
   Pure functions only; app.js draws the page. Works in the browser and in Node. */
(function (root) {
  "use strict";

  /* Fixed-seed number generator. Used ONLY to set the network's starting weights and the order
     it reads training cases, so every run trains exactly the same network. The backtest uses none. */
  function rngFrom(seed) {
    let a = seed >>> 0;
    const next = function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    next.normal = function () {
      let u = 0;
      while (u === 0) u = next();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
    };
    return next;
  }

  /* ---------- 1. Location: distance-weighted market numbers (today) ---------- */
  function distanceKm(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Which column each market figure comes from: a city column or a country column.
  const MARKET_VARS = {
    p_c: "city", p_o: "city", r1: "city", r3: "city", ptr: "city", ptr_out: "city", pti: "city", yld: "city",
    rate: "country", infl: "country", hpg: "country",
  };

  // Weight of a data point at distance d: 1 at the spot, 0.5 at `radius` km, falling fast
  // after that, plus a small long-range term so every city in the world still counts a
  // little (and fills in where there is no local data at all).
  const WORLD_SHARE = 0.002;
  function weightAt(d, radius) {
    const x = d / radius;
    return Math.pow(2, -x * x) + WORLD_SHARE / (1 + x * x);
  }

  function estimateMarket(data, lat, lon, radius) {
    const rows = data.cities.map(function (c) {
      const d = distanceKm(lat, lon, c.lat, c.lon);
      return { city: c, d: d, w: weightAt(d, radius) };
    });
    const out = { vars: {} };
    for (const v in MARKET_VARS) {
      let sw = 0, swx = 0, sw2 = 0, swNear = 0;
      for (const r of rows) {
        const val = MARKET_VARS[v] === "city" ? r.city[v] : (data.countries[r.city.cc] || {})[v];
        if (val == null || !isFinite(val)) continue;
        sw += r.w; swx += r.w * val; sw2 += r.w * r.w;
        if (r.d <= 2 * radius) swNear += r.w;
      }
      out.vars[v] = { value: sw ? swx / sw : null, effectiveN: sw ? (sw * sw) / sw2 : 0, nearShare: sw ? swNear / sw : 0 };
    }
    rows.sort(function (a, b) { return b.w - a.w; });
    let total = 0;
    rows.forEach(function (r) { total += r.w; });
    rows.forEach(function (r) { r.share = r.w / total; });
    out.rows = rows;
    return out;
  }

  /* ---------- 2. History helpers ---------- */
  // H = window.RVB_HISTORY. Month index i ↔ month string.
  function monthName(H, i) {
    const y0 = +H.months[0].slice(0, 4), m0 = +H.months[0].slice(5, 7) - 1;
    const t = y0 * 12 + m0 + i;
    return Math.floor(t / 12) + "-" + String((t % 12) + 1).padStart(2, "0");
  }
  function yearOf(H, i) { return +monthName(H, i).slice(0, 4); }
  function indexOf(H, y, m) { return (y - +H.months[0].slice(0, 4)) * 12 + (m - +H.months[0].slice(5, 7)); }
  function lastIdx(s) { for (let i = s.length - 1; i >= 0; i--) if (s[i] != null) return i; return -1; }
  function firstIdx(s) { for (let i = 0; i < s.length; i++) if (s[i] != null) return i; return -1; }

  // Price of one unit of the investment in the country's currency at month i (cash = 1).
  function assetPrice(H, c, asset, i) {
    if (asset === "cash") return 1;
    const usd = H.assets[asset].usd[i];
    return usd == null || c.fx[i] == null ? null : usd * c.fx[i];
  }

  // Months where everything a backtest needs exists: [first, last] month index.
  function usableRange(H, cc, asset) {
    const c = H.countries[cc];
    const series = [c.hpi, c.rpi, c.rate, c.fx].concat(asset === "cash" ? [] : [H.assets[asset].usd]);
    return [Math.max.apply(null, series.map(firstIdx)), Math.min.apply(null, series.map(lastIdx))];
  }

  // Price level index for a year: product of (1 + inflation) of all earlier years.
  // Money "in year Y" = money today × level(Y) / level(today's year).
  function priceLevel(c, year) {
    if (!c._lvl) Object.defineProperty(c, "_lvl", { value: {}, enumerable: false });
    if (c._lvl[year] != null) return c._lvl[year];
    const ys = Object.keys(c.cpi).map(Number);
    const base = Math.min.apply(null, ys);
    let lvl = 1;
    for (let y = base; y < year; y++) lvl *= 1 + (c.cpi[y] != null ? c.cpi[y] : 0) / 100;
    c._lvl[year] = lvl;
    return lvl;
  }

  function monthlyPayment(loan, yearlyRate, months) {
    if (loan <= 0) return 0;
    const r = yearlyRate / 12;
    return r === 0 ? loan / months : (loan * r) / (1 - Math.pow(1 + r, -months));
  }

  /* ---------- 3. The backtest: scenario A (buy) and scenario B (rent), month by month ----------
     p: { cc, asset, start (month index), years,
          priceToday, rentToday (both in the country's currency, for this home today),
          incomeToday, livingToday, savingsToday (in today's money, country currency),
          dp, term (years), fixYears, buyCost, sellCost, ownerCost (fractions), dsti }
     Everything is deterministic: the same inputs always give the same numbers. */
  function backtest(H, p, opts) {
    opts = opts || {};
    const c = H.countries[p.cc];
    const s = p.start, n = p.years * 12, e = s + n;
    const aH = lastIdx(c.hpi), aR = lastIdx(c.rpi), todayYear = yearOf(H, H.months[1] - 1);
    const lvlToday = priceLevel(c, todayYear);
    const money = function (todayValue, i) { return todayValue * priceLevel(c, yearOf(H, i)) / lvlToday; };

    const P0 = p.priceToday * c.hpi[s] / c.hpi[aH];
    const R0 = p.rentToday * c.rpi[s] / c.rpi[aR];
    const S0 = money(p.savingsToday, s);
    const price0 = assetPrice(H, c, p.asset, s);

    // A: buy
    const down = P0 * p.dp, fees = P0 * p.buyCost;
    let loan = P0 - down, rateA = c.rate[s], payA = monthlyPayment(loan, rateA / 100, p.term * 12);
    const A = { units: 0, debt: 0 }, B = { units: 0, debt: 0 };
    const startCashA = S0 - down - fees;
    const res = {
      P0: P0, R0: R0, S0: S0, down: down, fees: fees, loan0: loan, rate0: rateA, pay0: payA,
      income0: money(p.incomeToday, s), living0: money(p.livingToday, s),
      cashOk: startCashA >= 0, start: s, end: e, rateChanges: [{ month: s, rate: rateA, payment: payA }],
    };
    res.paymentOk = payA <= res.income0 * p.dsti;
    // money in/out of the investment account; deficits become a 0% debt that is repaid first
    const flow = function (acc, amount, price) {
      if (amount >= 0) {
        const repay = Math.min(acc.debt, amount);
        acc.debt -= repay; acc.units += (amount - repay) / price;
      } else {
        const need = -amount, sell = Math.min(need, acc.units * price);
        acc.units -= sell / price; acc.debt += need - sell;
      }
    };
    flow(A, startCashA, price0);
    flow(B, S0, price0);

    const ledger = opts.ledger ? [] : null;
    const rec = function (i, k, inc, liv, payA_, own, rent, fA, fB) {
      const pr = assetPrice(H, c, p.asset, i), V = P0 * c.hpi[i] / c.hpi[s];
      ledger.push({ i: i, k: k, month: monthName(H, i), income: inc, living: liv, mortgage: payA_, owner: own, rent: rent,
        flowA: fA, flowB: fB, price: pr, home: V, loan: loan, rate: rateA,
        investA: A.units * pr, debtA: A.debt, investB: B.units * pr, debtB: B.debt,
        wealthA: V * (1 - p.sellCost) - loan + A.units * pr - A.debt, wealthB: B.units * pr - B.debt });
    };
    if (ledger) rec(s, 0, 0, 0, 0, 0, 0, startCashA, S0);

    for (let k = 1; k <= n; k++) {
      const i = s + k;
      // new fixation period: the rate of the month it starts (previous month), new annuity for the rest
      if (k > 1 && (k - 1) % (p.fixYears * 12) === 0 && loan > 0) {
        rateA = c.rate[i - 1];
        payA = monthlyPayment(loan, rateA / 100, p.term * 12 - (k - 1));
        res.rateChanges.push({ month: i - 1, rate: rateA, payment: payA });
      }
      const inc = money(p.incomeToday, i), liv = money(p.livingToday, i);
      let pay = 0;
      if (loan > 0) {
        const interest = loan * rateA / 100 / 12;
        pay = Math.min(payA, loan + interest);
        loan = loan + interest - pay;
        if (loan < 1e-6) loan = 0;
      }
      const V = P0 * c.hpi[i] / c.hpi[s];
      const own = V * p.ownerCost / 12;
      const rent = R0 * c.rpi[i] / c.rpi[s];
      const pr = assetPrice(H, c, p.asset, i);
      const fA = inc - liv - pay - own, fB = inc - liv - rent;
      flow(A, fA, pr); flow(B, fB, pr);
      if (ledger) rec(i, k, inc, liv, pay, own, rent, fA, fB);
      if (A.debt > 0 && res.debtMonthA == null) res.debtMonthA = i;
      if (B.debt > 0 && res.debtMonthB == null) res.debtMonthB = i;
    }
    const prE = assetPrice(H, c, p.asset, e), VE = P0 * c.hpi[e] / c.hpi[s];
    res.homeEnd = VE; res.sellFee = VE * p.sellCost; res.loanEnd = loan;
    res.investA = A.units * prE; res.debtA = A.debt; res.investB = B.units * prE; res.debtB = B.debt;
    res.wealthA = VE - res.sellFee - loan + res.investA - A.debt;
    res.wealthB = res.investB - B.debt;
    res.buyWins = res.wealthA > res.wealthB;
    res.ledger = ledger;
    return res;
  }

  /* ---------- 4. Network inputs ---------- */
  const ASSETS = ["sp500", "realty", "ust10", "cash"];
  const FEATURES = [
    { key: "ptr", label: "Price-to-rent ratio at start", scale: 40 },
    { key: "rate", label: "Mortgage rate at start", scale: 10, unit: "%" },
    { key: "hpg5", label: "House prices, last 5 yrs", scale: 10, unit: "%/yr" },
    { key: "rg5", label: "Rents, last 5 yrs", scale: 10, unit: "%/yr" },
    { key: "infl", label: "Inflation, last year", scale: 10, unit: "%" },
    { key: "years", label: "Years until you sell", scale: 20 },
    { key: "dp", label: "Down payment", scale: 1, unit: "share" },
    { key: "a_sp500", label: "Invest in S&P 500", scale: 1, flag: true },
    { key: "a_realty", label: "Invest in Realty Income", scale: 1, flag: true },
    { key: "a_ust10", label: "Invest in US bonds", scale: 1, flag: true },
    { key: "a_cash", label: "Keep cash", scale: 1, flag: true },
  ];
  // Market situation in country cc at month i, using today's price-to-rent ratio
  // `ptrToday` moved back in time with the price and rent indexes.
  function marketAt(H, cc, i, ptrToday) {
    const c = H.countries[cc];
    const aH = lastIdx(c.hpi), aR = lastIdx(c.rpi);
    const hi = Math.min(i, aH), ri = Math.min(i, aR);
    const g = function (sr, j) { return sr[j - 60] ? (Math.pow(sr[j] / sr[j - 60], 1 / 5) - 1) * 100 : null; };
    let rt = null;
    for (let j = i; j >= 0 && rt == null; j--) rt = c.rate[j];
    return {
      ptr: ptrToday * (c.hpi[hi] / c.hpi[aH]) / (c.rpi[ri] / c.rpi[aR]),
      rate: rt, hpg5: g(c.hpi, hi), rg5: g(c.rpi, ri),
      infl: c.cpi[yearOf(H, i) - 1] != null ? c.cpi[yearOf(H, i) - 1] : c.cpi[yearOf(H, i) - 2],
    };
  }
  function encode(f) {
    return FEATURES.map(function (d) { return (f[d.key] == null ? 0 : f[d.key]) / d.scale; });
  }
  function featuresOf(market, years, dp, asset) {
    const f = Object.assign({}, market, { years: years, dp: dp });
    ASSETS.forEach(function (a) { f["a_" + a] = a === asset ? 1 : 0; });
    return f;
  }

  /* Training cases: every country × every January start × 5/10/15/20 years × 10/20/30% down
     × each investment, run through the backtest above with standard costs. No random numbers:
     the list is a fixed grid of real historical situations. */
  function historicalCases(H, ptrByCountry) {
    const out = [];
    Object.keys(H.countries).sort().forEach(function (cc) {
      if (!ptrByCountry[cc]) return;
      [5, 10, 15, 20].forEach(function (years) {
        ASSETS.forEach(function (asset) {
          const r = usableRange(H, cc, asset);
          for (let s = r[0]; s + years * 12 <= r[1]; s++) {
            if (monthName(H, s).slice(5) !== "01" || s < 60) continue;
            const m = marketAt(H, cc, s, ptrByCountry[cc]);
            if (m.hpg5 == null || m.rg5 == null || m.rate == null || m.infl == null) continue;
            [0.1, 0.2, 0.3].forEach(function (dp) {
              const priceToday = 1, rentToday = 1 / ptrByCountry[cc] / 12;
              const res = backtest(H, { cc: cc, asset: asset, start: s, years: years, priceToday: priceToday, rentToday: rentToday,
                incomeToday: 0.05, livingToday: 0, savingsToday: 2, dp: dp, term: 30, fixYears: 5,
                buyCost: 0.04, sellCost: 0.03, ownerCost: 0.012, dsti: 1 });
              out.push({ cc: cc, start: s, years: years, asset: asset, dp: dp,
                x: encode(featuresOf(m, years, dp, asset)), y: res.buyWins ? 1 : 0, diff: res.wealthA - res.wealthB });
            });
          }
        });
      });
    });
    return out;
  }

  /* ---------- 5. Neural network: 11 → 16 → 8 → 1, tanh hidden layers, sigmoid output ---------- */
  /* ---------- 4. Neural network: 13 → 16 → 8 → 1, tanh hidden layers, sigmoid output ---------- */
  function Network(sizes, seed) {
    const rng = rngFrom(seed || 1);
    this.sizes = sizes;
    this.W = []; this.b = [];
    this.mW = []; this.vW = []; this.mb = []; this.vb = [];
    for (let l = 0; l < sizes.length - 1; l++) {
      const nIn = sizes[l], nOut = sizes[l + 1];
      const w = new Float64Array(nIn * nOut);
      for (let i = 0; i < w.length; i++) w[i] = rng.normal() * Math.sqrt(1 / nIn);
      this.W.push(w); this.b.push(new Float64Array(nOut));
      this.mW.push(new Float64Array(w.length)); this.vW.push(new Float64Array(w.length));
      this.mb.push(new Float64Array(nOut)); this.vb.push(new Float64Array(nOut));
    }
    this.step = 0;
  }

  Network.prototype.forward = function (x) {
    const acts = [Float64Array.from(x)];
    const L = this.W.length;
    for (let l = 0; l < L; l++) {
      const a = acts[l], nIn = this.sizes[l], nOut = this.sizes[l + 1];
      const z = new Float64Array(nOut), W = this.W[l];
      for (let j = 0; j < nOut; j++) {
        let s = this.b[l][j];
        for (let i = 0; i < nIn; i++) s += W[j * nIn + i] * a[i];
        z[j] = l === L - 1 ? 1 / (1 + Math.exp(-s)) : Math.tanh(s);
      }
      acts.push(z);
    }
    return acts;
  };

  Network.prototype.predict = function (x) {
    const acts = this.forward(x);
    return acts[acts.length - 1][0];
  };

  // One Adam step on a mini-batch with binary cross-entropy. Returns mean loss.
  Network.prototype.trainBatch = function (X, Y, lr) {
    const L = this.W.length;
    const gW = this.W.map(function (w) { return new Float64Array(w.length); });
    const gb = this.b.map(function (b) { return new Float64Array(b.length); });
    let loss = 0;
    for (let n = 0; n < X.length; n++) {
      const acts = this.forward(X[n]);
      const yhat = acts[L][0], y = Y[n];
      loss += -(y * Math.log(yhat + 1e-12) + (1 - y) * Math.log(1 - yhat + 1e-12));
      let delta = Float64Array.of(yhat - y); // sigmoid + cross-entropy
      for (let l = L - 1; l >= 0; l--) {
        const a = acts[l], nIn = this.sizes[l], nOut = this.sizes[l + 1], W = this.W[l];
        const prev = new Float64Array(nIn);
        for (let j = 0; j < nOut; j++) {
          const dj = delta[j];
          gb[l][j] += dj;
          for (let i = 0; i < nIn; i++) {
            gW[l][j * nIn + i] += dj * a[i];
            prev[i] += W[j * nIn + i] * dj;
          }
        }
        if (l > 0) for (let i = 0; i < nIn; i++) prev[i] *= 1 - a[i] * a[i];
        delta = prev;
      }
    }
    this.step++;
    const b1 = 0.9, b2 = 0.999, eps = 1e-8, m = X.length, t = this.step;
    const c1 = 1 - Math.pow(b1, t), c2 = 1 - Math.pow(b2, t);
    const upd = function (param, grad, mom, vel) {
      for (let i = 0; i < param.length; i++) {
        const g = grad[i] / m;
        mom[i] = b1 * mom[i] + (1 - b1) * g;
        vel[i] = b2 * vel[i] + (1 - b2) * g * g;
        param[i] -= (lr * (mom[i] / c1)) / (Math.sqrt(vel[i] / c2) + eps);
      }
    };
    for (let l = 0; l < L; l++) {
      upd(this.W[l], gW[l], this.mW[l], this.vW[l]);
      upd(this.b[l], gb[l], this.mb[l], this.vb[l]);
    }
    return loss / m;
  };

  /* How much each input moves the answer: swap one input for the
     average training value and see how far the probability moves. */
  function attribution(net, x, baseline) {
    const full = net.predict(x);
    return x.map(function (_, i) {
      const y = x.slice();
      y[i] = baseline[i];
      return full - net.predict(y);
    });
  }

  root.RVB_MODEL = {
    rngFrom: rngFrom, distanceKm: distanceKm, weightAt: weightAt, estimateMarket: estimateMarket,
    monthName: monthName, yearOf: yearOf, indexOf: indexOf, lastIdx: lastIdx, firstIdx: firstIdx,
    assetPrice: assetPrice, usableRange: usableRange, priceLevel: priceLevel, monthlyPayment: monthlyPayment,
    backtest: backtest, ASSETS: ASSETS, FEATURES: FEATURES, marketAt: marketAt, encode: encode, featuresOf: featuresOf,
    historicalCases: historicalCases, Network: Network, attribution: attribution,
  };
  if (typeof module !== "undefined") module.exports = root.RVB_MODEL;
})(typeof window !== "undefined" ? window : globalThis);
