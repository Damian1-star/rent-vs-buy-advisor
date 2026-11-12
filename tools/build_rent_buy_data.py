"""Download and merge the market data used by the Rent or Buy Advisor.

Usage:
    python3 tools/build_rent_buy_data.py <download_dir>

Writes data.js (cities + country figures + source list) and
world.js (country outlines for the map).
Every URL fetched here is listed in SOURCES and shown on the page.
"""
import collections
import csv
import datetime
import html
import io
import json
import os
import re
import sys
import unicodedata
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = ROOT
UA = {"User-Agent": "Mozilla/5.0 (rent-vs-buy data build)"}

NUMBEO_ITEM = "https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId={}"
SOURCES = [
    {"id": "numbeo_prop", "name": "Numbeo – Property prices index by city (price-to-rent, price-to-income, rental yield)",
     "url": "https://www.numbeo.com/property-investment/rankings.jsp", "file": "numbeo_city.html",
     "used": "Price-to-rent ratio (centre and outside), price-to-income ratio, gross rental yield, mortgage as % of income. Crowd-sourced."},
    {"id": "numbeo_100", "name": "Numbeo – Price per m² to buy an apartment, city centre (EUR)",
     "url": NUMBEO_ITEM.format(100), "file": "city_item100.html", "used": "Home price per m² in the centre."},
    {"id": "numbeo_101", "name": "Numbeo – Price per m² to buy an apartment, outside centre (EUR)",
     "url": NUMBEO_ITEM.format(101), "file": "city_item101.html", "used": "Home price per m² outside the centre."},
    {"id": "numbeo_26", "name": "Numbeo – Rent, 1-bedroom apartment in city centre (EUR/month)",
     "url": NUMBEO_ITEM.format(26), "file": "city_item26.html", "used": "Reference rent shown next to the estimate."},
    {"id": "numbeo_28", "name": "Numbeo – Rent, 3-bedroom apartment in city centre (EUR/month)",
     "url": NUMBEO_ITEM.format(28), "file": "city_item28.html", "used": "Reference rent shown next to the estimate."},
    {"id": "ecb_mir", "name": "ECB Data Portal – MFI interest rates: loans to households for house purchase, new business (MIR)",
     "url": "https://data-api.ecb.europa.eu/service/data/MIR/M..B.A2C.A.R.A.2250.EUR.N?format=csvdata&lastNObservations=1",
     "file": "ecb_mir.csv", "used": "Mortgage interest rate for euro-area countries (latest month)."},
    {"id": "fred_us", "name": "FRED (Freddie Mac) – 30-Year Fixed Rate Mortgage Average in the US (MORTGAGE30US)",
     "url": "https://fred.stlouisfed.org/graph/fredgraph.csv?id=MORTGAGE30US&cosd=2026-01-01",
     "file": "fred_us30.csv", "used": "Mortgage interest rate for the United States (latest week)."},
    {"id": "wb_lend", "name": "World Bank – Lending interest rate (%) (FR.INR.LEND)",
     "url": "https://api.worldbank.org/v2/country/all/indicator/FR.INR.LEND?format=json&date=2018:2025&per_page=20000",
     "file": "wb_lend.json", "used": "Fallback borrowing rate for other countries (only values from 2022 or later)."},
    {"id": "wb_infl", "name": "World Bank – Inflation, consumer prices (annual %) (FP.CPI.TOTL.ZG)",
     "url": "https://api.worldbank.org/v2/country/all/indicator/FP.CPI.TOTL.ZG?format=json&date=2015:2025&per_page=20000",
     "file": "wb_infl.json", "used": "Average inflation 2015–2024 per country."},
    {"id": "bis_spp", "name": "BIS – Selected residential property prices, nominal (WS_SPP)",
     "url": "https://stats.bis.org/api/v2/data/dataflow/BIS/WS_SPP/1.0/Q..N.628?format=csv&startPeriod=2014-Q1",
     "file": "bis_spp.csv", "used": "Average yearly house-price growth since 2015-Q1 per country."},
    {"id": "geonames", "name": "GeoNames – cities with population over 15 000 (CC BY 4.0)",
     "url": "https://download.geonames.org/export/dump/cities15000.zip", "file": "cities15000.zip",
     "used": "Latitude/longitude of each Numbeo city."},
    {"id": "geonames_ci", "name": "GeoNames – country info", "url": "https://download.geonames.org/export/dump/countryInfo.txt",
     "file": "countryInfo.txt", "used": "Country names to ISO codes."},
    {"id": "world_atlas", "name": "world-atlas 2.0.2 (Natural Earth 1:50m country outlines)",
     "url": "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json", "file": "countries-50m.json",
     "used": "Map outlines."},
]


