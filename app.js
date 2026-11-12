/* Rent or Buy Advisor – page logic. Maths lives in model.js. */
(function () {
  "use strict";
  const M = window.RVB_MODEL, DATA = window.RVB_DATA, WORLD = window.RVB_WORLD;
  DATA.ptrs = DATA.cities.flatMap(function (c) { return [c.ptr, c.ptr_out]; }).filter(function (x) { return x > 0; });
  const byName = new Map(DATA.cities.map(function (c) { return [c.n, c]; }));
  const $ = function (id) { return document.getElementById(id); };
  const eur = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
  const eurK = function (v) {
    const a = Math.abs(v), sign = v < 0 ? "−" : "";
    return a >= 1e6 ? sign + "€" + (a / 1e6).toFixed(2) + "M" : a >= 1e4 ? sign + "€" + Math.round(a / 1e3) + "k" : sign + eur.format(a);
  };
  const pct = function (v, d) { return (v * 100).toFixed(d == null ? 1 : d) + "%"; };
  const css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };
  const tip = $("tip");
  function showTip(ev, html) { tip.innerHTML = html; tip.hidden = false; tip.style.left = Math.min(ev.clientX + 12, innerWidth - 270) + "px"; tip.style.top = ev.clientY + 12 + "px"; }
  function hideTip() { tip.hidden = true; }

  const TRAIN_N = 60000, EPOCHS = 12, BATCH = 128, HIDDEN = [16, 8];
  const state = { ready: false, lat: 52.52, lon: 13.405, label: "Berlin, Germany", market: null, net: null, baseline: null, trained: false, lossLog: [], val: null, seed: 11 };

  /* ---------------- inputs ---------------- */
  const dl = $("cities");
  DATA.cities.slice().sort(function (a, b) { return a.n.localeCompare(b.n); }).forEach(function (c) {
    const o = document.createElement("option"); o.value = c.n; dl.appendChild(o);
  });
  $("place").value = state.label;
  $("place").addEventListener("change", function () {
    const c = byName.get($("place").value.trim());
    if (c) setPlace(c.lat, c.lon, c.n, true);
  });

  function num(id) { const v = parseFloat($(id).value); return isFinite(v) ? v : null; }

  function readParams() {
    const mk = state.market.vars;
    const centre = $("area").value === "c";
    const size = num("size") || 65;
    const ppm = centre ? (mk.p_c.value || mk.p_o.value) : (mk.p_o.value || mk.p_c.value);
    const ptr = centre ? (mk.ptr.value || mk.ptr_out.value) : (mk.ptr_out.value || mk.ptr.value);
    const autoPrice = ppm * size;
    const price = num("price") || autoPrice;
    const autoRent = price / ptr / 12;
    const rent = num("rent") || autoRent;
    const infl = mk.infl.value / 100;
    const autoGrowth = 0.5 * (mk.hpg.value / 100) + 0.5 * infl;
    const houseGrowth = num("houseGrowth") != null ? num("houseGrowth") / 100 : autoGrowth;
    const autoRate = mk.rate.value / 100;
    const p = {
      price: price, rent0: rent, savings: num("savings") || 0, income: num("income") || 0, debts: num("debts") || 0,
      dsti: (num("dsti") || 40) / 100, dp: Math.min(1, (num("dp") == null ? 20 : num("dp")) / 100),
      rate: num("rate") != null ? num("rate") / 100 : autoRate, term: num("term") || 30,
      buyCost: (num("buyCost") || 0) / 100, sellCost: (num("sellCost") || 0) / 100, ownerCost: (num("ownerCost") || 0) / 100,
      houseGrowth: houseGrowth, rentGrowth: houseGrowth,
      invReturn: num("invReturn") != null ? num("invReturn") / 100 : infl + 0.04,
      horizon: Math.max(1, Math.min(40, Math.round(num("horizon") || 10))),
      moveProb: parseFloat($("stability").value), discipline: parseFloat($("discipline").value) / 100,
    };
    $("price").placeholder = Math.round(autoPrice).toLocaleString("en-IE");
    $("rent").placeholder = Math.round(price / ptr / 12).toLocaleString("en-IE");
    $("rate").placeholder = (autoRate * 100).toFixed(2);
    $("houseGrowth").placeholder = (autoGrowth * 100).toFixed(1);
    $("invReturn").placeholder = ((infl + 0.04) * 100).toFixed(1);
    return { p: p, ppm: ppm, ptr: ptr, size: size, centre: centre };
  }

  /* ---------------- map ---------------- */
  const mapSvg = d3.select("#map");
  const W = 960, H = 500;
  const land = topojson.feature(WORLD, WORLD.objects.countries);
  const borders = topojson.mesh(WORLD, WORLD.objects.countries, function (a, b) { return a !== b; });
  const proj = d3.geoNaturalEarth1().fitExtent([[8, 8], [W - 8, H - 8]], { type: "Sphere" });
  const path = d3.geoPath(proj);
  const gMap = mapSvg.append("g");
  gMap.append("path").attr("d", path({ type: "Sphere" })).attr("fill", "var(--sea)");
  gMap.append("path").attr("d", path(land)).attr("fill", "var(--land)");
  gMap.append("path").attr("d", path(borders)).attr("fill", "none").attr("stroke", "var(--bg)").attr("stroke-width", 0.6).attr("class", "borders");
  const ring = gMap.append("path").attr("fill", "var(--buy)").attr("fill-opacity", 0.08).attr("stroke", "var(--buy)").attr("stroke-dasharray", "4 3");
  const dotsG = gMap.append("g");
  const pin = gMap.append("g").attr("pointer-events", "none");
  pin.append("circle").attr("r", 9).attr("fill", "none").attr("stroke", "var(--ink)").attr("stroke-width", 2);
  pin.append("circle").attr("r", 3).attr("fill", "var(--ink)");
  let zoomK = 1;

  function ptrColor(v) {
    if (v == null) return css("--muted");
    const t = Math.max(0, Math.min(1, (v - 10) / 20));
    return t < 0.5 ? d3.interpolateRgb(css("--buy"), css("--land"))(t * 2) : d3.interpolateRgb(css("--land"), css("--rent"))((t - 0.5) * 2);
  }
  const dots = dotsG.selectAll("circle").data(DATA.cities).join("circle")
    .attr("cx", function (c) { return proj([c.lon, c.lat])[0]; })
    .attr("cy", function (c) { return proj([c.lon, c.lat])[1]; })
    .attr("stroke", "var(--surface)").attr("stroke-width", 0.4)
    .on("mousemove", function (ev, c) {
      const r = state.market && state.market.rows.find(function (x) { return x.city === c; });
      showTip(ev, "<b>" + c.n + "</b><br>Price-to-rent " + (c.ptr || c.ptr_out || "–") + (c.p_c ? "<br>" + eur.format(c.p_c) + "/m² centre" : "") + (r ? "<br>" + Math.round(r.d) + " km away · weight " + (r.share * 100).toFixed(2) + "%" : ""));
    })
    .on("mouseleave", hideTip);

  const zoom = d3.zoom().scaleExtent([1, 60]).on("zoom", function (ev) {
    zoomK = ev.transform.k;
    gMap.attr("transform", ev.transform);
    gMap.select(".borders").attr("stroke-width", 0.6 / zoomK);
    ring.attr("stroke-width", 1.2 / zoomK);
    pin.attr("transform", pinTransform());
    sizeDots();
  });
  mapSvg.call(zoom);
  mapSvg.on("click", function (ev) {
    const xy = d3.pointer(ev, gMap.node());
    const ll = proj.invert(xy);
    if (!ll || !isFinite(ll[0])) return;
    const near = DATA.cities.reduce(function (best, c) {
      const d = M.distanceKm(ll[1], ll[0], c.lat, c.lon);
      return d < best.d ? { c: c, d: d } : best;
    }, { c: null, d: Infinity });
    const label = near.d < 15 ? near.c.n : Math.round(near.d) + " km from " + near.c.n;
    setPlace(ll[1], ll[0], label, false);
  });
  function pinTransform() { const p = proj([state.lon, state.lat]); return "translate(" + p[0] + "," + p[1] + ") scale(" + 1 / zoomK + ")"; }
  function sizeDots() {
    const max = state.market ? state.market.rows[0].share : 1;
    const share = new Map(state.market ? state.market.rows.map(function (r) { return [r.city, r.share]; }) : []);
    dots.attr("r", function (c) { return (1.8 + 8 * Math.sqrt((share.get(c) || 0) / max)) / zoomK; });
  }
  function zoomToPlace(animate) {
    const circle = d3.geoCircle().center([state.lon, state.lat]).radius(Math.max(0.5, (+$("radius").value * 2.2) / 111.2))();
    const b = path.bounds(circle);
    const dx = b[1][0] - b[0][0], dy = b[1][1] - b[0][1];
    const k = Math.max(1, Math.min(60, 0.9 / Math.max(dx / W, dy / H)));
    const c = proj([state.lon, state.lat]);
    const t = d3.zoomIdentity.translate(W / 2 - k * c[0], H / 2 - k * c[1]).scale(k);
    (animate ? mapSvg.transition().duration(700) : mapSvg).call(zoom.transform, t);
  }
  $("zoom-place").addEventListener("click", function () { zoomToPlace(true); });
  $("zoom-world").addEventListener("click", function () { mapSvg.transition().duration(700).call(zoom.transform, d3.zoomIdentity); });

  function drawMapState() {
    ring.attr("d", path(d3.geoCircle().center([state.lon, state.lat]).radius(+$("radius").value / 111.2)()));
    pin.attr("transform", pinTransform());
    dots.attr("fill", function (c) { return ptrColor(c.ptr || c.ptr_out); });
    sizeDots();
  }

  function setPlace(lat, lon, label, fromSearch) {
    state.lat = lat; state.lon = lon; state.label = label;
    if (!fromSearch) $("place").value = label;
    try { localStorage.setItem("rvb-place", JSON.stringify({ lat: lat, lon: lon, label: label })); } catch (e) { /* storage off */ }
    updateMarket();
    zoomToPlace(true);
  }

  function updateMarket() {
    state.market = M.estimateMarket(DATA, state.lat, state.lon, +$("radius").value);
    drawMapState();
    renderMarket();
    recompute();
  }

  function renderMarket() {
    const v = state.market.vars;
    const src = function (key) {
      const x = v[key];
      return Math.round(x.nearShare * 100) + "% of weight within " + (2 * +$("radius").value).toLocaleString("en-IE") + " km · " + x.effectiveN.toFixed(1) + " effective data points";
    };
    const rows = [
      ["Price per m², centre", eur.format(v.p_c.value), src("p_c")],
      ["Price per m², outside centre", eur.format(v.p_o.value), src("p_o")],
      ["Price-to-rent, centre", v.ptr.value.toFixed(1) + " yrs", src("ptr")],
      ["Price-to-rent, outside", v.ptr_out.value.toFixed(1) + " yrs", src("ptr_out")],
      ["Rent 1-bed / 3-bed, centre", eur.format(v.r1.value) + " / " + eur.format(v.r3.value), src("r1")],
      ["Price-to-income ratio", v.pti.value.toFixed(1), src("pti")],
      ["Mortgage rate", v.rate.value.toFixed(2) + "%", src("rate")],
      ["House prices, yearly since 2015", v.hpg.value.toFixed(1) + "%", src("hpg")],
      ["Inflation, average 2015–24", v.infl.value.toFixed(1) + "%", src("infl")],
    ];
    $("market-kv").innerHTML = rows.map(function (r) { return "<dt>" + r[0] + "<span class='src'>" + r[2] + "</span></dt><dd>" + r[1] + "</dd>"; }).join("");
    const top = state.market.rows.slice(0, 10), max = top[0].share;
    $("near").innerHTML = top.map(function (r) {
      const cc = DATA.countries[r.city.cc] || {};
      const t = "Mortgage rate: " + (cc.rate != null ? cc.rate + "% (" + cc.rateSrc + ")" : "no data") + " · House prices: " + (cc.hpg != null ? cc.hpg + "%/yr (" + cc.hpgSrc + ")" : "no data");
      return "<tr title='" + t.replace(/'/g, "") + "'><td>" + r.city.n + "</td><td class='r num'>" + Math.round(r.d).toLocaleString("en-IE") + " km</td><td class='r num'><span class='bar' style='width:" + Math.round(40 * r.share / max) + "px'></span>" + (r.share * 100).toFixed(1) + "%</td><td class='r num'>" + (r.city.ptr || r.city.ptr_out || "–") + "</td></tr>";
    }).join("");
  }

  /* ---------------- results ---------------- */
  let last = null;
  function recompute() {
    if (!state.market) return;
    $("radius-out").textContent = (+$("radius").value).toLocaleString("en-IE") + " km";
    $("discipline-out").textContent = $("discipline").value + "%";
    const r = readParams(), p = r.p;
    const exp = M.simulate(p, { track: true });
    const mc = M.monteCarlo(p, 2000, 7);
    const feats = M.featuresOf(p);
    const x = M.encode(feats);
    last = { r: r, p: p, exp: exp, mc: mc, feats: feats, x: x };
    renderVerdict();
    drawWealth();
    drawHist();
    renderFacts();
    if (state.trained) { drawNet(); drawAttr(); }
  }

  function renderVerdict() {
    const L = last, p = L.p, e = L.exp;
    const nn = state.ready ? state.net.predict(L.x) : null;
    const prob = nn != null ? nn : L.mc.pBuy;
    const buy = prob >= 0.5 && e.feasible;
    $("v-place").textContent = state.label;
    const a = $("v-answer");
    a.textContent = !e.feasible ? "Rent for now" : buy ? "Buy" : "Rent";
    a.className = "answer " + (buy ? "buy" : "rent");
    let text;
    if (!e.feasible) {
      const why = [];
      if (!e.cashOk) why.push("you need " + eur.format(e.upfront) + " in cash (down payment + buying costs) and have " + eur.format(p.savings));
      if (!e.paymentOk) why.push("the payment of " + eur.format(e.payment) + "/month is above the bank limit of " + eur.format(Math.max(0, e.maxPayment)) + "/month");
      text = "Buying this home is not possible yet: " + why.join(", and ") + "." +
        (nn != null ? " If the bank allowed it, the network would give buying a " + pct(nn, 0) + " chance to come out ahead." : "");
    } else {
      const sure = Math.abs(prob - 0.5) > 0.3 ? "is clearly the better choice" : Math.abs(prob - 0.5) > 0.12 ? "is probably the better choice" : "is only slightly more likely to pay off";
      text = (buy ? "Buying" : "Renting") + " " + sure + " over " + p.horizon + " years. " +
        (nn != null ? "The neural network gives buying a " + pct(nn, 0) + " chance to win; the full simulation says " + pct(L.mc.pBuy, 0) + "." : "Simulation: buying wins in " + pct(L.mc.pBuy, 0) + " of futures. The network is still training.");
    }
    $("v-text").textContent = text;
    $("v-mark-nn").style.left = (prob * 100) + "%";
    $("v-pct").textContent = "P(buy wins) " + pct(prob, 0);
    const chips = [];
    const oor = M.outOfRange(L.feats);
    chips.push(e.cashOk ? "<span class='chip ok'>Enough cash</span>" : "<span class='chip warn'>Not enough cash</span>");
    chips.push(e.paymentOk ? "<span class='chip ok'>Payment within limit</span>" : "<span class='chip warn'>Payment over limit</span>");
    const be = e.track.find(function (t) { return t.year > 0 && t.buy > t.rent; });
    chips.push("<span class='chip'>" + (be ? "Break-even in year " + be.year : "No break-even within " + p.horizon + " yrs") + "</span>");
    const fivePct = p.price * 0.05 / 12;
    chips.push("<span class='chip'>5% rule: rent " + (p.rent0 < fivePct ? "<" : ">") + " " + eur.format(fivePct) + "</span>");
    if (oor.length) chips.push("<span class='chip warn' title='" + oor.map(function (f) { return f.label; }).join(", ") + "'>Outside training range: trust the simulation</span>");
    $("v-chips").innerHTML = chips.join("");
    const kv = [
      ["Home price", eur.format(p.price), L.r.size + " m² × " + eur.format(p.price / L.r.size) + "/m²"],
      ["Rent for the same home", eur.format(p.rent0) + "/mo", "price ÷ price-to-rent " + (p.price / p.rent0 / 12).toFixed(1) + " ÷ 12"],
      ["Mortgage payment", eur.format(e.payment) + "/mo", eur.format(e.loan) + " at " + (p.rate * 100).toFixed(2) + "% for " + p.term + " yrs"],
      ["Owner costs, year 1", eur.format(p.ownerCost * p.price / 12) + "/mo", "upkeep, tax, insurance"],
      ["Cash needed to buy", eur.format(e.upfront), "down payment + " + (p.buyCost * 100).toFixed(1) + "% costs"],
      ["Wealth after " + p.horizon + " yrs, buy", eurK(e.netBuy), "expected path"],
      ["Wealth after " + p.horizon + " yrs, rent", eurK(e.netRent), "expected path"],
    ];
    $("v-kv").innerHTML = kv.map(function (r) { return "<dt>" + r[0] + "<span class='src'>" + r[2] + "</span></dt><dd>" + r[1] + "</dd>"; }).join("");
  }

  function axisStyle(g) { g.attr("class", "axis"); g.select(".domain").remove(); }

  function drawWealth() {
    const svg = d3.select("#wealth"); svg.selectAll("*").remove();
    const t = last.exp.track, m = { l: 56, r: 16, t: 10, b: 28 }, w = 760, h = 280;
    const x = d3.scaleLinear().domain([0, last.p.horizon]).range([m.l, w - m.r]);
    const ext = d3.extent(t.flatMap(function (d) { return [d.buy, d.rent]; }));
    const y = d3.scaleLinear().domain([Math.min(0, ext[0]), ext[1]]).nice().range([h - m.b, m.t]);
    svg.append("g").attr("class", "grid").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(5).tickSize(-(w - m.l - m.r)).tickFormat("")).select(".domain").remove();
    svg.append("g").attr("transform", "translate(0," + (h - m.b) + ")").call(d3.axisBottom(x).ticks(Math.min(10, last.p.horizon)).tickFormat(function (d) { return "yr " + d; })).call(axisStyle);
    svg.append("g").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(5).tickFormat(eurK)).call(axisStyle);
    [["buy", "--buy"], ["rent", "--rent"]].forEach(function (s) {
      svg.append("path").datum(t).attr("fill", "none").attr("stroke", "var(" + s[1] + ")").attr("stroke-width", 2.5)
        .attr("d", d3.line().x(function (d) { return x(d.year); }).y(function (d) { return y(d[s[0]]); }));
      const e = t[t.length - 1];
      svg.append("circle").attr("cx", x(e.year)).attr("cy", y(e[s[0]])).attr("r", 4).attr("fill", "var(" + s[1] + ")");
    });
    const be = t.find(function (d) { return d.year > 0 && d.buy > d.rent; });
    if (be && last.exp.feasible) {
      svg.append("line").attr("x1", x(be.year)).attr("x2", x(be.year)).attr("y1", m.t).attr("y2", h - m.b).attr("stroke", "var(--muted)").attr("stroke-dasharray", "3 3");
      svg.append("text").attr("x", x(be.year) + 4).attr("y", m.t + 10).text("buying pulls ahead");
    }
    const hover = svg.append("rect").attr("x", m.l).attr("y", m.t).attr("width", w - m.l - m.r).attr("height", h - m.t - m.b).attr("fill", "transparent");
    hover.on("mousemove", function (ev) {
      const yr = Math.round(x.invert(d3.pointer(ev)[0])), d = t[Math.max(0, Math.min(t.length - 1, yr))];
      showTip(ev, "<b>Year " + d.year + "</b><br>Buy: " + eur.format(d.buy) + "<br>Rent: " + eur.format(d.rent) + (d.year ? "<br>Owner paid " + eur.format(d.owner12) + " · renter paid " + eur.format(d.rent12) : ""));
    }).on("mouseleave", hideTip);
    const p = last.p;
    $("future-sub").textContent = "Expected path with no luck either way: homes grow " + (p.houseGrowth * 100).toFixed(1) + "%/yr, rents too, investments earn " + (p.invReturn * 100).toFixed(1) + "%/yr, and " + Math.round(p.discipline * 100) + "% of any monthly saving gets invested." + (last.exp.feasible ? "" : " Buying is not possible yet, so the blue line shows what would happen if it were.");
  }

  function drawHist() {
    const svg = d3.select("#hist"); svg.selectAll("*").remove();
    const mc = last.mc, d = mc.diffs, m = { l: 16, r: 16, t: 8, b: 28 }, w = 760, h = 170;
    const lo = d[Math.floor(d.length * 0.01)], hi = d[Math.floor(d.length * 0.99)];
    const x = d3.scaleLinear().domain([Math.min(lo, 0), Math.max(hi, 0)]).nice().range([m.l, w - m.r]);
    const bins = d3.bin().domain(x.domain()).thresholds(40)(d.filter(function (v) { return v >= x.domain()[0] && v <= x.domain()[1]; }));
    const y = d3.scaleLinear().domain([0, d3.max(bins, function (b) { return b.length; })]).range([h - m.b, m.t]);
    svg.append("g").selectAll("rect").data(bins).join("rect")
      .attr("x", function (b) { return x(b.x0) + 0.5; }).attr("width", function (b) { return Math.max(0, x(b.x1) - x(b.x0) - 1); })
      .attr("y", function (b) { return y(b.length); }).attr("height", function (b) { return y(0) - y(b.length); })
      .attr("fill", function (b) { return (b.x0 + b.x1) / 2 >= 0 ? "var(--buy)" : "var(--rent)"; }).attr("opacity", 0.85);
    svg.append("line").attr("x1", x(0)).attr("x2", x(0)).attr("y1", m.t).attr("y2", h - m.b).attr("stroke", "var(--ink)");
    svg.append("g").attr("transform", "translate(0," + (h - m.b) + ")").call(d3.axisBottom(x).ticks(7).tickFormat(eurK)).call(axisStyle);
    svg.append("text").attr("x", x(0) + 6).attr("y", m.t + 10).text("buy ahead →");
    svg.append("text").attr("x", x(0) - 6).attr("y", m.t + 10).attr("text-anchor", "end").text("← rent ahead");
    $("mc-sub").textContent = "Each future draws random home prices (±7%/yr), market returns (±15%/yr) and rents, and may force a move early. Buying ends ahead in " + pct(mc.pBuy, 0) + " of them. Middle outcome: " + (mc.p50 >= 0 ? "buy ahead by " : "rent ahead by ") + eurK(Math.abs(mc.p50)) + "; 1 in 10 futures is worse than " + eurK(mc.p10) + ", 1 in 10 better than " + eurK(mc.p90) + " (buy minus rent).";
  }

  /* ---------------- neural network ---------------- */
  function trainingRun() {
    state.trained = false;
    state.ready = false;
    state.lossLog = [];
    const bar = $("train-bar"), txt = $("train-text");
    $("retrain").disabled = true;
    const rng = M.rngFrom(state.seed);
    const X = [], Y = [];
    const net = new M.Network([M.FEATURES.length].concat(HIDDEN, [1]), state.seed + 1);
    state.net = net;
    let i = 0;
    function gen() {
      const end = Math.min(TRAIN_N, i + 4000);
      for (; i < end; i++) {
        const p = M.sampleCase(rng, DATA);
        X.push(M.encode(M.featuresOf(p)));
        Y.push(M.simulate(p, { rng: rng }).buyWins ? 1 : 0);
      }
      bar.style.width = (i / TRAIN_N) * 20 + "%";
      txt.textContent = "Simulating training futures: " + i.toLocaleString("en-IE") + " / " + TRAIN_N.toLocaleString("en-IE");
      if (i < TRAIN_N) setTimeout(gen, 0); else startTrain();
    }
    let epoch = 0, pos = 0, order, acc = 0, accN = 0, lastDraw = 0;
    function shuffle() { order = d3.range(X.length); for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); const t = order[k]; order[k] = order[j]; order[j] = t; } }
    function startTrain() {
      state.baseline = M.FEATURES.map(function (_, f) { return d3.mean(X, function (r) { return r[f]; }); });
      shuffle();
      setTimeout(trainFrame, 0);
    }
    function trainFrame() {
      const t0 = performance.now();
      while (performance.now() - t0 < 40 && epoch < EPOCHS) {
        const b = order.slice(pos, pos + BATCH);
        acc += net.trainBatch(b.map(function (k) { return X[k]; }), b.map(function (k) { return Y[k]; }), epoch < 8 ? 0.003 : 0.001);
        accN++;
        pos += BATCH;
        if (accN === 30) { state.lossLog.push(acc / accN); acc = 0; accN = 0; }
        if (pos >= X.length) { epoch++; pos = 0; shuffle(); }
      }
      bar.style.width = 20 + (epoch + pos / X.length) / EPOCHS * 70 + "%";
      txt.textContent = "Training: pass " + Math.min(EPOCHS, epoch + 1) + " of " + EPOCHS + " over " + TRAIN_N.toLocaleString("en-IE") + " futures · loss " + (state.lossLog.length ? state.lossLog[state.lossLog.length - 1].toFixed(3) : "–");
      state.trained = true; // show the network as it learns
      const now = performance.now();
      if (now - lastDraw > 300 || epoch >= EPOCHS) { lastDraw = now; drawLoss(); drawNet(); drawAttr(); }
      if (epoch < EPOCHS) setTimeout(trainFrame, 0); else { state.ready = true; validate(); }
    }
    function validate() {
      const vr = M.rngFrom(state.seed + 99), pts = [];
      let k = 0;
      (function step() {
        for (const end = Math.min(300, k + 30); k < end; k++) {
          const p = M.sampleCase(vr, DATA);
          pts.push({ sim: M.monteCarlo(p, 300, k + 1).pBuy, nn: net.predict(M.encode(M.featuresOf(p))) });
        }
        bar.style.width = 90 + k / 30 + "%";
        txt.textContent = "Checking against the full simulation: " + k + " / 300";
        if (k < 300) { setTimeout(step, 0); return; }
        state.val = pts;
        const agree = d3.mean(pts, function (d) { return (d.sim >= 0.5) === (d.nn >= 0.5) ? 1 : 0; });
        const mae = d3.mean(pts, function (d) { return Math.abs(d.sim - d.nn); });
        txt.textContent = "Trained on " + TRAIN_N.toLocaleString("en-IE") + " futures · agrees with the simulation on " + pct(agree, 0) + " of new cases · average gap " + (mae * 100).toFixed(1) + " points";
        $("val-text").textContent = "300 new cases the network never saw. Same side of 50% as the simulation: " + pct(agree, 0) + ". Average gap: " + (mae * 100).toFixed(1) + " percentage points.";
        $("retrain").disabled = false;
        drawCalib();
        recompute();
      })();
    }
    gen();
  }
  $("retrain").addEventListener("click", function () { state.seed += 17; trainingRun(); });

  function drawLoss() {
    const svg = d3.select("#loss"); svg.selectAll("*").remove();
    const L = state.lossLog, m = { l: 40, r: 24, t: 8, b: 24 }, w = 380, h = 150, perEpoch = TRAIN_N / BATCH / 30;
    if (!L.length) return;
    const x = d3.scaleLinear().domain([0, EPOCHS * perEpoch]).range([m.l, w - m.r]);
    const y = d3.scaleLinear().domain([0, Math.max(0.8, d3.max(L))]).nice().range([h - m.b, m.t]);
    svg.append("g").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(4)).call(axisStyle);
    svg.append("g").attr("transform", "translate(0," + (h - m.b) + ")").call(d3.axisBottom(x).tickValues(d3.range(0, EPOCHS + 1, 3).map(function (e) { return e * perEpoch; })).tickFormat(function (d) { return "pass " + Math.round(d / perEpoch); })).call(axisStyle);
    svg.append("path").datum(L).attr("fill", "none").attr("stroke", "var(--buy)").attr("stroke-width", 1.8).attr("d", d3.line().x(function (d, i) { return x(i); }).y(y));
  }

  function drawCalib() {
    const svg = d3.select("#calib"); svg.selectAll("*").remove();
    if (!state.val) return;
    const m = { l: 40, r: 10, t: 8, b: 30 }, w = 380, h = 190;
    const x = d3.scaleLinear().domain([0, 1]).range([m.l, w - m.r]), y = d3.scaleLinear().domain([0, 1]).range([h - m.b, m.t]);
    svg.append("g").attr("transform", "translate(0," + (h - m.b) + ")").call(d3.axisBottom(x).ticks(5).tickFormat(d3.format(".0%"))).call(axisStyle);
    svg.append("g").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(5).tickFormat(d3.format(".0%"))).call(axisStyle);
    svg.append("line").attr("x1", x(0)).attr("y1", y(0)).attr("x2", x(1)).attr("y2", y(1)).attr("stroke", "var(--muted)").attr("stroke-dasharray", "3 3");
    svg.append("g").selectAll("circle").data(state.val).join("circle").attr("cx", function (d) { return x(d.sim); }).attr("cy", function (d) { return y(d.nn); }).attr("r", 2.6)
      .attr("fill", function (d) { return d.nn >= 0.5 ? "var(--buy)" : "var(--rent)"; }).attr("opacity", 0.75);
    svg.append("text").attr("x", w - m.r).attr("y", h - 2).attr("text-anchor", "end").text("simulation: share of futures where buying won");
    svg.append("text").attr("x", m.l + 4).attr("y", m.t + 10).text("network");
  }

  function fmtFeature(f, v) {
    if (f.key === "ptr") return v.toFixed(1);
    if (f.key === "rate" || f.key === "houseGrowth" || f.key === "invReturn") return v.toFixed(1) + "%";
    if (f.key === "cashRatio" || f.key === "payRatio") return v.toFixed(2) + "×";
    if (f.key === "horizon" || f.key === "term") return v + " yrs";
    return (v * 100).toFixed(f.key === "ownerCost" ? 1 : 0) + "%";
  }

  function drawNet() {
    if (!last || !state.net) return;
    const svg = d3.select("#net"); svg.selectAll("*").remove();
    const net = state.net, acts = net.forward(last.x), sizes = net.sizes;
    const w = 900, h = 440, xs = [250, 470, 650, 820];
    const pos = sizes.map(function (n, l) {
      const gap = Math.min(31, (h - 40) / n);
      return d3.range(n).map(function (i) { return [xs[l], h / 2 + (i - (n - 1) / 2) * gap]; });
    });
    const buy = css("--buy"), rent = css("--rent");
    // effect of each neuron on the output for YOUR inputs (backpropagated gradient)
    const L = sizes.length - 1, grad = [];
    grad[L] = [acts[L][0] * (1 - acts[L][0])];
    for (let l = L - 1; l >= 1; l--) {
      grad[l] = d3.range(sizes[l]).map(function (i) {
        let g = 0;
        for (let j = 0; j < sizes[l + 1]; j++) g += net.W[l][j * sizes[l] + i] * grad[l + 1][j];
        return g * (1 - acts[l][i] * acts[l][i]);
      });
    }
    const edges = [];
    for (let l = 0; l < L; l++) {
      for (let j = 0; j < sizes[l + 1]; j++) for (let i = 0; i < sizes[l]; i++) {
        const wgt = net.W[l][j * sizes[l] + i], s = wgt * acts[l][i];
        edges.push({ l: l, i: i, j: j, w: wgt, s: s, e: s * grad[l + 1][j] });
      }
    }
    const maxE = d3.max(edges, function (e) { return Math.abs(e.e); }) || 1;
    svg.append("g").selectAll("line").data(edges).join("line")
      .attr("x1", function (e) { return pos[e.l][e.i][0]; }).attr("y1", function (e) { return pos[e.l][e.i][1]; })
      .attr("x2", function (e) { return pos[e.l + 1][e.j][0]; }).attr("y2", function (e) { return pos[e.l + 1][e.j][1]; })
      .attr("stroke", function (e) { return e.e >= 0 ? buy : rent; })
      .attr("stroke-width", function (e) { return 0.3 + 3.2 * Math.sqrt(Math.abs(e.e) / maxE); })
      .attr("stroke-opacity", function (e) { return 0.06 + 0.8 * Math.sqrt(Math.abs(e.e) / maxE); })
      .on("mousemove", function (ev, e) { showTip(ev, "Weight " + e.w.toFixed(3) + "<br>Signal (weight × input) " + e.s.toFixed(3) + "<br>Pushes towards " + (e.e >= 0 ? "buying" : "renting")); })
      .on("mouseleave", hideTip);
    const nodeG = svg.append("g");
    sizes.forEach(function (n, l) {
      const isIn = l === 0, isOut = l === sizes.length - 1;
      nodeG.append("g").selectAll("circle").data(d3.range(n)).join("circle")
        .attr("cx", function (i) { return pos[l][i][0]; }).attr("cy", function (i) { return pos[l][i][1]; })
        .attr("r", isOut ? 22 : 9)
        .attr("fill", function (i) {
          const a = acts[l][i];
          if (isOut) return d3.interpolateRgb(rent, buy)(a);
          return d3.interpolateRgb(css("--surface"), css("--muted"))(Math.min(1, Math.abs(a)));
        })
        .attr("stroke", "var(--line)").attr("stroke-width", 1.2)
        .on("mousemove", function (ev, i) {
          const a = acts[l][i];
          const head = isIn ? M.FEATURES[i].label : isOut ? "Output: chance buying wins" : "Hidden layer " + l + ", neuron " + (i + 1);
          showTip(ev, "<b>" + head + "</b><br>" + (isIn ? "Your value " + fmtFeature(M.FEATURES[i], last.feats[M.FEATURES[i].key]) + " → scaled " + a.toFixed(2) : isOut ? pct(a, 1) : "Activation " + a.toFixed(3) + " (tanh, −1…1)"));
        })
        .on("mouseleave", hideTip);
    });
    nodeG.append("g").selectAll("text").data(M.FEATURES).join("text")
      .attr("x", xs[0] - 16).attr("y", function (f, i) { return pos[0][i][1] + 4; }).attr("text-anchor", "end")
      .html(function (f) { return f.label + " <tspan class='muted'>" + fmtFeature(f, last.feats[f.key]) + "</tspan>"; });
    const out = acts[sizes.length - 1][0];
    svg.append("text").attr("x", xs[3]).attr("y", h / 2 + 42).attr("text-anchor", "middle").attr("font-weight", 600).text("Buy: " + pct(out, 0));
    [["Inputs", 0], ["Hidden 1 (16)", 1], ["Hidden 2 (8)", 2], ["Output", 3]].forEach(function (t) {
      svg.append("text").attr("x", xs[t[1]]).attr("y", 14).attr("text-anchor", t[1] === 0 ? "end" : "middle").attr("class", "muted").text(t[0]);
    });
  }

  function drawAttr() {
    if (!last || !state.net || !state.baseline) return;
    const svg = d3.select("#attr"); svg.selectAll("*").remove();
    const a = M.attribution(state.net, last.x, state.baseline);
    const rows = M.FEATURES.map(function (f, i) { return { f: f, v: a[i] }; }).sort(function (p, q) { return Math.abs(q.v) - Math.abs(p.v); });
    const m = { l: 230, r: 50, t: 2, b: 4 }, w = 760, rowH = 24;
    const lim = Math.max(0.05, d3.max(rows, function (r) { return Math.abs(r.v); }));
    const x = d3.scaleLinear().domain([-lim, lim]).range([m.l, w - m.r]);
    svg.append("line").attr("x1", x(0)).attr("x2", x(0)).attr("y1", 0).attr("y2", rows.length * rowH).attr("stroke", "var(--line)");
    const g = svg.selectAll("g.r").data(rows).join("g").attr("transform", function (d, i) { return "translate(0," + (m.t + i * rowH) + ")"; });
    g.append("text").attr("x", m.l - 8).attr("y", 15).attr("text-anchor", "end").style("font-size", "13px").text(function (d) { return d.f.label + "  " + fmtFeature(d.f, last.feats[d.f.key]); });
    g.append("rect").attr("x", function (d) { return Math.min(x(0), x(d.v)); }).attr("y", 5).attr("height", 13).attr("rx", 2)
      .attr("width", function (d) { return Math.abs(x(d.v) - x(0)); }).attr("fill", function (d) { return d.v >= 0 ? "var(--buy)" : "var(--rent)"; });
    g.append("text").attr("x", function (d) { return d.v >= 0 ? x(d.v) + 4 : x(d.v) - 4; }).attr("y", 15).attr("text-anchor", function (d) { return d.v >= 0 ? "start" : "end"; })
      .style("font-size", "12px").text(function (d) { return (d.v >= 0 ? "+" : "−") + Math.abs(d.v * 100).toFixed(0); });
  }

  /* ---------------- research facts with local numbers ---------------- */
  function renderFacts() {
    const p = last.p, v = state.market.vars, ptr = p.price / p.rent0 / 12;
    const facts = [
      ["Compare unrecoverable costs, not rent vs mortgage",
        "Rent is gone, but so are mortgage interest, upkeep, property tax and the return your down payment could have earned. Ben Felix's \"5% rule\" puts these at about 5% of the home's value per year (1% tax, 1% upkeep, 3% cost of capital). If rent is below that, renting tends to win.",
        "Here: 5% of " + eurK(p.price) + " = " + eur.format(p.price * 0.05 / 12) + "/mo vs rent " + eur.format(p.rent0) + "/mo", "https://pwlcapital.com/?p=4924", "PWL Capital, 2019"],
      ["Price-to-rent ratio",
        "How many years of rent it takes to pay for the home. The 5% rule implies a break-even near 20: below it buying is usually cheaper, above it renting is. It differs hugely between cities and between centre and suburbs.",
        "Here: " + ptr.toFixed(1) + " years (centre " + v.ptr.value.toFixed(1) + ", outside " + v.ptr_out.value.toFixed(1) + ")", "https://www.numbeo.com/property-investment/rankings.jsp", "Numbeo"],
      ["Time horizon and transaction costs",
        "Buying and selling costs (taxes, notary, agent, bank fees) often add up to 5–10% of the price. Those are recovered only over years, so short stays favour renting. The simulator ends the stay early when life forces a move.",
        "Here: " + ((p.buyCost + p.sellCost) * 100).toFixed(1) + "% round trip, stay " + p.horizon + " yrs", null, null],
      ["Long-run house prices grow slowly after inflation",
        "Amsterdam's Herengracht index shows real house prices barely doubling between 1628 and 1973. Recent decades were much stronger, which is why the model blends the 10-year trend with inflation instead of assuming booms continue.",
        "Here: last 10 yrs " + v.hpg.value.toFixed(1) + "%/yr, inflation " + v.infl.value.toFixed(1) + "%/yr", "https://ideas.repec.org/a/bla/reesec/v25y1997i2p175-192.html", "Eichholtz 1997"],
      ["Housing returns come mostly from rent",
        "Across 16 countries since 1870, housing returned about as much as stocks, but much of it is the rent you save by living there. An owner earns that only by actually living in the home for years.",
        "Here: gross rental yield ≈ " + (100 / ptr).toFixed(1) + "%", "https://www.nber.org/papers/w24112", "Jordà et al., NBER 2017"],
      ["Renting only wins if you invest the difference",
        "A mortgage is forced saving. Renters who spend the money saved by renting usually end up poorer than owners. The slider for how much you would really invest changes the answer a lot.",
        "Here: " + Math.round(p.discipline * 100) + "% of the difference invested", null, null],
      ["Interest rates and lending limits",
        "Higher rates raise the cost of owning immediately. Banks also cap the monthly payment relative to income and require a down payment, which decides whether buying is possible at all.",
        "Here: " + (p.rate * 100).toFixed(2) + "%, payment " + eur.format(last.exp.payment) + " vs limit " + eur.format(Math.max(0, last.exp.maxPayment)), "https://data.ecb.europa.eu/data/datasets/MIR", "ECB MFI interest rates"],
      ["Affordability compared with income",
        "The price-to-income ratio shows how many years of average net income a home costs. High ratios mean bigger loans, more risk and longer saving for the down payment.",
        "Here: " + v.pti.value.toFixed(1) + " years of average income", "https://www.numbeo.com/property-investment/rankings.jsp", "Numbeo"],
    ];
    $("facts").innerHTML = facts.map(function (f) {
      return "<div class='fact'><h3>" + f[0] + "</h3><p>" + f[1] + "</p><span class='local'>" + f[2] + "</span>" + (f[3] ? "<a href='" + f[3] + "' target='_blank' rel='noopener'>" + f[4] + "</a>" : "") + "</div>";
    }).join("");
  }

  function renderSources() {
    $("src-sub").textContent = "Data downloaded " + DATA.meta.built + ". " + DATA.cities.length + " cities, " + Object.keys(DATA.countries).length + " countries. Every number on this page comes from these links or from your own inputs.";
    const refs = [
      { name: "Ben Felix (PWL Capital): renting vs owning and the 5% rule", url: "https://pwlcapital.com/?p=4924", used: "Unrecoverable-cost comparison shown in the verdict and research notes." },
      { name: "Eichholtz (1997), A Long Run House Price Index: The Herengracht Index, 1628–1973", url: "https://ideas.repec.org/a/bla/reesec/v25y1997i2p175-192.html", used: "Why the model does not assume the last decade's price growth continues." },
      { name: "Jordà, Knoll, Kuvshinov, Schularick, Taylor (2017), The Rate of Return on Everything, 1870–2015", url: "https://www.nber.org/papers/w24112", used: "Long-run housing vs equity returns." },
      { name: "D3.js 7.9.0 and TopoJSON 3.0.2 (charts and map)", url: "https://d3js.org/", used: "Drawing only." },
    ];
    $("sources").innerHTML = DATA.meta.sources.concat(refs).map(function (s) {
      return "<li><b>" + s.name + "</b><span>" + s.used + "</span><a href='" + s.url + "' target='_blank' rel='noopener'>" + s.url + "</a></li>";
    }).join("");
  }

  /* ---------------- start ---------------- */
  try {
    const saved = JSON.parse(localStorage.getItem("rvb-place") || "null");
    if (saved && isFinite(saved.lat)) { state.lat = saved.lat; state.lon = saved.lon; state.label = saved.label; $("place").value = saved.label; }
  } catch (e) { /* storage off */ }
  $("form").addEventListener("input", function (ev) {
    if (ev.target.id === "place") return;
    if (ev.target.id === "radius") { updateMarket(); return; }
    recompute();
  });
  $("form").addEventListener("submit", function (ev) { ev.preventDefault(); });
  renderSources();
  updateMarket();
  zoomToPlace(false);
  trainingRun();
})();
