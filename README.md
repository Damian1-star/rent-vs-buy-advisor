# Rent or Buy Advisor

Live: https://damian1-star.github.io/rent-vs-buy-advisor/

Is it better to buy a home or to rent it and invest the money? The tool answers this in two ways:

1. **What history says.** You pick a place, a start year XY and a length. Two exact plans are run month by month on real historical data:
   - **Scenario A:** buy the home with a mortgage.
   - **Scenario B:** rent the same home and invest the savings.

   No random numbers are used. Anyone who follows the written rules with the same data and start year gets the same final amount, to the cent.
2. **What I would advise today.** A small neural network learns from every historical case in 39 countries and reads today's situation.

## Files

```
index.html   page markup and styles
app.js       map, rules, monthly table, charts, network training
model.js     distance weighting, the backtest (scenarios A and B), neural network (no dependencies)
data.js      today's prices and rents for 591 cities (generated)
history.js   monthly history 1980–2026 for 39 countries and 3 investments (generated)
world.js     map outlines (generated)
tools/build_rent_buy_data.py   downloads today's data, writes data.js and world.js
tools/build_history.py         downloads the history, writes history.js
tools/verify_backtest.py       recomputes A and B from the written rules, independently of the page
```

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Check a result yourself

The page writes out the rules with the exact numbers used. The Python script follows the same rules without using any of the page's code:

```bash
python3 tools/verify_backtest.py SK 2005 10 sp500 --price 167061.20 --rent 553.85 --income 2000 --living 900 --savings 45000
```

```
Slovakia, 2005-02 to 2015-02, invest in sp500
Start: home 45,880.24, rent 352.18/month, savings 23,539.98
Final amount A (buy):  160,756.58 EUR
Final amount B (rent): 108,887.51 EUR
```

These are the same amounts the page shows for Košice, February 2005, 10 years, S&P 500. They were also checked to the cent for Realty Income from 2008 and cash from 2012.

## Rebuild the data

```bash
python3 tools/build_rent_buy_data.py /tmp/rvb-downloads
pip install xlrd==2.0.1
python3 tools/build_history.py /tmp/rvb-history
```

## The two scenarios: exact rules

The page fills these rules in with your numbers. In general form:

**Rules for both scenarios**

1. **Country and months.** Use the history of the country of your place. Month 0 is January of the start year XY, or the first month with data in that year. The last month is month 0 + 12 × length.
2. **Income and living costs.** You enter them in today's euros. They are converted to the country's currency at today's exchange rate, then moved back to the start year with the country's inflation (World Bank). Every January both rise by the previous year's inflation. Living costs are everything except housing (food, electricity, gas, heating, water, transport…), the same in both scenarios.
3. **Each month, in this order:**
   - income comes in;
   - living costs go out;
   - housing costs go out (A: mortgage payment + upkeep; B: rent);
   - everything left goes into the chosen investment.

   If the month ends below zero, investments are sold to cover it. If nothing is left to sell, the shortfall becomes a 0% debt, repaid first from later months.
4. **Investments.** Buy and sell at that month's closing value in US dollars, converted at that month's average exchange rate (ECB). Choices:
   - S&P 500 total return (dividends reinvested);
   - Realty Income (NYSE: O), dividends reinvested;
   - US 10-year Treasury bonds;
   - cash at 0%.

   No other fees or taxes.

**Scenario A: buy**

1. **Month 0: buy the home.** Price = today's price of the home × house price index in month 0 ÷ house price index in its latest month.
2. **Pay from savings.** Savings are today's savings moved back to the start year. Pay the down payment (default 20%) and buying costs (default 4%). Invest the rest.
3. **Borrow the remaining price.** Term: default 30 years. Rate: the mortgage rate of month 0, fixed for 5 years (default).
   - Monthly payment = annuity: loan × r ÷ (1 − (1 + r)^−months), with r = yearly rate ÷ 12.
   - Each month, interest = loan left × r. The rest of the payment repays the loan.
4. **Every 5 years: new rate.** The rate is reset to the mortgage rate of that month, and the payment is recalculated for the loan left and the months left.
5. **Every month:** pay the mortgage payment, plus upkeep and property tax.
   - Upkeep + property tax = 1.2% a year (default) of the home's current value ÷ 12.
   - Current value = price at month 0 × house price index this month ÷ house price index in month 0.
6. **Last month: sell.** Final amount A = home value − selling costs (default 3%) − loan left + investments − debt.

**Scenario B: rent and invest**

1. **Month 0: rent the same home.** Rent = today's rent for the home × rent index in month 0 ÷ rent index in its latest month.
2. **Invest all savings.**
3. **Every month:** pay rent = rent in month 0 × rent index this month ÷ rent index in month 0.
4. **Last month.** Final amount B = investments − debt.

