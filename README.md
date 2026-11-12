# Rent or Buy Advisor

Live: https://damian1-star.github.io/rent-vs-buy-advisor/

Pick a place on a world map and enter your finances. Market data from 591 cities, weighted by distance to your place, feeds a financial simulator, and a small neural network trained in your browser says whether renting or buying is more likely to leave you richer.

## Files

```
index.html   page markup and styles
app.js       map, charts, network diagram, training loop
model.js     distance weighting, simulator, neural network (no dependencies)
data.js      city and country market data (generated)
world.js     map outlines (generated)
tools/build_rent_buy_data.py   downloads all sources and regenerates data.js and world.js
```

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Rebuild the data

```bash
python3 tools/build_rent_buy_data.py /tmp/rvb-downloads
```

## Data used

All data was downloaded on **12 November 2026**. "Data period" is the time the numbers describe.

| # | Data | What it tells the tool | Source (link) | Data period |
|---|------|------------------------|---------------|-------------|
| 1 | Price-to-rent ratio, centre and outside centre (by city) | How many years of rent it takes to pay for a home. Used to estimate the rent for the home you enter. | [Numbeo – Property Prices Index](https://www.numbeo.com/property-investment/rankings.jsp) | 2026 Mid-Year index |
| 2 | Price-to-income ratio, gross rental yield, mortgage as % of income (by city) | Affordability context, shown on the page. | [Numbeo – Property Prices Index](https://www.numbeo.com/property-investment/rankings.jsp) | 2026 Mid-Year index |
| 3 | Price per m² to buy an apartment, city centre (EUR) | Home price = price per m² × size. | [Numbeo – item 100](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=100) | current values on 12 Nov 2026 |
| 4 | Price per m² to buy an apartment, outside centre (EUR) | Same, for homes outside the centre. | [Numbeo – item 101](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=101) | current values on 12 Nov 2026 |
| 5 | Rent, 1-bedroom apartment in city centre (EUR/month) | Reference rent shown next to the estimate. | [Numbeo – item 26](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=26) | current values on 12 Nov 2026 |
| 6 | Rent, 3-bedroom apartment in city centre (EUR/month) | Reference rent shown next to the estimate. | [Numbeo – item 28](https://www.numbeo.com/cost-of-living/prices_by_city.jsp?displayCurrency=EUR&itemId=28) | current values on 12 Nov 2026 |
| 7 | Interest rate on new loans for house purchase (euro-area countries) | Mortgage rate. | [ECB Data Portal – MFI interest rates (MIR)](https://data.ecb.europa.eu/data/datasets/MIR), [download used](https://data-api.ecb.europa.eu/service/data/MIR/M..B.A2C.A.R.A.2250.EUR.N?format=csvdata&lastNObservations=1) | September 2026 |
| 8 | 30-year fixed mortgage rate (United States) | Mortgage rate for the US. | [FRED – MORTGAGE30US](https://fred.stlouisfed.org/series/MORTGAGE30US) | week of 5 November 2026 (7.18%) |
| 9 | Bank lending interest rate (other countries) | Fallback mortgage rate where 7 and 8 have no data. This is a general lending rate, so treat it as a rough guide. | [World Bank – FR.INR.LEND](https://data.worldbank.org/indicator/FR.INR.LEND) | latest year per country: 2025 (75 countries), 2024 (16), 2023 (3), 2022 (6) |
| 10 | Consumer price inflation (annual %) | Average 2015–2024 per country. Used for expected price growth and investment return. | [World Bank – FP.CPI.TOTL.ZG](https://data.worldbank.org/indicator/FP.CPI.TOTL.ZG) | 2015–2024 |
| 11 | Residential property prices, nominal index | Average yearly house-price growth from 2015-Q1 to the latest quarter. | [BIS – Residential property prices](https://data.bis.org/topics/RPP), [download used](https://stats.bis.org/api/v2/data/dataflow/BIS/WS_SPP/1.0/Q..N.628?format=csv&startPeriod=2014-Q1) | 2015-Q1 to 2026-Q2 (51 countries), 2026-Q1 (9), 2025-Q4 (1) |
| 12 | City coordinates | Puts each Numbeo city on the map so distances can be measured. | [GeoNames cities15000](https://download.geonames.org/export/dump/cities15000.zip), [country info](https://download.geonames.org/export/dump/countryInfo.txt) (CC BY 4.0) | snapshot of 12 Nov 2026 |
| 13 | Country outlines | Map drawing only. | [world-atlas 2.0.2 (Natural Earth 1:50m)](https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json) | 2.0.2 release |

Numbeo data is crowd-sourced (submitted by visitors). It is good for comparing cities, but a single flat can differ a lot. ECB, FRED, World Bank and BIS figures are official national statistics.

Research behind the method:

- Ben Felix (PWL Capital, 2019), renting vs owning and the 5% rule: https://pwlcapital.com/?p=4924
- Eichholtz (1997), A Long Run House Price Index: The Herengracht Index, 1628–1973: https://ideas.repec.org/a/bla/reesec/v25y1997i2p175-192.html
- Jordà, Knoll, Kuvshinov, Schularick, Taylor (2017), The Rate of Return on Everything, 1870–2015: https://www.nber.org/papers/w24112

## What is not used, and why

| Cost | Used? | Why |
|------|-------|-----|
| Electricity, gas, heating, water, waste | No | You pay them whether you rent or own the same flat, so they cancel out of the comparison. Numbeo's utilities table is also access-restricted, so no open per-city data was available. |
| Internet, phone, furniture, moving | No | Same for renters and owners. |
| Home insurance, building fund / repairs, property tax | Yes, as one number | "Upkeep + property tax + insurance", default 1.2% of the home value per year. Only owners pay these. Change it to your real figure. |
| Buying costs (tax, notary, bank fees, agent) | Yes | Default 4% of the price, editable. |
| Selling costs (agent, fees) | Yes | Default 3% of the price, editable. |
| Rent deposit, tax relief on mortgage interest, rent control, capital-gains tax | No | They depend on your country's rules. Adjust the costs or rates to include them. |

## How the decision is made

1. **Pick a place.** You type a city or click on the map.
2. **Weight the data by distance.** Each city gets the weight `2^-(d/R)² + 0.002 / (1 + (d/R)²)`, where `d` is its distance from your place and `R` is the radius you choose (default 300 km). Data at your spot counts fully, at `R` half, at `2R` one sixteenth. The small second term spreads a little weight over every city in the world, so places without local data still get an estimate. Country figures (mortgage rate, inflation, house-price growth) are attached to each city in that country and weighted the same way.
3. **Estimate your home.**
   - Price = local price per m² (centre or outside) × size.
   - Rent = price ÷ local price-to-rent ratio ÷ 12.
   - Mortgage rate = weighted local rate.
   - Expected house-price growth = ½ × local yearly growth since 2015 + ½ × local inflation. Booms usually fade; the Herengracht index shows real house prices grew slowly over centuries.
   - Rent grows at the same rate as house prices.
   - Expected investment return = local inflation + 4 points.
   - You can overwrite every one of these.
4. **Check the bank's rules.** You need savings of at least down payment + buying costs, and the monthly payment must be under the bank's limit (default 40% of net income minus other loan payments). If either fails, the answer is "Rent for now".
5. **Simulate year by year.**
   - The owner pays the mortgage plus upkeep; the renter pays rent.
   - Whoever pays less invests the difference, but only the share you say you really would invest.
   - At the end the owner sells, paying selling costs. Wealth is compared: owner = home value − selling costs − remaining loan + investments; renter = investments.
   - 2,000 random futures are run. Home prices vary ±7% a year, investment returns ±15%, rents follow home prices with a little noise, and each year there is a chance (from "Job and life") that you must move and sell early.
6. **Neural network.**
   - Training: 60,000 random people in random markets are generated. Their price-to-rent ratios come from the real city data, and all of them are allowed to borrow. Each is simulated once, and the label is whether buying ended richer.
   - The network (13 inputs → 16 → 8 → 1, tanh hidden layers, sigmoid output, Adam optimiser, 12 passes) learns to output the probability that buying wins.
   - It is checked on 300 new cases against 300 simulated futures each: it lands on the same side of 50% about 93% of the time, with an average gap of about 6 percentage points.
7. **Answer.** Buy if the network gives buying 50% or more and the bank's rules pass, otherwise rent. The page shows the network's probability, the simulation's probability, the break-even year and which inputs moved the answer most.

This is an estimate, not financial advice.
