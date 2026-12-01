"""Recompute scenarios A and B by following the written rules, independently of the web page.

Usage:
    python3 tools/verify_backtest.py SK 2005 10 sp500 \
        --price 167061 --rent 554 --income 2000 --living 900 --savings 45000

Prices and amounts are "today" values in the country's currency (euros for Slovakia), as shown on
the page under the rules. Prints the final amounts A and B; they must match the page to the cent.
"""
import argparse
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load():
    text = open(os.path.join(ROOT, "history.js"), encoding="utf-8").read()
    return json.loads(text[text.index("=") + 1:].rstrip().rstrip(";"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("country"); ap.add_argument("year", type=int); ap.add_argument("years", type=int)
    ap.add_argument("asset", choices=["sp500", "realty", "ust10", "cash"])
    for k, v in [("price", None), ("rent", None), ("income", 2000), ("living", 900), ("savings", 45000),
                 ("dp", 0.2), ("term", 30), ("fix", 5), ("buy_cost", 0.04), ("sell_cost", 0.03), ("owner_cost", 0.012)]:
        ap.add_argument("--" + k.replace("_", "-"), type=float, default=v, required=v is None)
    a = ap.parse_args()
    H = load()
    c = H["countries"][a.country]
    y0, m0 = int(H["months"][0][:4]), int(H["months"][0][5:])
    N = H["months"][1]
    month = lambda i: f"{y0 + (m0 - 1 + i) // 12}-{(m0 - 1 + i) % 12 + 1:02d}"
    year = lambda i: y0 + (m0 - 1 + i) // 12
    last = lambda s: max(i for i, v in enumerate(s) if v is not None)
    first = lambda s: min(i for i, v in enumerate(s) if v is not None)

    series = [c["hpi"], c["rpi"], c["rate"], c["fx"]] + ([] if a.asset == "cash" else [H["assets"][a.asset]["usd"]])
    lo = max(first(s) for s in series)
    s = max((a.year - y0) * 12 - (m0 - 1), lo)          # January of the start year, or first month with data
    n = int(a.years) * 12

    # price level: product of (1 + inflation) of all earlier years
    cpi = {int(k): v for k, v in c["cpi"].items()}
    def level(y):
        lvl = 1.0
        for z in range(min(cpi), y):
            lvl *= 1 + cpi.get(z, 0) / 100
        return lvl
    today = year(N - 1)
    then = lambda v, i: v * level(year(i)) / level(today)
    price = (lambda i: 1.0) if a.asset == "cash" else (lambda i: H["assets"][a.asset]["usd"][i] * c["fx"][i])

    P0 = a.price * c["hpi"][s] / c["hpi"][last(c["hpi"])]
    R0 = a.rent * c["rpi"][s] / c["rpi"][last(c["rpi"])]
    S0 = then(a.savings, s)

    def annuity(L, r, months):
        r = r / 100 / 12
        return L / months if r == 0 else L * r / (1 - (1 + r) ** -months)

    def move(acc, amount, pr):  # acc = [units, debt]
        if amount >= 0:
            repay = min(acc[1], amount); acc[1] -= repay; acc[0] += (amount - repay) / pr
        else:
            sell = min(-amount, acc[0] * pr); acc[0] -= sell / pr; acc[1] += -amount - sell

    A, B = [0.0, 0.0], [0.0, 0.0]
    loan = P0 * (1 - a.dp); rate = c["rate"][s]; pay = annuity(loan, rate, int(a.term) * 12)
    move(A, S0 - P0 * a.dp - P0 * a.buy_cost, price(s))
    move(B, S0, price(s))
    for k in range(1, n + 1):
        i = s + k
        if k > 1 and (k - 1) % int(a.fix * 12) == 0 and loan > 0:
            rate = c["rate"][i - 1]; pay = annuity(loan, rate, int(a.term) * 12 - (k - 1))
        inc, liv = then(a.income, i), then(a.living, i)
        p = 0.0
        if loan > 0:
            interest = loan * rate / 100 / 12
            p = min(pay, loan + interest); loan = loan + interest - p
            if loan < 1e-6: loan = 0.0
        value = P0 * c["hpi"][i] / c["hpi"][s]
        move(A, inc - liv - p - value * a.owner_cost / 12, price(i))
        move(B, inc - liv - R0 * c["rpi"][i] / c["rpi"][s], price(i))
    e = s + n
    VE = P0 * c["hpi"][e] / c["hpi"][s]
    wA = VE * (1 - a.sell_cost) - loan + A[0] * price(e) - A[1]
    wB = B[0] * price(e) - B[1]
    print(f"{c['name']}, {month(s)} to {month(e)}, invest in {a.asset}")
    print(f"Start: home {P0:,.2f}, rent {R0:,.2f}/month, savings {S0:,.2f}")
    print(f"Final amount A (buy):  {wA:,.2f} {c['cur']}")
    print(f"Final amount B (rent): {wB:,.2f} {c['cur']}")


if __name__ == "__main__":
    main()
