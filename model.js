/* Rent vs buy: location weighting, financial simulator and a small neural network.
   Pure functions only; app.js draws the page. Works in the browser and in Node. */
(function (root) {
  "use strict";

  /* ---------- random numbers (seeded, so every run trains the same network) ---------- */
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

  /* ---------- 1. Location: distance-weighted market numbers ---------- */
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

  /* ---------- 2. Financial simulator ---------- */
  function monthlyPayment(loan, yearlyRate, years) {
    if (loan <= 0) return 0;
    const r = yearlyRate / 12, n = years * 12;
    return r === 0 ? loan / n : (loan * r) / (1 - Math.pow(1 + r, -n));
  }

  /* p (all rates as fractions):
     price, rent0 (monthly), savings, income (monthly net), debts (monthly), dsti,
     dp, rate, term, buyCost, sellCost, ownerCost (maintenance + tax per year),
     houseGrowth, rentGrowth, invReturn, horizon, moveProb, discipline.
     opts: { rng, houseVol, invVol, rentVol, track } – no rng means the expected (no-luck) path. */
  function simulate(p, opts) {
    opts = opts || {};
    const rng = opts.rng;
    const houseVol = opts.houseVol == null ? 0.07 : opts.houseVol;
    const invVol = opts.invVol == null ? 0.15 : opts.invVol;
    const rentVol = opts.rentVol == null ? 0.015 : opts.rentVol;

    const upfront = p.price * (p.dp + p.buyCost);
    const loan = p.price * (1 - p.dp);
    const pm = monthlyPayment(loan, p.rate, p.term);
    const maxPayment = p.income * p.dsti - p.debts;
    const res = {
      upfront: upfront, loan: loan, payment: pm, maxPayment: maxPayment,
      cashOk: p.savings >= upfront, paymentOk: pm <= maxPayment,
    };
    res.feasible = res.cashOk && res.paymentOk;

    let value = p.price, rent = p.rent0, bal = loan;
    let invBuy = p.savings - upfront, invRent = p.savings;
    const mr = p.rate / 12;
    const track = opts.track ? [{ year: 0, buy: value * (1 - p.sellCost) - bal + invBuy, rent: invRent, value: value, rent12: rent * 12, owner12: 0 }] : null;
    let years = p.horizon, moved = false;

    for (let t = 0; t < p.horizon; t++) {
      // owner cash out this year: mortgage payments + upkeep; renter: rent
      let paid = 0;
      for (let m = 0; m < 12 && bal > 1e-9; m++) {
        const interest = bal * mr;
        const pay = Math.min(pm, bal + interest);
        bal = bal + interest - pay;
        paid += pay;
      }
      const owner = paid + p.ownerCost * value;
      const renter = rent * 12;
      const ri = rng ? p.invReturn + invVol * rng.normal() : p.invReturn;
      const gh = rng ? p.houseGrowth + houseVol * rng.normal() : p.houseGrowth;
      const gr = rng ? p.rentGrowth + 0.3 * (gh - p.houseGrowth) + rentVol * rng.normal() : p.rentGrowth;

      // whoever pays less invests the difference (only the share they really would invest)
      const diff = owner - renter;
      invBuy *= 1 + ri; invRent *= 1 + ri;
      if (diff > 0) invRent += diff * p.discipline * (1 + ri / 2);
      else invBuy += -diff * p.discipline * (1 + ri / 2);

      value *= 1 + gh;
      rent *= 1 + gr;
      if (track) track.push({ year: t + 1, buy: value * (1 - p.sellCost) - bal + invBuy, rent: invRent, value: value, rent12: renter, owner12: owner });
      // life happens: job change, family, relocation → owner has to sell now
      if (rng && t + 1 < p.horizon && rng() < p.moveProb) { years = t + 1; moved = true; break; }
    }
    res.years = years;
    res.moved = moved;
    res.netBuy = value * (1 - p.sellCost) - bal + invBuy;
    res.netRent = invRent;
    res.buyWins = res.feasible && res.netBuy > res.netRent;
    res.track = track;
    return res;
  }

  function monteCarlo(p, n, seed) {
    const rng = rngFrom(seed || 7);
    let wins = 0;
    const diffs = [];
    for (let i = 0; i < n; i++) {
      const r = simulate(p, { rng: rng });
      if (r.buyWins) wins++;
      diffs.push(r.netBuy - r.netRent);
    }
    diffs.sort(function (a, b) { return a - b; });
    const q = function (x) { return diffs[Math.min(n - 1, Math.floor(x * n))]; };
    return { pBuy: wins / n, p10: q(0.1), p50: q(0.5), p90: q(0.9), diffs: diffs };
  }

  /* ---------- 3. Network inputs ---------- */
  const FEATURES = [
    { key: "ptr", label: "Price-to-rent ratio", unit: "years of rent", scale: 40, lo: 5, hi: 60 },
    { key: "rate", label: "Mortgage interest rate", unit: "%", scale: 10, lo: 0.5, hi: 14, pct: true },
    { key: "houseGrowth", label: "Expected home price growth", unit: "%/yr", scale: 10, lo: -2, hi: 12, pct: true },
    { key: "invReturn", label: "Expected investment return", unit: "%/yr", scale: 10, lo: 2, hi: 14, pct: true },
    { key: "cashRatio", label: "Savings ÷ cash needed to buy", unit: "×", scale: 3, lo: 1, hi: 3 },
    { key: "payRatio", label: "Mortgage payment ÷ bank's limit", unit: "×", scale: 1, lo: 0, hi: 1 },
    { key: "horizon", label: "Years you plan to stay", unit: "years", scale: 30, lo: 1, hi: 30 },
    { key: "moveProb", label: "Yearly chance you must move", unit: "%", scale: 0.25, lo: 0, hi: 0.25, pct: true },
    { key: "discipline", label: "Share of savings you'd really invest", unit: "%", scale: 1, lo: 0, hi: 1, pct: true },
    { key: "dp", label: "Down payment", unit: "% of price", scale: 1, lo: 0.05, hi: 0.5, pct: true },
    { key: "txCost", label: "Buying + selling costs", unit: "% of price", scale: 0.15, lo: 0.02, hi: 0.15, pct: true },
    { key: "ownerCost", label: "Yearly upkeep + property tax", unit: "% of price", scale: 0.03, lo: 0.003, hi: 0.03, pct: true },
    { key: "term", label: "Loan term", unit: "years", scale: 40, lo: 10, hi: 40 },
  ];

  function featuresOf(p) {
    const loan = p.price * (1 - p.dp);
    const pm = monthlyPayment(loan, p.rate, p.term);
    const maxPay = Math.max(1e-9, p.income * p.dsti - p.debts);
    return {
      ptr: p.price / (p.rent0 * 12),
      rate: p.rate * 100,
      houseGrowth: p.houseGrowth * 100,
      invReturn: p.invReturn * 100,
      cashRatio: Math.min(3, p.savings / (p.price * (p.dp + p.buyCost))),
      payRatio: Math.min(2, pm / maxPay),
      horizon: p.horizon,
      moveProb: p.moveProb,
      discipline: p.discipline,
      dp: p.dp,
      txCost: p.buyCost + p.sellCost,
      ownerCost: p.ownerCost,
      term: p.term,
    };
  }

  function encode(f) {
    return FEATURES.map(function (d) { return f[d.key] / d.scale; });
  }

  function outOfRange(f) {
    return FEATURES.filter(function (d) { return f[d.key] < d.lo - 1e-9 || f[d.key] > d.hi + 1e-9; });
  }

  /* Random training case. Everything is a ratio, so price is fixed at 1 and
     income/savings are chosen to hit the sampled ratios. Price-to-rent ratios
     come from the real city data so the network sees realistic markets. */
  function sampleCase(rng, data) {
    const u = function (a, b) { return a + (b - a) * rng(); };
    const ptrs = data.ptrs;
    const ptr = Math.max(5, Math.min(60, ptrs[Math.floor(rng() * ptrs.length)] * u(0.8, 1.2)));
    const dp = u(0.05, 0.5), buyCost = u(0.01, 0.08), sellCost = u(0.01, 0.07);
    const rate = u(0.005, 0.14), term = Math.round(u(10, 40));
    const houseGrowth = u(-0.02, 0.12);
    const p = {
      price: 1, rent0: 1 / (ptr * 12), dp: dp, rate: rate, term: term,
      buyCost: buyCost, sellCost: sellCost, ownerCost: u(0.003, 0.03),
      houseGrowth: houseGrowth, rentGrowth: houseGrowth + u(-0.01, 0.01),
      invReturn: u(0.02, 0.14), horizon: Math.round(u(1, 30)),
      moveProb: rng() < 0.3 ? u(0, 0.03) : u(0, 0.25), discipline: rng() < 0.3 ? 1 : u(0, 1),
      dsti: 0.4, debts: 0,
    };
    // Only cases the bank would allow: the network judges whether buying pays off,
    // the hard rules (cash and payment limit) are checked separately.
    const cashRatio = Math.exp(u(0, Math.log(3)));
    const payRatio = u(0.15, 1);
    p.savings = cashRatio * (dp + buyCost);
    p.income = monthlyPayment(1 - dp, rate, term) / payRatio / p.dsti;
    return p;
  }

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

  function makeTrainingSet(data, n, seed) {
    const rng = rngFrom(seed);
    const X = [], Y = [], P = [];
    for (let i = 0; i < n; i++) {
      const p = sampleCase(rng, data);
      X.push(encode(featuresOf(p)));
      Y.push(simulate(p, { rng: rng }).buyWins ? 1 : 0);
      P.push(p);
    }
    return { X: X, Y: Y, P: P };
  }

  root.RVB_MODEL = {
    rngFrom: rngFrom, distanceKm: distanceKm, weightAt: weightAt, estimateMarket: estimateMarket,
    monthlyPayment: monthlyPayment, simulate: simulate, monteCarlo: monteCarlo,
    FEATURES: FEATURES, featuresOf: featuresOf, encode: encode, outOfRange: outOfRange,
    sampleCase: sampleCase, makeTrainingSet: makeTrainingSet, Network: Network, attribution: attribution,
  };
  if (typeof module !== "undefined") module.exports = root.RVB_MODEL;
})(typeof window !== "undefined" ? window : globalThis);
