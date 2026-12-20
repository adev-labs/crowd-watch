# Backtest results

Results of `research/backtest.py` on BTCUSDT, ETHUSDT and SOLUSDT perpetuals. Run on 2026-12-20 with the archives available on that date (prices and funding through November 2026).

```bash
python3 research/backtest.py BTCUSDT ETHUSDT SOLUSDT
```

Later runs include newer data, so their numbers will drift from the tables below.

## Summary

- The rule was positive in all six coin-period combinations, including the hold-out period that was not used to design it: on average **+1.32 % per trade over 179 hold-out trades**.
- Holding one side without a signal earns far less (at most +0.6 % per trade), and the rule trades both sides, so the result is mostly not the market's overall drift.
- The edge is thin compared with the risk: about 54 % of trades win, single trades lost up to 17 %, and the running sum of trades fell by 22–33 % at its worst.
- Each coin on its own is close to the limit of statistical significance.

## Method

- **Data**: Binance public archives (`data.binance.vision`): hourly klines, funding rates, and the global long/short account ratio, which is available from September 2020 for BTC and from December 2021 for ETH and SOL.
- **Signal**: at each check time, the ratio is compared with the 5th and 95th percentiles of its hourly values over the previous 365 days. Only data before the check time is used, so there is no look-ahead. A check needs at least a third of the window to be present.
- **Trade**: entry at the close of the hour that ends at the check time, exit at the close 72 hours later. One position per coin at a time.
- **Costs**: an assumed 0.14 % per round trip for fees and slippage, plus the actual funding paid or received over the hold.
- **Periods**: discovery is everything before 2024-07-01, hold-out is 2024-07-01 onwards. The rule was designed on discovery data.
- **Statistics**: "avg" is the mean net result per trade, t is the mean divided by its standard error, "sum" adds up per-trade results without compounding or leverage.

## The rule: check every 8 hours, hold 3 days

| Coin | Period | Trades | Winners | Avg per trade | t | Sum |
|---|---|---:|---:|---:|---:|---:|
| BTC | discovery (2020-09 – 2024-06) | 116 | 54.3 % | +1.38 % | 2.47 | +159.7 % |
| BTC | hold-out (2024-07 – 2026-11) | 63 | 55.6 % | +0.99 % | 1.69 | +62.4 % |
| ETH | discovery (2021-12 – 2024-06) | 76 | 51.3 % | +1.12 % | 1.56 | +85.1 % |
| ETH | hold-out (2024-07 – 2026-11) | 70 | 55.7 % | +1.72 % | 1.94 | +120.5 % |
| SOL | discovery (2021-12 – 2024-06) | 64 | 59.4 % | +3.54 % | 2.57 | +226.6 % |
| SOL | hold-out (2024-07 – 2026-11) | 46 | 47.8 % | +1.14 % | 1.32 | +52.5 % |
| All three | discovery | 256 | 54.7 % | +1.84 % | 3.84 | |
| All three | hold-out | 179 | 53.6 % | +1.32 % | 2.86 | |

The three coins move together, so the pooled t-values overstate the evidence.

## Comparison with no signal

The same trade (enter at every 8-hour check where the rule could trade, hold 72 hours, same costs and funding) taken unconditionally, against the rule:

| Coin | Period | Always long | Always short | The rule | Rule trades long / short |
|---|---|---:|---:|---:|---:|
| BTC | discovery | +0.11 % | −0.39 % | +1.38 % | 62 / 54 |
| BTC | hold-out | −0.12 % | −0.16 % | +0.99 % | 28 / 35 |
| ETH | discovery | +0.03 % | −0.31 % | +1.12 % | 24 / 52 |
| ETH | hold-out | −0.24 % | −0.04 % | +1.72 % | 33 / 37 |
| SOL | discovery | +0.59 % | −0.87 % | +3.54 % | 39 / 25 |
| SOL | hold-out | −0.18 % | −0.10 % | +1.14 % | 18 / 28 |