def download(d):
    for s in SOURCES:
        path = os.path.join(d, s["file"])
        if os.path.exists(path):
            continue
        print("downloading", s["url"], file=sys.stderr)
        with urllib.request.urlopen(urllib.request.Request(s["url"], headers=UA), timeout=60) as r:
            open(path, "wb").write(r.read())


def numbeo_table(path):
    t = open(path, encoding="utf-8").read()
    out = {}
    for r in re.findall(r"<tr[^>]*>(.*?)</tr>", t, re.S):
        c = [html.unescape(re.sub("<[^>]+>", "", x)).strip() for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
        if len(c) >= 3 and ", " in c[1] and len(c[1]) < 60:
            out[c[1]] = c[2:]
    return out


def num(s):
    try:
        return float(s.replace(",", ""))
    except (ValueError, AttributeError):
        return None


def norm(s):
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower().strip()


COUNTRY_ALIAS = {
    "United States": "US", "United Kingdom": "GB", "Czech Republic": "CZ", "Czechia": "CZ", "South Korea": "KR",
    "Russia": "RU", "Hong Kong (China)": "HK", "Taiwan": "TW", "Kosovo (Disputed Territory)": "XK",
    "Bosnia And Herzegovina": "BA", "North Macedonia": "MK", "Ivory Coast": "CI", "Vietnam": "VN", "Palestine": "PS",
    "Macao (China)": "MO", "Trinidad And Tobago": "TT", "Turkey": "TR", "Iran": "IR", "Syria": "SY", "Moldova": "MD",
    "Laos": "LA", "Brunei": "BN", "Venezuela": "VE", "Bolivia": "BO", "Tanzania": "TZ", "Kyrgyzstan": "KG",
    "Curacao": "CW", "Netherlands": "NL", "Cape Verde": "CV", "Eswatini": "SZ", "Bahamas": "BS",
}
CITY_ALIAS = {"new york": "new york city", "frankfurt": "frankfurt am main", "kiev (kyiv)": "kyiv",
              "the hague (den haag)": "the hague", "st.catharines": "st. catharines", "bali": "denpasar",
              "bolzano-bozen": "bolzano"}
CA_PROV = {"ON": "08", "BC": "02", "AB": "01", "QC": "10", "MB": "03", "NS": "07", "SK": "11", "NB": "04", "NL": "05"}


def build(d):
    prop = numbeo_table(os.path.join(d, "numbeo_city.html"))
    items = {k: numbeo_table(os.path.join(d, f"city_item{k}.html")) for k in (100, 101, 26, 28)}
    names = set(prop) | set(items[100]) | set(items[26])

    cn = {}
    for line in open(os.path.join(d, "countryInfo.txt"), encoding="utf-8"):
        if not line.startswith("#"):
            p = line.split("\t")
            cn[p[4]] = p[0]
    cn.update(COUNTRY_ALIAS)

    geo = collections.defaultdict(list)
    with zipfile.ZipFile(os.path.join(d, "cities15000.zip")) as z:
        for line in io.TextIOWrapper(z.open("cities15000.txt"), encoding="utf-8"):
            p = line.rstrip("\n").split("\t")
            rec = (int(p[14] or 0), float(p[4]), float(p[5]), p[10])
            keys = {norm(p[1]), norm(p[2])} | {norm(a) for a in p[3].split(",") if a and len(a) < 40}
            for k in keys:
                geo[(k, p[8])].append(rec)

    cities, missing = [], []
    for n in sorted(names):
        parts = [x.strip() for x in n.split(",")]
        city, country = parts[0], parts[-1]
        state = parts[1] if len(parts) == 3 else None
        cc = cn.get(country)
        k = norm(CITY_ALIAS.get(norm(city), city))
        k2 = norm(re.sub(r"\s*\(.*\)", "", city))
        cand = (geo.get((k, cc)) or geo.get((k2, cc)) or []) if cc else []
        if state and cc == "US":
            cand = [c for c in cand if c[3] == state] or cand
        if state and cc == "CA":
            cand = [c for c in cand if c[3] == CA_PROV.get(state)] or cand
        if not cand:
            missing.append(n)
            continue
        _, lat, lon, _ = max(cand)
        pr = prop.get(n)
        g = lambda tab: num(tab[n][0]) if n in tab else None
        cities.append(dict(
            n=n, cc=cc, lat=round(lat, 3), lon=round(lon, 3),
            pti=num(pr[0]) if pr else None, yld=num(pr[1]) if pr else None,
            ptr=num(pr[3]) if pr else None, ptr_out=num(pr[4]) if pr else None, mpi=num(pr[5]) if pr else None,
            p_c=g(items[100]), p_o=g(items[101]), r1=g(items[26]), r3=g(items[28])))
    print("cities", len(cities), "unmatched", missing, file=sys.stderr)

    mort = {}
    for r in csv.DictReader(open(os.path.join(d, "ecb_mir.csv"), encoding="utf-8")):
        mort[r["REF_AREA"]] = (float(r["OBS_VALUE"]), "ECB MIR, " + r["TIME_PERIOD"])
    fr = [l.split(",") for l in open(os.path.join(d, "fred_us30.csv")).read().split()[1:]]
    fr = [x for x in fr if x[1] not in ("", ".")]
    mort["US"] = (float(fr[-1][1]), "FRED MORTGAGE30US, " + fr[-1][0])
    lend = {}
    for x in json.load(open(os.path.join(d, "wb_lend.json")))[1]:
        cid = x["country"]["id"]
        if x["value"] is not None and int(x["date"]) >= 2022 and cid not in lend:
            lend[cid] = (round(x["value"], 2), "World Bank lending rate, " + x["date"])
    infl = collections.defaultdict(list)
    for x in json.load(open(os.path.join(d, "wb_infl.json")))[1]:
        if x["value"] is not None and 2015 <= int(x["date"]) <= 2024:
            infl[x["country"]["id"]].append(x["value"])
    bis = collections.defaultdict(dict)
    for r in csv.DictReader(open(os.path.join(d, "bis_spp.csv"), encoding="utf-8")):
        if r["OBS_VALUE"]:
            bis[r["REF_AREA"]][r["TIME_PERIOD"]] = float(r["OBS_VALUE"])
    hpg = {}
    for c, s in bis.items():
        ks = sorted(s)
        if "2015-Q1" in s and len(ks) > 20:
            last = ks[-1]
            yrs = int(last[:4]) + (int(last[-1]) - 1) / 4 - 2015
            hpg[c] = (round(((s[last] / s["2015-Q1"]) ** (1 / yrs) - 1) * 100, 2), "BIS, 2015-Q1 to " + last)

    countries = {}
    for cc in {c["cc"] for c in cities}:
        m = mort.get(cc) or lend.get(cc)
        i = infl.get(cc)
        countries[cc] = dict(
            rate=m[0] if m else None, rateSrc=m[1] if m else None,
            infl=round(sum(i) / len(i), 2) if i and len(i) >= 5 else None,
            hpg=hpg[cc][0] if cc in hpg else None, hpgSrc=hpg[cc][1] if cc in hpg else None)

    meta = dict(built=datetime.date.today().isoformat(),
                sources=[{k: s[k] for k in ("id", "name", "url", "used")} for s in SOURCES])
    with open(os.path.join(OUT_DIR, "data.js"), "w", encoding="utf-8") as f:
        f.write("window.RVB_DATA=" + json.dumps(dict(meta=meta, cities=cities, countries=countries),
                                                separators=(",", ":"), ensure_ascii=False) + ";\n")
    with open(os.path.join(OUT_DIR, "world.js"), "w", encoding="utf-8") as f:
        f.write("window.RVB_WORLD=" + open(os.path.join(d, "countries-50m.json"), encoding="utf-8").read() + ";\n")


if __name__ == "__main__":
    d = sys.argv[1]
    os.makedirs(d, exist_ok=True)
    download(d)
    build(d)
