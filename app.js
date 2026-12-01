/* Rent or Buy Advisor – page logic. Maths lives in model.js; data in data.js (today) and history.js (past). */
(function () {
  "use strict";
  const M = window.RVB_MODEL, DATA = window.RVB_DATA, H = window.RVB_HISTORY, WORLD = window.RVB_WORLD;
  const byName = new Map(DATA.cities.map(function (c) { return [c.n, c]; }));
  const $ = function (id) { return document.getElementById(id); };
  const css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };
  const tip = $("tip");
  function showTip(ev, html) { tip.innerHTML = html; tip.hidden = false; tip.style.left = Math.min(ev.clientX + 12, innerWidth - 270) + "px"; tip.style.top = ev.clientY + 12 + "px"; }
  function hideTip() { tip.hidden = true; }
  const eurFmt = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
  const eur = function (v) { return eurFmt.format(v); };
  let money = eur, moneyC = eur; // country currency formatters (set per country)
  const pct = function (v, d) { return (v * 100).toFixed(d == null ? 1 : d) + "%"; };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mlabel = function (i) { const n = M.monthName(H, i); return MONTHS[+n.slice(5) - 1] + " " + n.slice(0, 4); };
  const ASSET_NAMES = { sp500: "the S&P 500 index (dividends reinvested)", realty: "Realty Income shares (NYSE: O, dividends reinvested)", ust10: "US 10-year Treasury bonds", cash: "cash at 0% interest" };
  const ASSET_SHORT = { sp500: "S&P 500", realty: "Realty Income", ust10: "US bonds", cash: "cash" };

  const state = { lat: 48.716, lon: 21.261, label: "Kosice, Slovakia", market: null, cc: null, run: null, net: null, ready: false, lossLog: [], baseline: null };

  // today's price-to-rent ratio per country (average of its cities), used to place history on today's level
  const ptrByCountry = {};
  Object.keys(H.countries).forEach(function (cc) {
    const cs = DATA.cities.filter(function (c) { return c.cc === cc && c.ptr_out; });
    if (cs.length) ptrByCountry[cc] = d3.mean(cs, function (c) { return c.ptr_out; });
  });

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

  // the country whose history is used: the nearest data city whose country has history
  function pickCountry() {
    const asset = $("asset").value;
    for (const r of state.market.rows.slice().sort(function (a, b) { return a.d - b.d; })) {
      const c = H.countries[r.city.cc];
      if (!c || !ptrByCountry[r.city.cc]) continue;
      const rg = M.usableRange(H, r.city.cc, asset);
      if (rg[1] - rg[0] >= 60) return { cc: r.city.cc, via: r.city, d: r.d };
    }
    return null;
  }
  function startIdx(year, rg) {
    // January of the start year, or the first month with data in that year
    return Math.max(M.indexOf(H, year, 1), rg[0]);
  }
  function fillPeriod() {
    const pick = pickCountry();
    state.cc = pick.cc;
    const c = H.countries[pick.cc];
    const rg = M.usableRange(H, pick.cc, $("asset").value);
    const y0 = M.yearOf(H, rg[0]), y1 = M.yearOf(H, rg[1]);
    const prevStart = +$("startYear").value, prevLen = +$("years").value;
    const lens = [5, 10, 15, 20, 25, 30].filter(function (n) { return startIdx(y0, rg) + n * 12 <= rg[1]; });
    $("years").innerHTML = lens.map(function (n) { return "<option value='" + n + "'>" + n + " years</option>"; }).join("");
    $("years").value = lens.indexOf(prevLen) >= 0 ? prevLen : (lens.indexOf(10) >= 0 ? 10 : lens[lens.length - 1]);
    fillStartYears(rg, y0, y1, prevStart);
    const local = pick.via.cc === pick.cc;
    $("country-note").textContent = "History used: " + c.name + " (" + mlabel(rg[0]) + " – " + mlabel(rg[1]) + ", in " + c.cur + ")" +
      (local ? "." : ". Your place's country has no price history, so the nearest country with history is used.");
    money = function (v) { return new Intl.NumberFormat("en-IE", { style: "currency", currency: c.cur, maximumFractionDigits: 0 }).format(v); };
    moneyC = function (v) { return new Intl.NumberFormat("en-IE", { style: "currency", currency: c.cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v); };
  }
  function fillStartYears(rg, y0, y1, prev) {
    const len = +$("years").value;
    const ys = d3.range(y0, y1 + 1).filter(function (y) { return startIdx(y, rg) + len * 12 <= rg[1]; });
    $("startYear").innerHTML = ys.map(function (y) { return "<option value='" + y + "'>" + y + "</option>"; }).join("");
    $("startYear").value = ys.indexOf(prev) >= 0 ? prev : ys[0];
  }

  /* ---------------- map ---------------- */
  const mapSvg = d3.select("#map");
  const W = 960, Hh = 500;
  const land = topojson.feature(WORLD, WORLD.objects.countries);
  const borders = topojson.mesh(WORLD, WORLD.objects.countries, function (a, b) { return a !== b; });
  const proj = d3.geoNaturalEarth1().fitExtent([[8, 8], [W - 8, Hh - 8]], { type: "Sphere" });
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
      showTip(ev, "<b>" + c.n + "</b><br>Price-to-rent " + (c.ptr || c.ptr_out || "–") + (c.p_c ? "<br>" + eur(c.p_c) + "/m² centre" : "") + (r ? "<br>" + Math.round(r.d) + " km away · weight " + (r.share * 100).toFixed(2) + "%" : ""));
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
    const ll = proj.invert(d3.pointer(ev, gMap.node()));
    if (!ll || !isFinite(ll[0])) return;
    const near = DATA.cities.reduce(function (best, c) {
      const d = M.distanceKm(ll[1], ll[0], c.lat, c.lon);
      return d < best.d ? { c: c, d: d } : best;
    }, { c: null, d: Infinity });
    setPlace(ll[1], ll[0], near.d < 15 ? near.c.n : Math.round(near.d) + " km from " + near.c.n, false);
  });
  function pinTransform() { const p = proj([state.lon, state.lat]); return "translate(" + p[0] + "," + p[1] + ") scale(" + 1 / zoomK + ")"; }
  function sizeDots() {
    const max = state.market ? state.market.rows[0].share : 1;
    const share = new Map(state.market ? state.market.rows.map(function (r) { return [r.city, r.share]; }) : []);
    dots.attr("r", function (c) { return (1.8 + 8 * Math.sqrt((share.get(c) || 0) / max)) / zoomK; });
  }
  function zoomToPlace(animate) {
    const b = path.bounds(d3.geoCircle().center([state.lon, state.lat]).radius(Math.max(0.5, (+$("radius").value * 2.2) / 111.2))());
    const k = Math.max(1, Math.min(60, 0.9 / Math.max((b[1][0] - b[0][0]) / W, (b[1][1] - b[0][1]) / Hh)));
    const c = proj([state.lon, state.lat]);
    (animate ? mapSvg.transition().duration(700) : mapSvg).call(zoom.transform, d3.zoomIdentity.translate(W / 2 - k * c[0], Hh / 2 - k * c[1]).scale(k));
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
    try { localStorage.setItem("rvb-place2", JSON.stringify({ lat: lat, lon: lon, label: label })); } catch (e) { /* storage off */ }
    updateMarket(true);
    zoomToPlace(true);
  }
  function updateMarket(newPlace) {
    state.market = M.estimateMarket(DATA, state.lat, state.lon, +$("radius").value);
    $("radius-out").textContent = (+$("radius").value).toLocaleString("en-IE") + " km";
    drawMapState();
    if (newPlace || !state.cc) fillPeriod();
    renderMarket();
    recompute();
  }
  function renderMarket() {
    const v = state.market.vars;
    const src = function (key) { const x = v[key]; return Math.round(x.nearShare * 100) + "% of weight within " + (2 * +$("radius").value).toLocaleString("en-IE") + " km · " + x.effectiveN.toFixed(1) + " effective data points"; };
    const rows = [
      ["Price per m², centre (today)", eur(v.p_c.value), src("p_c")],
      ["Price per m², outside centre (today)", eur(v.p_o.value), src("p_o")],
      ["Price-to-rent, centre", v.ptr.value.toFixed(1) + " yrs", src("ptr")],
      ["Price-to-rent, outside", v.ptr_out.value.toFixed(1) + " yrs", src("ptr_out")],
      ["Rent 1-bed / 3-bed, centre", eur(v.r1.value) + " / " + eur(v.r3.value), src("r1")],
      ["Price-to-income ratio", v.pti.value.toFixed(1), src("pti")],
    ];
    $("market-kv").innerHTML = rows.map(function (r) { return "<dt>" + r[0] + "<span class='src'>" + r[2] + "</span></dt><dd>" + r[1] + "</dd>"; }).join("");
    const top = state.market.rows.slice(0, 10), max = top[0].share;
    $("near").innerHTML = top.map(function (r) {
      return "<tr><td>" + r.city.n + "</td><td class='r num'>" + Math.round(r.d).toLocaleString("en-IE") + " km</td><td class='r num'><span class='bar' style='width:" + Math.round(40 * r.share / max) + "px'></span>" + (r.share * 100).toFixed(1) + "%</td><td class='r num'>" + (r.city.ptr || r.city.ptr_out || "–") + "</td></tr>";
    }).join("");
  }

  /* ---------------- the backtest ---------------- */
  function todayHome() {
    const v = state.market.vars, centre = $("area").value === "c", size = num("size") || 65;
    const ppm = centre ? (v.p_c.value || v.p_o.value) : (v.p_o.value || v.p_c.value);
    const ptr = centre ? (v.ptr.value || v.ptr_out.value) : (v.ptr_out.value || v.ptr.value);
    const price = num("price") || ppm * size;
    const rent = num("rent") || price / ptr / 12;
    $("price").placeholder = Math.round(ppm * size).toLocaleString("en-IE");
    $("rent").placeholder = Math.round(price / ptr / 12).toLocaleString("en-IE");
    return { size: size, price: price, rent: rent, ppm: ppm, ptr: price / rent / 12 };
  }
  // how many units of the country's currency one euro buys today
  function localPerEur() {
    const c = H.countries[state.cc], de = H.countries.DE;
    const i = Math.min(M.lastIdx(c.fx), M.lastIdx(de.fx));
    return c.fx[i] / de.fx[i];
  }
  function cents(v) { return Math.round(v * 100) / 100; }
  function params(startYear, years) {
    const home = todayHome(), k = localPerEur();
    const rg = M.usableRange(H, state.cc, $("asset").value);
    return {
      cc: state.cc, asset: $("asset").value, start: startIdx(startYear, rg), years: years,
      // rounded to the cent so the written rules reproduce the result exactly
      priceToday: cents(home.price * k), rentToday: cents(home.rent * k),
      incomeToday: cents((num("income") || 0) * k), livingToday: cents((num("living") || 0) * k), savingsToday: cents((num("savings") || 0) * k),
      dp: (num("dp") == null ? 20 : num("dp")) / 100, term: num("term") || 30, fixYears: Math.max(1, num("fixYears") || 5),
      buyCost: (num("buyCost") || 0) / 100, sellCost: (num("sellCost") || 0) / 100, ownerCost: (num("ownerCost") || 0) / 100,
      dsti: (num("dsti") || 40) / 100, home: home, k: k,
    };
  }

  function recompute() {
    if (!state.cc || !$("startYear").value) return;
    const p = params(+$("startYear").value, +$("years").value);
    const r = M.backtest(H, p, { ledger: true });
    state.run = { p: p, r: r };
    renderResult();
    renderRules();
    drawWealth();
    drawByYear();
    renderLedger();
    renderAdvice();
  }

  function toToday(v, i) {
    const c = H.countries[state.cc];
    return v * M.priceLevel(c, M.yearOf(H, H.months[1] - 1)) / M.priceLevel(c, M.yearOf(H, i));
  }

  function renderResult() {
    const p = state.run.p, r = state.run.r, c = H.countries[state.cc];
    $("r-where").textContent = state.label + " · history of " + c.name + " · " + mlabel(r.start) + " → " + mlabel(r.end) + " · invest in " + ASSET_SHORT[p.asset];
    const diff = r.wealthA - r.wealthB;
    $("r-text").innerHTML = "Starting in <b>" + mlabel(r.start) + "</b> and ending in <b>" + mlabel(r.end) + "</b>, " +
      (diff >= 0 ? "<b style='color:var(--buy)'>buying (A)</b> ended " + money(diff) + " ahead of renting and investing (B)." : "<b style='color:var(--rent)'>renting and investing (B)</b> ended " + money(-diff) + " ahead of buying (A).") +
      " In today's money that is " + money(Math.abs(toToday(diff, r.end))) + ".";
    $("r-a").textContent = money(r.wealthA);
    $("r-b").textContent = money(r.wealthB);
    const kv = function (rows) { return rows.map(function (x) { return "<dt>" + x[0] + (x[2] ? "<span class='src'>" + x[2] + "</span>" : "") + "</dt><dd>" + x[1] + "</dd>"; }).join(""); };
    $("r-akv").innerHTML = kv([
      ["Home price at start", money(r.P0), mlabel(r.start)],
      ["Down payment + buying costs", money(r.down + r.fees)],
      ["Mortgage", money(r.loan0), r.rate0.toFixed(2) + "% → " + money(r.pay0) + "/month"],
      ["Home value at end", money(r.homeEnd), mlabel(r.end)],
      ["− selling costs − loan left", money(r.sellFee + r.loanEnd)],
      ["+ investments at end", money(r.investA - r.debtA)],
    ]);
    $("r-bkv").innerHTML = kv([
      ["Rent at start", money(r.R0) + "/mo", mlabel(r.start)],
      ["Rent at end", money(r.ledger[r.ledger.length - 1].rent) + "/mo", mlabel(r.end)],
      ["Savings invested at start", money(r.S0)],
      ["Investments at end", money(r.investB - r.debtB)],
    ]);
    const chips = [];
    chips.push(r.cashOk ? "<span class='chip ok'>Savings covered down payment + costs</span>" : "<span class='chip warn'>Savings did not cover down payment + costs (short " + money(r.down + r.fees - r.S0) + ")</span>");
    chips.push(r.paymentOk ? "<span class='chip ok'>Payment within the bank limit</span>" : "<span class='chip warn'>A bank would have refused: payment " + money(r.pay0) + " is over " + Math.round(p.dsti * 100) + "% of income</span>");
    if (r.debtMonthA != null) chips.push("<span class='chip warn'>A ran out of money in " + mlabel(r.debtMonthA) + "</span>");
    if (r.debtMonthB != null) chips.push("<span class='chip warn'>B ran out of money in " + mlabel(r.debtMonthB) + "</span>");
    $("r-chips").innerHTML = chips.join("");
  }

  function renderRules() {
    const p = state.run.p, r = state.run.r, c = H.countries[state.cc], L = r.ledger;
    const aH = M.lastIdx(c.hpi), aR = M.lastIdx(c.rpi), n = p.years * 12;
    const asset = ASSET_NAMES[p.asset], cur = c.cur;
    const fx = p.k !== 1 ? " (today's euros × " + p.k.toFixed(4) + " " + cur + " per €)" : "";
    const common = [
      "<b>Country and months.</b> Use the history of " + c.name + " from " + mlabel(r.start) + " (month 0) to " + mlabel(r.end) + " (month " + n + "). All amounts are in " + cur + ".",
      "<b>Income and living costs.</b> In " + M.yearOf(H, r.start) + " the household earns " + moneyC(r.income0) + " a month and spends " + moneyC(r.living0) + " on everything except housing. These are today's " + eur(num("income") || 0) + " and " + eur(num("living") || 0) + fx + " moved back with " + c.name + "'s inflation (World Bank). Every January both rise by the previous year's inflation.",
      "<b>Each month, in this order:</b> income comes in, living costs go out, housing costs go out (A: mortgage + upkeep, B: rent), and everything left goes into " + asset + ". If the month ends below zero, investments are sold to cover it. If nothing is left to sell, the shortfall becomes a 0% debt, repaid first from later months.",
      "<b>Investment prices.</b> Buy and sell at that month's closing value" + (p.asset === "cash" ? " (cash keeps its value)" : " in US dollars, converted at that month's average exchange rate (ECB)") + ". No other fees or taxes.",
    ];
    const rc = r.rateChanges.slice(1).map(function (x) { return mlabel(x.month) + ": " + x.rate.toFixed(2) + "%, " + moneyC(x.payment) + "/month"; });
    const A = [
      "<b>Month 0 (" + mlabel(r.start) + "): buy</b> the " + p.home.size + " m² home for " + moneyC(r.P0) + ". That is today's price " + moneyC(p.priceToday) + " × house price index " + c.hpi[r.start] + " (" + mlabel(r.start) + ") ÷ " + c.hpi[aH] + " (" + mlabel(aH) + ").",
      "<b>Pay from savings</b> (" + moneyC(r.S0) + "): down payment " + Math.round(p.dp * 100) + "% = " + moneyC(r.down) + " and buying costs " + (p.buyCost * 100).toFixed(1) + "% = " + moneyC(r.fees) + ". " + (r.cashOk ? "Put the remaining " + moneyC(r.S0 - r.down - r.fees) + " into " + asset + "." : "Savings are " + moneyC(r.down + r.fees - r.S0) + " short; this becomes the 0% debt."),
      "<b>Borrow</b> " + moneyC(r.loan0) + " for " + p.term + " years at " + r.rate0.toFixed(2) + "% (the mortgage rate in " + mlabel(r.start) + "), fixed for " + p.fixYears + " years. Monthly payment (annuity) = " + moneyC(r.pay0) + ". Each month interest = loan left × rate ÷ 12; the rest of the payment repays the loan.",
      "<b>Every " + p.fixYears + " years</b> the rate is reset to the mortgage rate of that month and the payment is recalculated for the loan left and the months left." + (rc.length ? " Here: " + rc.join("; ") + "." : ""),
      "<b>Every month</b> pay the mortgage payment, plus upkeep and property tax = " + (p.ownerCost * 100).toFixed(1) + "% a year of the home's current value ÷ 12. Current value = " + moneyC(r.P0) + " × house price index this month ÷ " + c.hpi[r.start] + ". Example, month 1: " + moneyC(L[1].mortgage) + " + " + moneyC(L[1].owner) + "; " + moneyC(L[1].flowA) + " goes to investments.",
      "<b>Month " + n + " (" + mlabel(r.end) + "): sell</b> the home for " + moneyC(r.homeEnd) + ", pay selling costs " + (p.sellCost * 100).toFixed(1) + "% = " + moneyC(r.sellFee) + " and repay the loan left, " + moneyC(r.loanEnd) + ". Add investments, " + moneyC(r.investA - r.debtA) + ". <b>Final amount A = " + moneyC(r.wealthA) + ".</b>",
    ];
    const B = [
      "<b>Month 0 (" + mlabel(r.start) + "): rent</b> the same home for " + moneyC(r.R0) + " a month. That is today's rent " + moneyC(p.rentToday) + " × rent index " + c.rpi[r.start] + " (" + mlabel(r.start) + ") ÷ " + c.rpi[aR] + " (" + mlabel(aR) + ").",
      "<b>Put all savings</b>, " + moneyC(r.S0) + ", into " + asset + ".",
      "<b>Every month</b> pay rent = " + moneyC(r.R0) + " × rent index this month ÷ " + c.rpi[r.start] + ". Example, month 1: rent " + moneyC(L[1].rent) + "; " + moneyC(L[1].flowB) + " goes to investments.",
      "<b>Month " + n + " (" + mlabel(r.end) + "):</b> value the investments: " + moneyC(r.investB - r.debtB) + ". <b>Final amount B = " + moneyC(r.wealthB) + ".</b>",
    ];
    const li = function (a) { return a.map(function (x) { return "<li>" + x + "</li>"; }).join(""); };
    $("rules-common").innerHTML = li(common);
    $("rules-a").innerHTML = li(A);
    $("rules-b").innerHTML = li(B);
  }

  function axisStyle(g) { g.attr("class", "axis"); g.select(".domain").remove(); }
  function shortMoney(v) {
    const a = Math.abs(v), sg = v < 0 ? "−" : "";
    return sg + (a >= 1e6 ? (a / 1e6).toFixed(1) + "M" : a >= 1e3 ? Math.round(a / 1e3) + "k" : Math.round(a));
  }

  function drawWealth() {
    const L = state.run.r.ledger, svg = d3.select("#wealth"); svg.selectAll("*").remove();
    const m = { l: 56, r: 16, t: 10, b: 28 }, w = 760, h = 280;
    const x = d3.scaleLinear().domain([0, L.length - 1]).range([m.l, w - m.r]);
    const ext = d3.extent(L.flatMap(function (d) { return [d.wealthA, d.wealthB]; }));
    const y = d3.scaleLinear().domain([Math.min(0, ext[0]), ext[1]]).nice().range([h - m.b, m.t]);
    svg.append("g").attr("class", "grid").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(5).tickSize(-(w - m.l - m.r)).tickFormat("")).select(".domain").remove();
    const step = Math.max(12, Math.ceil(L.length / 12 / 8) * 12);
    svg.append("g").attr("transform", "translate(0," + (h - m.b) + ")").call(d3.axisBottom(x).tickValues(d3.range(0, L.length, step)).tickFormat(function (k) { return M.monthName(H, L[k].i).slice(0, 4); })).call(axisStyle);
    svg.append("g").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(5).tickFormat(shortMoney)).call(axisStyle);
    [["wealthA", "--buy"], ["wealthB", "--rent"]].forEach(function (s) {
      svg.append("path").datum(L).attr("fill", "none").attr("stroke", "var(" + s[1] + ")").attr("stroke-width", 2.2)
        .attr("d", d3.line().x(function (d, k) { return x(k); }).y(function (d) { return y(d[s[0]]); }));
      svg.append("circle").attr("cx", x(L.length - 1)).attr("cy", y(L[L.length - 1][s[0]])).attr("r", 4).attr("fill", "var(" + s[1] + ")");
    });
    svg.append("rect").attr("x", m.l).attr("y", m.t).attr("width", w - m.l - m.r).attr("height", h - m.t - m.b).attr("fill", "transparent")
      .on("mousemove", function (ev) {
        const k = Math.max(0, Math.min(L.length - 1, Math.round(x.invert(d3.pointer(ev)[0])))), d = L[k];
        showTip(ev, "<b>" + mlabel(d.i) + "</b> (month " + d.k + ")<br>A: " + money(d.wealthA) + "<br>B: " + money(d.wealthB) + "<br>Home value " + money(d.home) + " · loan " + money(d.loan));
      }).on("mouseleave", hideTip);
    $("hist-sub").textContent = "Real history of " + H.countries[state.cc].name + ": house prices, rents, mortgage rates and " + ASSET_SHORT[state.run.p.asset] + " returns as they actually happened. Wealth in A counts the home as if sold that month.";
  }

  function drawByYear() {
    const p0 = state.run.p, rg = M.usableRange(H, state.cc, p0.asset), svg = d3.select("#byyear"); svg.selectAll("*").remove();
    const rows = [];
    for (let y = M.yearOf(H, rg[0]); y <= M.yearOf(H, rg[1]); y++) {
      const p = params(y, p0.years);
      if (p.start + p.years * 12 > rg[1]) continue;
      const r = M.backtest(H, p);
      rows.push({ year: y, d: toToday(r.wealthA - r.wealthB, r.end), A: r.wealthA, B: r.wealthB });
    }
    const m = { l: 56, r: 10, t: 10, b: 24 }, w = 760, h = 220;
    const x = d3.scaleBand().domain(rows.map(function (r) { return r.year; })).range([m.l, w - m.r]).padding(0.2);
    const ext = d3.extent(rows, function (r) { return r.d; });
    const y = d3.scaleLinear().domain([Math.min(0, ext[0]), Math.max(0, ext[1])]).nice().range([h - m.b, m.t]);
    svg.append("g").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(5).tickFormat(shortMoney)).call(axisStyle);
    svg.append("g").attr("transform", "translate(0," + (h - m.b) + ")").call(d3.axisBottom(x).tickValues(x.domain().filter(function (yy, i) { return rows.length < 16 || i % 2 === 0; }))).call(axisStyle);
    svg.append("line").attr("x1", m.l).attr("x2", w - m.r).attr("y1", y(0)).attr("y2", y(0)).attr("stroke", "var(--muted)");
    svg.append("g").selectAll("rect").data(rows).join("rect")
      .attr("x", function (r) { return x(r.year); }).attr("width", x.bandwidth())
      .attr("y", function (r) { return y(Math.max(0, r.d)); }).attr("height", function (r) { return Math.abs(y(r.d) - y(0)); })
      .attr("fill", function (r) { return r.d >= 0 ? "var(--buy)" : "var(--rent)"; })
      .attr("opacity", function (r) { return r.year === +$("startYear").value ? 1 : 0.55; })
      .attr("stroke", function (r) { return r.year === +$("startYear").value ? "var(--ink)" : "none"; })
      .style("cursor", "pointer")
      .on("mousemove", function (ev, r) { showTip(ev, "<b>Start " + r.year + "</b><br>A " + money(r.A) + " · B " + money(r.B) + "<br>" + (r.d >= 0 ? "Buy" : "Rent") + " ahead by " + money(Math.abs(r.d)) + " (today's money)"); })
      .on("mouseleave", hideTip)
      .on("click", function (ev, r) { $("startYear").value = r.year; recompute(); });
    const wins = rows.filter(function (r) { return r.d > 0; }).length;
    state.historyWins = { wins: wins, total: rows.length };
    $("years-sub").textContent = "Each bar is one start year with your settings and a " + p0.years + "-year length: A minus B in today's money. Buying was better in " + wins + " of " + rows.length + " start years. Click a bar to open that year.";
  }

  let ledgerMonthly = false;
  function renderLedger() {
    const L = state.run.r.ledger;
    const rows = L.filter(function (d) { return ledgerMonthly || d.k % 12 === 0; });
    const f = function (v) { return v.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/^-/, "−"); };
    $("ledger").innerHTML = rows.map(function (d) {
      return "<tr class='" + (d.k % 12 === 0 ? "yr" : "") + "'><td>" + mlabel(d.i) + " <span class='hint'>m" + d.k + "</span></td><td>" + f(d.income) + "</td><td>" + f(d.living) + "</td><td class='ga'>" + f(d.mortgage) + "</td><td class='ga'>" + f(d.owner) + "</td><td class='ga'>" + f(d.flowA) + "</td><td class='ga'>" + f(d.loan) + "</td><td class='ga'>" + f(d.home) + "</td><td class='ga'>" + f(d.wealthA) + "</td><td class='gb'>" + f(d.rent) + "</td><td class='gb'>" + f(d.flowB) + "</td><td class='gb'>" + f(d.wealthB) + "</td><td>" + d.rate.toFixed(2) + "%</td></tr>";
    }).join("");
    $("ledger-mode").textContent = ledgerMonthly ? "Show one row per year" : "Show every month";
  }
  $("ledger-mode").addEventListener("click", function () { ledgerMonthly = !ledgerMonthly; renderLedger(); });
  $("csv").addEventListener("click", function () {
    const L = state.run.r.ledger, cols = ["month", "k", "income", "living", "mortgage", "owner", "flowA", "loan", "rate", "home", "investA", "debtA", "wealthA", "rent", "flowB", "investB", "debtB", "wealthB", "price"];
    const text = cols.join(",") + "\n" + L.map(function (d) { return cols.map(function (c) { return typeof d[c] === "number" ? d[c].toFixed(4) : d[c]; }).join(","); }).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = "rent-vs-buy-" + state.cc + "-" + M.monthName(H, state.run.r.start) + "-" + state.run.p.years + "y.csv";
    document.body.appendChild(a); a.click(); a.remove();
    $("csv-note").textContent = "Columns: k = month number, flowA/flowB = money to investments, price = one investment unit in " + H.countries[state.cc].cur + ".";
  });

  /* ---------------- network: advice for today ---------------- */
  function todayFeatures() {
    const c = H.countries[state.cc], i = Math.min(M.lastIdx(c.hpi), M.lastIdx(c.rpi));
    const mk = M.marketAt(H, state.cc, i, todayHome().ptr);
    return M.featuresOf(mk, +$("years").value, (num("dp") == null ? 20 : num("dp")) / 100, $("asset").value);
  }
  function renderAdvice() {
    if (!state.ready) return;
    const f = todayFeatures(), prob = state.net.predict(M.encode(f));
    const c = H.countries[state.cc], home = todayHome();
    const i = M.lastIdx(c.rate), rate = c.rate[i];
    const dp = (num("dp") == null ? 20 : num("dp")) / 100;
    const need = home.price * (dp + (num("buyCost") || 0) / 100);
    const pay = M.monthlyPayment(home.price * (1 - dp), rate / 100, (num("term") || 30) * 12);
    const cashOk = (num("savings") || 0) >= need, payOk = pay <= (num("income") || 0) * (num("dsti") || 40) / 100;
    const hw = state.historyWins;
    const verdict = !cashOk || !payOk ? "<b style='color:var(--rent)'>Rent for now</b>" : prob >= 0.5 ? "<b style='color:var(--buy)'>Buy</b>" : "<b style='color:var(--rent)'>Rent and invest</b>";
    $("advice-text").innerHTML = verdict + ". Today in " + c.name + " the price-to-rent ratio is " + f.ptr.toFixed(1) + ", the mortgage rate " + rate.toFixed(2) + "% (" + mlabel(i) + "), and over the last 5 years house prices grew " + f.hpg5.toFixed(1) + "% a year and rents " + f.rg5.toFixed(1) + "% a year. " +
      "The network, trained only on what really happened in 39 countries, gives buying a <b>" + pct(prob, 0) + "</b> chance to beat renting over " + f.years + " years when spare money goes into " + ASSET_SHORT[$("asset").value] + ". " +
      (hw ? "In " + c.name + "'s own history buying won in " + hw.wins + " of " + hw.total + " start years. " : "") +
      (!cashOk ? "You need " + eur(need) + " for the down payment and costs and have " + eur(num("savings") || 0) + ". " : "") +
      (!payOk ? "Today's payment would be " + eur(pay) + "/month, above your bank limit. " : "");
    drawNet(f); drawAttr(f);
  }

  function trainNetwork() {
    $("train-text").textContent = "Running every historical case…";
    setTimeout(function () {
      const cases = M.historicalCases(H, ptrByCountry);
      const ccs = Array.from(new Set(cases.map(function (c) { return c.cc; }))).sort();
      const test = new Set(ccs.filter(function (c, i) { return i % 5 === 2; }));
      const tr = cases.filter(function (c) { return !test.has(c.cc); }), te = cases.filter(function (c) { return test.has(c.cc); });
      state.baseline = M.FEATURES.map(function (_, f) { return d3.mean(tr, function (r) { return r.x[f]; }); });
      const net = new M.Network([M.FEATURES.length, 16, 8, 1], 12);
      state.net = net;
      const rng = M.rngFrom(11), EPOCHS = 30, B = 64, perEpoch = tr.length / B / 20;
      let epoch = 0, pos = 0, order = null, acc = 0, accN = 0, lastDraw = 0;
      const shuffle = function () { order = d3.range(tr.length); for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); const t = order[k]; order[k] = order[j]; order[j] = t; } };
      shuffle();
      (function frame() {
        const t0 = performance.now();
        while (performance.now() - t0 < 40 && epoch < EPOCHS) {
          const b = order.slice(pos, pos + B);
          acc += net.trainBatch(b.map(function (k) { return tr[k].x; }), b.map(function (k) { return tr[k].y; }), epoch < 21 ? 0.003 : 0.001);
          accN++; pos += B;
          if (accN === 20) { state.lossLog.push(acc / accN); acc = 0; accN = 0; }
          if (pos >= tr.length) { epoch++; pos = 0; shuffle(); }
        }
        $("train-bar").style.width = (epoch + pos / tr.length) / EPOCHS * 100 + "%";
        $("train-text").textContent = "Training on " + tr.length.toLocaleString("en-IE") + " historical cases from " + (ccs.length - test.size) + " countries: pass " + Math.min(EPOCHS, epoch + 1) + " of " + EPOCHS;
        if (performance.now() - lastDraw > 400) { lastDraw = performance.now(); drawLoss(EPOCHS, perEpoch); }
        if (epoch < EPOCHS) { setTimeout(frame, 0); return; }
        drawLoss(EPOCHS, perEpoch);
        state.ready = true;
        evaluate(te, test, cases.length);
        renderAdvice();
      })();
    }, 30);
  }

  function evaluate(te, test, total) {
    let tp = 0, fp = 0, tn = 0, fn = 0;
    te.forEach(function (c) { const p = state.net.predict(c.x) >= 0.5; if (p && c.y) tp++; else if (p) fp++; else if (c.y) fn++; else tn++; });
    const prB = tp / (tp + fp), reB = tp / (tp + fn), prR = tn / (tn + fn), reR = tn / (tn + fp);
    const f1 = function (a, b) { return 2 * a * b / (a + b); };
    const accu = (tp + tn) / te.length, base = Math.max(tp + fn, tn + fp) / te.length;
    $("train-text").textContent = "Trained on " + (total - te.length).toLocaleString("en-IE") + " historical cases · right on " + pct(accu, 0) + " of " + te.length.toLocaleString("en-IE") + " cases from countries it never saw";
    $("val-text").textContent = "Test countries (never used in training): " + Array.from(test).map(function (cc) { return H.countries[cc].name; }).join(", ") + ". Always answering \"buy\" would be right " + pct(base, 0) + " of the time.";
    $("val-table").innerHTML = "<table class='cm'><tr><th></th><th>History: buy won</th><th>History: rent won</th></tr><tr><th>Network: buy</th><td>" + tp + "</td><td>" + fp + "</td></tr><tr><th>Network: rent</th><td>" + fn + "</td><td>" + tn + "</td></tr></table>" +
      "<table class='cm' style='margin-top:10px'><tr><th>Accuracy</th><td>" + pct(accu) + "</td></tr><tr><th>Precision / recall, buy</th><td>" + pct(prB) + " / " + pct(reB) + "</td></tr><tr><th>F1, buy</th><td>" + f1(prB, reB).toFixed(3) + "</td></tr><tr><th>Precision / recall, rent</th><td>" + pct(prR) + " / " + pct(reR) + "</td></tr><tr><th>F1, rent</th><td>" + f1(prR, reR).toFixed(3) + "</td></tr></table>";
  }

  function drawLoss(EPOCHS, perEpoch) {
    const svg = d3.select("#loss"); svg.selectAll("*").remove();
    const L = state.lossLog, m = { l: 40, r: 24, t: 8, b: 24 }, w = 380, h = 150;
    if (!L.length) return;
    const x = d3.scaleLinear().domain([0, EPOCHS * perEpoch]).range([m.l, w - m.r]);
    const y = d3.scaleLinear().domain([0, Math.max(0.8, d3.max(L))]).nice().range([h - m.b, m.t]);
    svg.append("g").attr("transform", "translate(" + m.l + ",0)").call(d3.axisLeft(y).ticks(4)).call(axisStyle);
    svg.append("g").attr("transform", "translate(0," + (h - m.b) + ")").call(d3.axisBottom(x).tickValues(d3.range(0, EPOCHS + 1, 10).map(function (e) { return e * perEpoch; })).tickFormat(function (d) { return "pass " + Math.round(d / perEpoch); })).call(axisStyle);
    svg.append("path").datum(L).attr("fill", "none").attr("stroke", "var(--buy)").attr("stroke-width", 1.8).attr("d", d3.line().x(function (d, i) { return x(i); }).y(y));
  }

  function fmtFeature(fd, v) {
    if (fd.flag) return v ? "yes" : "no";
    if (fd.key === "dp") return Math.round(v * 100) + "%";
    if (fd.key === "years") return v + " yrs";
    if (fd.key === "ptr") return v.toFixed(1);
    return v == null ? "–" : v.toFixed(1) + (fd.unit === "%" ? "%" : "%/yr");
  }

  function drawNet(f) {
    const svg = d3.select("#net"); svg.selectAll("*").remove();
    const net = state.net, x = M.encode(f), acts = net.forward(x), sizes = net.sizes;
    const w = 900, h = 400, xs = [250, 470, 650, 820];
    const pos = sizes.map(function (n, l) { const gap = Math.min(31, (h - 40) / n); return d3.range(n).map(function (i) { return [xs[l], h / 2 + (i - (n - 1) / 2) * gap]; }); });
    const buy = css("--buy"), rent = css("--rent"), Lr = sizes.length - 1, grad = [];
    grad[Lr] = [acts[Lr][0] * (1 - acts[Lr][0])];
    for (let l = Lr - 1; l >= 1; l--) grad[l] = d3.range(sizes[l]).map(function (i) { let g = 0; for (let j = 0; j < sizes[l + 1]; j++) g += net.W[l][j * sizes[l] + i] * grad[l + 1][j]; return g * (1 - acts[l][i] * acts[l][i]); });
    const edges = [];
    for (let l = 0; l < Lr; l++) for (let j = 0; j < sizes[l + 1]; j++) for (let i = 0; i < sizes[l]; i++) {
      const wgt = net.W[l][j * sizes[l] + i], s = wgt * acts[l][i];
      edges.push({ l: l, i: i, j: j, w: wgt, s: s, e: s * grad[l + 1][j] });
    }
    const maxE = d3.max(edges, function (e) { return Math.abs(e.e); }) || 1;
    svg.append("g").selectAll("line").data(edges).join("line")
      .attr("x1", function (e) { return pos[e.l][e.i][0]; }).attr("y1", function (e) { return pos[e.l][e.i][1]; })
      .attr("x2", function (e) { return pos[e.l + 1][e.j][0]; }).attr("y2", function (e) { return pos[e.l + 1][e.j][1]; })
      .attr("stroke", function (e) { return e.e >= 0 ? buy : rent; })
      .attr("stroke-width", function (e) { return 0.3 + 3.2 * Math.sqrt(Math.abs(e.e) / maxE); })
      .attr("stroke-opacity", function (e) { return 0.06 + 0.8 * Math.sqrt(Math.abs(e.e) / maxE); })
      .on("mousemove", function (ev, e) { showTip(ev, "Weight " + e.w.toFixed(3) + "<br>Signal " + e.s.toFixed(3) + "<br>Pushes towards " + (e.e >= 0 ? "buying" : "renting")); })
      .on("mouseleave", hideTip);
    sizes.forEach(function (n, l) {
      const isIn = l === 0, isOut = l === Lr;
      svg.append("g").selectAll("circle").data(d3.range(n)).join("circle")
        .attr("cx", function (i) { return pos[l][i][0]; }).attr("cy", function (i) { return pos[l][i][1]; }).attr("r", isOut ? 22 : 9)
        .attr("fill", function (i) { const a = acts[l][i]; return isOut ? d3.interpolateRgb(rent, buy)(a) : d3.interpolateRgb(css("--surface"), css("--muted"))(Math.min(1, Math.abs(a))); })
        .attr("stroke", "var(--line)").attr("stroke-width", 1.2)
        .on("mousemove", function (ev, i) { showTip(ev, isIn ? "<b>" + M.FEATURES[i].label + "</b><br>Today: " + fmtFeature(M.FEATURES[i], f[M.FEATURES[i].key]) : isOut ? "Chance buying wins: " + pct(acts[l][i]) : "Hidden layer " + l + ", neuron " + (i + 1) + "<br>Activation " + acts[l][i].toFixed(3)); })
        .on("mouseleave", hideTip);
    });
    svg.append("g").selectAll("text").data(M.FEATURES).join("text").attr("x", xs[0] - 16).attr("y", function (fd, i) { return pos[0][i][1] + 4; }).attr("text-anchor", "end")
      .html(function (fd) { return fd.label + " <tspan class='muted'>" + fmtFeature(fd, f[fd.key]) + "</tspan>"; });
    svg.append("text").attr("x", xs[3]).attr("y", h / 2 + 42).attr("text-anchor", "middle").attr("font-weight", 600).text("Buy: " + pct(acts[Lr][0], 0));
    [["Inputs (today)", 0], ["Hidden 1 (16)", 1], ["Hidden 2 (8)", 2], ["Output", 3]].forEach(function (t) { svg.append("text").attr("x", xs[t[1]]).attr("y", 14).attr("text-anchor", t[1] === 0 ? "end" : "middle").attr("class", "muted").text(t[0]); });
  }

  function drawAttr(f) {
    const svg = d3.select("#attr"); svg.selectAll("*").remove();
    const a = M.attribution(state.net, M.encode(f), state.baseline);
    const rows = M.FEATURES.map(function (fd, i) { return { f: fd, v: a[i] }; }).sort(function (p, q) { return Math.abs(q.v) - Math.abs(p.v); });
    const m = { l: 250, r: 50, t: 2 }, w = 760, rowH = 26;
    const lim = Math.max(0.05, d3.max(rows, function (r) { return Math.abs(r.v); }));
    const x = d3.scaleLinear().domain([-lim, lim]).range([m.l, w - m.r]);
    svg.append("line").attr("x1", x(0)).attr("x2", x(0)).attr("y1", 0).attr("y2", rows.length * rowH).attr("stroke", "var(--line)");
    const g = svg.selectAll("g.r").data(rows).join("g").attr("transform", function (d, i) { return "translate(0," + (m.t + i * rowH) + ")"; });
    g.append("text").attr("x", m.l - 8).attr("y", 16).attr("text-anchor", "end").style("font-size", "13px").text(function (d) { return d.f.label + "  " + fmtFeature(d.f, f[d.f.key]); });
    g.append("rect").attr("x", function (d) { return Math.min(x(0), x(d.v)); }).attr("y", 6).attr("height", 14).attr("rx", 2).attr("width", function (d) { return Math.abs(x(d.v) - x(0)); }).attr("fill", function (d) { return d.v >= 0 ? "var(--buy)" : "var(--rent)"; });
    g.append("text").attr("x", function (d) { return d.v >= 0 ? x(d.v) + 4 : x(d.v) - 4; }).attr("y", 16).attr("text-anchor", function (d) { return d.v >= 0 ? "start" : "end"; }).style("font-size", "12px").text(function (d) { return (d.v >= 0 ? "+" : "−") + Math.abs(d.v * 100).toFixed(0); });
  }

  /* ---------------- start ---------------- */
  try {
    const saved = JSON.parse(localStorage.getItem("rvb-place2") || "null");
    if (saved && isFinite(saved.lat)) { state.lat = saved.lat; state.lon = saved.lon; state.label = saved.label; $("place").value = saved.label; }
  } catch (e) { /* storage off */ }
  $("form").addEventListener("input", function (ev) {
    const id = ev.target.id;
    if (id === "place") return;
    if (id === "radius") { updateMarket(false); return; }
    if (id === "asset") fillPeriod();
    if (id === "years") { const rg = M.usableRange(H, state.cc, $("asset").value); fillStartYears(rg, M.yearOf(H, rg[0]), M.yearOf(H, rg[1]), +$("startYear").value); }
    recompute();
  });
  $("form").addEventListener("submit", function (ev) { ev.preventDefault(); });
  updateMarket(true);
  zoomToPlace(false);
  trainNetwork();
})();
