"""Download and merge the HISTORICAL data used by the Rent or Buy Advisor backtest.

Usage:
    python3 tools/build_history.py <download_dir>

Needs the `xlrd` package (for Shiller's .xls file): pip install xlrd==2.0.1
Writes history.js: one monthly time axis (1980-01 to the latest month with data) and, on it,
  * per country: house price index, rent index, mortgage rate, currency units per USD, yearly inflation
  * per investment: a total-return index in USD (S&P 500, Realty Income, US 10-year Treasuries)
Every URL is in SOURCES and listed in the README.
No random numbers are used anywhere: the same files always give the same history.js.
"""
import collections
import csv
import datetime
import json
import math
import os
import statistics
import sys
import urllib.request

import xlrd

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = {"User-Agent": "Mozilla/5.0 (rent-vs-buy history build)"}
YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/{}?interval=1mo&period1=0&period2=9999999999&events=div%2Csplit&includeAdjustedClose=true"
FRED = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={}"

SOURCES = [
    ("oecd_hp.csv", "https://sdmx.oecd.org/public/rest/data/OECD.ECO.MPD,DSD_AN_HOUSE_PRICES@DF_HOUSE_PRICES,1.0/all?dimensionAtObservation=AllDimensions&format=csvfilewithlabels"),
    ("oecd_irlt.csv", "https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_FINMARK,4.0/.M.IRLT.PA.....?format=csvfilewithlabels"),
    ("ecb_mir_hist.csv", "https://data-api.ecb.europa.eu/service/data/MIR/M..B.A2C.A.R.A.2250.EUR.N?format=csvdata"),
    ("ecb_exr.csv", "https://data-api.ecb.europa.eu/service/data/EXR/M..EUR.SP00.A?format=csvdata"),
    ("fred_mort.csv", FRED.format("MORTGAGE30US")),
    ("fred_gs10.csv", FRED.format("GS10")),
    ("fred_dm.csv", FRED.format("EXGEUS")),
    ("wb_cpi.json", "https://api.worldbank.org/v2/country/all/indicator/FP.CPI.TOTL.ZG?format=json&date=1960:2026&per_page=20000"),
    ("yh_sp500tr.json", YAHOO.format("%5ESP500TR")),
    ("yh_O.json", YAHOO.format("O")),
    ("shiller.xls", "http://www.econ.yale.edu/~shiller/data/ie_data.xls"),
    ("countryInfo.txt", "https://download.geonames.org/export/dump/countryInfo.txt"),
]

START = (1980, 1)
DM_PER_EUR = 1.95583
# Fixed conversion rates of currencies replaced by the euro (Council of the EU).
LEGACY = {"SK": ("SKK", 30.126), "SI": ("SIT", 239.64), "CY": ("CYP", 0.585274), "MT": ("MTL", 0.4293),
          "EE": ("EEK", 15.6466), "LV": ("LVL", 0.702804), "LT": ("LTL", 3.4528), "GR": ("GRD", 340.75),
          "HR": ("HRK", 7.5345), "BG": ("BGN", 1.95583)}


def download(d):
    for fn, url in SOURCES:
        path = os.path.join(d, fn)
        if not os.path.exists(path):
            print("downloading", url, file=sys.stderr)
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                open(path, "wb").write(r.read())


def mkey(y, m):
    return f"{y:04d}-{m:02d}"