**Today's price and rent of the home**

- Today's price = local price per m² × size.
- Today's rent = price ÷ local price-to-rent ratio ÷ 12.
- Local values come from Numbeo cities, weighted by distance to your place: weight = 2^−(d/R)² + 0.002 ÷ (1 + (d/R)²), where d is the city's distance from your place and R is the radius (default 300 km).
- Both are rounded to the cent and can be typed in instead.

**Which country's history**

- The country of the nearest Numbeo city that has history. If your place's country has no history, the nearest country with history is used, and the page says so.
- Everything is computed in that country's currency.
- Before a country adopted the euro, its old currency is converted at the official fixed rate (e.g. 30.126 SKK per €). Before 1999, the euro is approximated by the Deutsche Mark.

## What I would advise today (neural network)

- **Training cases** (a fixed grid, no random sampling):
  - every country;
  - every January start month with 5 years of earlier data;
  - lengths of 5, 10, 15 and 20 years;
  - down payments of 10, 20 and 30%;
  - each of the 4 investments;
  - each run through the backtest above with the default costs.

  That gives 23,508 real historical cases. The label is 1 if A ended richer than B.
- **Inputs (11):** price-to-rent ratio at the start, mortgage rate at the start, house price growth and rent growth over the previous 5 years, last year's inflation, length, down payment, and which investment (4 yes/no inputs).
- **Network:** 11 → 16 → 8 → 1, tanh hidden layers, sigmoid output. It trains with Adam for 30 passes, batch 64, learning rate 0.003 and then 0.001. Starting weights and reading order come from a fixed seed, so every visit trains exactly the same network.
- **Today's advice:** the network reads today's values for your country. A bank check comes first: savings must cover the down payment + buying costs, and the payment must be under the bank limit (default 40% of income).

### How accurate is it

Test: the network is trained on 31 countries and tested on 8 countries it never saw (Belgium, Germany, France, Ireland, South Korea, the Netherlands, Romania, United States): 8,196 cases.

In plain English:

- **It is right in 87 of 100 cases from countries it has never seen.** Always guessing "buy" would be right in 73 of 100, because buying won most of the time in history.
- **When it says "buy", it is right 87 times out of 100.** It finds 96 of every 100 cases where buying really won.
- **It is weaker at spotting when renting wins.** It finds about 63 of every 100 such cases. When it does say "rent", it is right 86 times out of 100.

| Metric | Plain-English meaning | Value |
|---|---|---|
| Accuracy | How often the answer is right | **87.1%** |
| Precision, buy | When it says "buy", how often that is right | 87.4% |
| Recall, buy | Of all cases where buying won, how many it finds | 96.2% |
| F1, buy | Precision and recall in one score (1.0 = perfect) | **0.916** |
| Precision, rent | When it says "rent", how often that is right | 86.1% |
| Recall, rent | Of all cases where renting won, how many it finds | 62.7% |
| F1, rent | Combined score for "rent" | **0.725** |

| | History: buy won | History: rent won |
|---|---|---|
| **Network says buy** | 5,744 (right) | 831 (wrong) |
| **Network says rent** | 226 (wrong) | 1,395 (right) |

Limits:

- Cases that start in neighbouring years overlap in time, so they are not fully independent. That is why testing is done on whole countries the network never saw.
- History only covers 1980–2025, mostly a period of falling interest rates and rising house prices. The future may differ.

## Data used