In five of the six cases, holding either side without a signal loses or roughly breaks even after costs, while the rule earns about +1 % or more per trade. The exception is SOL in the discovery period: simply holding long earned +0.59 % per trade, and the rule was long in 39 of its 64 trades, so part of its +3.54 % comes from that drift.

## Closing the same trades after 24 or 48 hours

The rule's entries, closed earlier. Average net result per trade:

| Coin | Period | 24 h | 48 h | 72 h (rule) |
|---|---|---:|---:|---:|
| BTC | discovery | +0.98 % | +1.14 % | +1.38 % |
| BTC | hold-out | +0.47 % | +1.05 % | +0.99 % |
| ETH | discovery | +0.35 % | +0.43 % | +1.12 % |
| ETH | hold-out | +0.46 % | +1.70 % | +1.72 % |
| SOL | discovery | +2.81 % | +2.57 % | +3.54 % |
| SOL | hold-out | +0.20 % | +1.16 % | +1.14 % |

A 24-hour exit is clearly worse. In the hold-out period, 48 and 72 hours are about equal; in the discovery period, the third day added a lot on every coin. The 72-hour hold stays the rule: switching to 48 hours because of the hold-out numbers would use the hold-out period to tune the rule, and it would no longer be an independent test.

## Variants

Each variant is traded on its own (one position at a time with its own hold). Average net result per trade, discovery / hold-out:

| Check | Hold | BTC | ETH | SOL | All three |
|---|---|---|---|---|---|
| every 8 h | 3 days (rule) | +1.38 / +0.99 % | +1.12 / +1.72 % | +3.54 / +1.14 % | +1.84 / +1.32 % |
| every 8 h | 2 days | +1.01 / +1.15 % | +0.73 / +1.59 % | +2.26 / +0.52 % | +1.24 / +1.15 % |
| every 8 h | 1 day | +1.00 / +0.61 % | +0.34 / +0.63 % | +1.83 / +0.32 % | +1.00 / +0.55 % |
| daily | 3 days | +1.08 / +1.14 % | +0.72 / +0.89 % | +3.31 / +0.11 % | +1.49 / +0.77 % |
| daily | 1 day | +0.64 / +0.64 % | −0.08 / +0.53 % | +1.43 / −0.80 % | +0.59 / +0.21 % |

Nearby settings are mostly positive as well, so the result does not depend on one exact parameter choice. Longer holds and the 8-hour check do best.

## Risk

The rule over all periods, unleveraged, as a running sum of trades:

| Coin | Worst trade | Max drawdown | Longest losing run |
|---|---:|---:|---:|
| BTC | −16.8 % | −22.3 % | 5 trades |
| ETH | −11.4 % | −28.3 % | 6 trades |
| SOL | −15.9 % | −33.4 % | 7 trades |

There is no stop loss, and nearly half of the trades lose. Runs of five to seven losing trades in a row and drawdowns of 22–33 % are part of the rule's normal behaviour. Leverage multiplies these numbers.

## Caveats

- **Significance**: no single coin and period reaches a strong t-value on its own. The case rests on six positive results out of six, not on any one of them.
- **Selection**: the 8-hour check was chosen after the BTC results were seen, so BTC is not a clean out-of-sample test. Coins that took no part in the design are the fairer check (`python3 research/backtest.py XRPUSDT`).
- **Correlation**: BTC, ETH and SOL move together, so the three coins are not independent confirmations.
- **Execution**: fills at the hourly close and a flat 0.14 % cost are simplifications. Real fees, slippage and funding depend on the account and the moment.
- **Multiple testing**: other ideas were tested on the same data before this rule and rejected (below). The more ideas are tried, the more likely one of them looks good by chance.

## Also tested and rejected

These ideas were tested on the same data and did not survive costs or the hold-out period. Their code is not part of this repository.

- Entries on agreement across timeframes, order-book imbalance and walls, open interest, liquidations, price levels and fair-value gaps.
- Trend following: channel breakouts, 30-day momentum, 4-hour EMA.
- Extreme funding rates, open interest against price, reversals after liquidation cascades.

One related finding held up: the price range and the liquidation volume of the last 30 minutes predict how large the next move will be, but not its direction.