def build(d):
    # ---------- the time axis ----------
    today = datetime.date.today()
    months = []
    y, m = START
    last_full = (today.year, today.month - 1) if today.month > 1 else (today.year - 1, 12)
    while (y, m) <= last_full:  # only complete months
        months.append(mkey(y, m))
        m += 1
        if m == 13:
            y, m = y + 1, 1
    idx = {k: i for i, k in enumerate(months)}
    N = len(months)

    def series():
        return [None] * N

    def fred(fn):
        out = {}
        for r in csv.DictReader(open(os.path.join(d, fn))):
            v = list(r.values())[1]
            if v not in ("", "."):
                out.setdefault(r["observation_date"][:7], []).append(float(v))
        return {k: sum(v) / len(v) for k, v in out.items()}  # monthly average

    # ---------- investments (USD total-return indexes) ----------
    def yahoo(fn):
        r = json.load(open(os.path.join(d, fn)))["chart"]["result"][0]
        out = {}
        for t, v in zip(r["timestamp"], r["indicators"]["adjclose"][0]["adjclose"]):
            if v is not None:
                dt = datetime.datetime.fromtimestamp(t, datetime.timezone.utc)
                out[mkey(dt.year, dt.month)] = v  # month-end close, dividends reinvested
        return out

    sp_y = yahoo("yh_sp500tr.json")
    # Before 1988: Shiller's monthly S&P composite with dividends reinvested (price + dividend/12)
    sh = xlrd.open_workbook(os.path.join(d, "shiller.xls")).sheet_by_name("Data")
    shiller = {}
    level = 1.0
    prev = None
    for r in range(8, sh.nrows):
        row = sh.row_values(r)
        if not isinstance(row[0], float) or not isinstance(row[1], float):
            continue
        y = int(row[0]); mo = int(round((row[0] - y) * 100))
        p, dv = row[1], row[2] if isinstance(row[2], float) else None
        if prev:
            level *= (p + (prev[1] or 0) / 12) / prev[0]
        prev = (p, dv)
        shiller[mkey(y, mo)] = level
    sp = series()
    first_y = min(sp_y)
    scale = sp_y[first_y] / shiller[first_y]
    for k, i in idx.items():
        if k in sp_y:
            sp[i] = sp_y[k]
        elif k < first_y and k in shiller:
            sp[i] = shiller[k] * scale

    o = series()
    for k, v in yahoo("yh_O.json").items():
        if k in idx:
            o[idx[k]] = v

    # US 10-year Treasury: buy a 10-year bond at last month's yield, value it at this month's yield.
    gs10 = fred("fred_gs10.csv")
    ust = series()
    lvl = None
    for i, k in enumerate(months):
        if k not in gs10:
            continue
        if lvl is None:
            lvl = 100.0
        elif months[i - 1] in gs10:
            c, yld, T = gs10[months[i - 1]] / 100, gs10[k] / 100, 10 - 1 / 12
            disc = (1 + yld / 2) ** (-2 * T)
            price = (c / yld) * (1 - disc) + disc
            lvl *= price + c / 12
        ust[i] = lvl

    # ---------- exchange rates: units of currency per 1 USD ----------
    exr = collections.defaultdict(dict)  # currency -> month -> units per EUR
    for r in csv.DictReader(open(os.path.join(d, "ecb_exr.csv"))):
        if r["OBS_VALUE"]:
            exr[r["CURRENCY"]][r["TIME_PERIOD"]] = float(r["OBS_VALUE"])
    dm = fred("fred_dm.csv")
    eur_per_usd = series()
    for i, k in enumerate(months):
        if k in exr["USD"]:
            eur_per_usd[i] = 1 / exr["USD"][k]
        elif k in dm:
            eur_per_usd[i] = dm[k] / DM_PER_EUR  # before 1999: Deutsche Mark as euro proxy

    def fx_for(cc, cur):
        out = series()
        legacy = LEGACY.get(cc)
        for i, k in enumerate(months):
            if cur == "USD":
                out[i] = 1.0
            elif cur == "EUR":
                if legacy and k in exr[legacy[0]] and k in exr["USD"]:
                    out[i] = exr[legacy[0]][k] / legacy[1] / exr["USD"][k]
                else:
                    out[i] = eur_per_usd[i]
            elif k in exr.get(cur, {}) and k in exr["USD"]:
                out[i] = exr[cur][k] / exr["USD"][k]
        return out

    # ---------- countries ----------
    iso3, names, curs = {}, {}, {}
    for line in open(os.path.join(d, "countryInfo.txt"), encoding="utf-8"):
        if not line.startswith("#"):
            p = line.split("\t")
            iso3[p[1]] = p[0]; names[p[0]] = p[4]; curs[p[0]] = p[10]
    curs["BG"] = "EUR"  # Bulgaria uses the euro since 2026

    hp = collections.defaultdict(dict)
    for r in csv.DictReader(open(os.path.join(d, "oecd_hp.csv"))):
        if r["FREQ"] == "Q" and r["MEASURE"] in ("HPI", "RPI") and r["OBS_VALUE"] and r["REF_AREA"] in iso3:
            yq = r["TIME_PERIOD"]
            mid = mkey(int(yq[:4]), (int(yq[-1]) - 1) * 3 + 2)  # quarter value placed in its middle month
            hp[(iso3[r["REF_AREA"]], r["MEASURE"])][mid] = float(r["OBS_VALUE"])

    def monthly_from_quarters(q):
        out = series()
        pts = sorted((idx[k], v) for k, v in q.items() if k in idx and v > 0)
        for (i0, v0), (i1, v1) in zip(pts, pts[1:]):
            for i in range(i0, i1 + 1):  # straight line in logs between two quarters
                out[i] = math.exp(math.log(v0) + (math.log(v1) - math.log(v0)) * (i - i0) / (i1 - i0))
        return out

    mir = collections.defaultdict(dict)
    for r in csv.DictReader(open(os.path.join(d, "ecb_mir_hist.csv"))):
        if r["OBS_VALUE"]:
            mir[r["REF_AREA"]][r["TIME_PERIOD"]] = float(r["OBS_VALUE"])
    irlt = collections.defaultdict(dict)
    for r in csv.DictReader(open(os.path.join(d, "oecd_irlt.csv"))):
        if r["FREQ"] == "M" and r["OBS_VALUE"] and r["REF_AREA"] in iso3:
            irlt[iso3[r["REF_AREA"]]][r["TIME_PERIOD"]] = float(r["OBS_VALUE"])
    us_mort = fred("fred_mort.csv")
    # Mortgage rate where no published mortgage rate exists: long-term government yield + spread,
    # spread = median of (ECB mortgage rate − long-term yield) over all euro-area country-months.
    diffs = [v - irlt[c][k] for c in mir for k, v in mir[c].items() if c in irlt and k in irlt[c]]
    spread = round(statistics.median(diffs), 2)

    cpi = collections.defaultdict(dict)
    for x in json.load(open(os.path.join(d, "wb_cpi.json")))[1]:
        if x["value"] is not None:
            cpi[x["country"]["id"]][int(x["date"])] = round(x["value"], 3)

    countries = {}
    for cc in sorted({k[0] for k in hp}):
        h, rr = monthly_from_quarters(hp[(cc, "HPI")]), monthly_from_quarters(hp[(cc, "RPI")])
        rate, src = series(), [""] * N
        # published mortgage rate first; long-term yield + spread only before it starts
        for i, k in enumerate(months):
            if k in mir.get(cc, {}):
                rate[i], src[i] = mir[cc][k], "E"
            elif cc == "US" and k in us_mort:
                rate[i], src[i] = us_mort[k], "F"
            elif k in irlt.get(cc, {}) and (cc not in mir or k < min(mir[cc])) and cc != "US":
                rate[i], src[i] = irlt[cc][k] + spread, "L"
        cur = curs.get(cc)
        fx = fx_for(cc, cur)
        if not any(h) or not any(rr) or not cpi.get(cc):
            continue
        rnd = lambda s, n=5: [None if v is None else float(f"{v:.{n}g}") for v in s]
        countries[cc] = dict(name=names[cc], cur=cur, hpi=rnd(h), rpi=rnd(rr), rate=rnd(rate, 4),
                             rateSrc="".join(x or "-" for x in src), fx=rnd(fx, 6), cpi=cpi[cc])
    hist = dict(
        built=today.isoformat(), months=[months[0], len(months)], spread=spread,
        assets=dict(
            sp500=dict(name="S&P 500 total return (dividends reinvested)", usd=[None if v is None else float(f"{v:.7g}") for v in sp]),
            realty=dict(name="Realty Income (NYSE: O), dividends reinvested", usd=[None if v is None else float(f"{v:.7g}") for v in o]),
            ust10=dict(name="US 10-year Treasury bonds", usd=[None if v is None else float(f"{v:.7g}") for v in ust]),
            cash=dict(name="Cash (0% interest)", usd=None)),
        countries=countries)
    with open(os.path.join(ROOT, "history.js"), "w", encoding="utf-8") as f:
        f.write("window.RVB_HISTORY=" + json.dumps(hist, separators=(",", ":")) + ";\n")
    print("countries", len(countries), "spread", spread, "months", months[0], months[-1], file=sys.stderr)


if __name__ == "__main__":
    os.makedirs(sys.argv[1], exist_ok=True)
    download(sys.argv[1])
    build(sys.argv[1])
