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

All data sources are listed with links at the bottom of the page.