All data was downloaded on **1 December 2026** (today's prices: 12 November 2026). "Data period" is the time the numbers describe.

### History (scenarios A and B, and the network)

| Data | What it tells the tool | Source (link) | Data period |
|---|---|---|---|
| House price index, nominal, quarterly | Home price in every month | [OECD Analytical house prices indicators](https://sdmx.oecd.org/public/rest/data/OECD.ECO.MPD,DSD_AN_HOUSE_PRICES@DF_HOUSE_PRICES,1.0/all?dimensionAtObservation=AllDimensions&format=csvfilewithlabels) | up to 2026-Q2; Slovakia from 2005-Q1 |
| Rent price index, quarterly | Rent in every month | same OECD dataset | up to 2025-Q4 / 2026-Q4; Slovakia 1995-Q1 to 2025-Q4 |
| Mortgage rate, new loans for house purchase (euro area) | Rate at the start and at each fixation | [ECB MFI interest rates (MIR)](https://data-api.ecb.europa.eu/service/data/MIR/M..B.A2C.A.R.A.2250.EUR.N?format=csvdata) | 2000-01 to 2026-09; Slovakia from 2004-01 |
| 30-year fixed mortgage rate (US) | Rate for the United States | [FRED MORTGAGE30US](https://fred.stlouisfed.org/series/MORTGAGE30US) | 1971 to Nov 2026 |
| Long-term government bond yield | Rate where no mortgage rate is published: yield + 0.64 points (the median gap between ECB mortgage rates and yields) | [OECD Financial market statistics (IRLT)](https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_FINMARK,4.0/.M.IRLT.PA.....?format=csvfilewithlabels) | monthly, up to 2026-10 |
| Inflation, consumer prices | Moves income, living costs and savings to the right year | [World Bank FP.CPI.TOTL.ZG](https://data.worldbank.org/indicator/FP.CPI.TOTL.ZG) | 1960–2025 |
| S&P 500 Total Return index | Investment "S&P 500" | [Yahoo Finance ^SP500TR](https://finance.yahoo.com/quote/%5ESP500TR/history/) (monthly) | 1988-01 to 2026-11 |
| S&P 500 with dividends, before 1988 | Same, earlier years | [Robert Shiller, Yale (ie_data.xls)](http://www.econ.yale.edu/~shiller/data/ie_data.xls) | 1980–1987 used |
| Realty Income (O), adjusted close | Investment "Realty Income" | [Yahoo Finance O](https://finance.yahoo.com/quote/O/history/) (monthly) | 1994-10 to 2026-11 |
| US 10-year Treasury yield | Investment "US bonds": each month buy a 10-year bond at last month's yield and value it at this month's yield | [FRED GS10](https://fred.stlouisfed.org/series/GS10) | 1953 to 2026-10 |
| Exchange rates, monthly average, per euro | Converts USD investments into local currency; old currencies such as SKK | [ECB reference rates (EXR)](https://data-api.ecb.europa.eu/service/data/EXR/M..EUR.SP00.A?format=csvdata) | 1999-01 to 2026-11 |
| Deutsche Mark per USD | Euro stand-in before 1999 | [FRED EXGEUS](https://fred.stlouisfed.org/series/EXGEUS) | 1971–2001 |
| Country names and currencies | Which currency each country uses | [GeoNames country info](https://download.geonames.org/export/dump/countryInfo.txt) | snapshot |

### Today (price and rent of the home, map)

| Data | What it tells the tool | Source (link) | Data period |
|---|---|---|---|
| Price-to-rent ratio, centre / outside (by city) | Today's rent for the home | [Numbeo Property Prices Index](https://www.numbeo.com/property-investment/rankings.jsp) | 2026 Mid-Year |
| Price-to-income ratio, rental yield (by city) | Shown on the page | same | 2026 Mid-Year |
| Price per m², centre / outside (EUR) | Today's price of the home | [Numbeo item 100](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=100), [item 101](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=101) | 12 Nov 2026 |
| Rent 1-bed / 3-bed, centre (EUR/month) | Shown for comparison | [Numbeo item 26](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=26), [item 28](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=28) | 12 Nov 2026 |
| City coordinates | Distances on the map | [GeoNames cities15000](https://download.geonames.org/export/dump/cities15000.zip) (CC BY 4.0) | snapshot |
| Country outlines | Map drawing | [world-atlas 2.0.2](https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json) | 2.0.2 |

Notes:

- Numbeo data is crowd-sourced. The other sources are official statistics or market prices.
- OECD rent indexes follow rents paid by all tenants, including old and regulated contracts, so they usually rise more slowly than rents for new tenants. This makes renting look cheaper in the past than it was for someone looking for a flat.
- Quarterly indexes are placed in the middle month of the quarter and joined with straight lines in logs.

## What is not used, and why

| Cost | Used? | Why |
|---|---|---|
| Electricity, gas, heating, water, waste | Inside "living costs" | You pay them whether you rent or own the same flat, so they are the same in A and B. No open per-city data exists (Numbeo's utilities table is access-restricted). |
| Upkeep, repairs fund, property tax, insurance | Yes, 1.2% of home value a year (editable) | Only owners pay them. |
| Buying and selling costs | Yes, 4% and 3% (editable) | Taxes, notary, bank and agent fees. |
| Taxes on investment gains, dividends or rent, mortgage tax relief, rent deposit | No | They depend on each country's rules. |
| Investment fund fees | No | The indexes have none; a real fund costs about 0.03–0.5% a year. |

## Research behind the method

- Ben Felix (PWL Capital, 2019), renting vs owning and the 5% rule: https://pwlcapital.com/?p=4924
- Eichholtz (1997), A Long Run House Price Index: The Herengracht Index, 1628–1973: https://ideas.repec.org/a/bla/reesec/v25y1997i2p175-192.html
- Jordà, Knoll, Kuvshinov, Schularick, Taylor (2017), The Rate of Return on Everything, 1870–2015: https://www.nber.org/papers/w24112

Past results do not guarantee future ones. This is a study tool, not financial advice.
