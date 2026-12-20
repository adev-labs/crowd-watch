# crowd-watch

A local dashboard that tracks one contrarian trading rule on Binance USDⓈ-M perpetual futures: when the share of accounts holding longs is at a one-year extreme, take the other side.

It downloads public Binance data, applies the rule three times a day, and shows the current reading, any open position, and every trade the rule would have made over the last year. It needs Node.js only: no dependencies, no exchange account, no API keys.

![An overview table of three coins above the detail view of ETH: an open long position with its exit timeline, the current ratio, one-year statistics and a chart of the ratio with signals](docs/screenshot.png)

> **Not financial advice.** crowd-watch shows how a simple rule behaved on historical data. It does not place orders, and past results do not predict future returns.

## Quick start

Requires [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/adev-labs/crowd-watch.git
cd crowd-watch
npm start
```

Open http://localhost:8787. Works on macOS, Windows and Linux. You can also double-click `start.command` on macOS or `start.cmd` on Windows, which starts the server and opens the browser.

The first start downloads two years of daily archives (about 740 small files per coin) and takes a few minutes; the page shows the progress. After that, data is cached in `data/` and only the new days are fetched. The server refreshes every 10 minutes while it runs.

## Configuration

Environment variables:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8787` | Port of the local server. |
| `COINS` | `BTCUSDT,ETHUSDT,SOLUSDT` | Comma-separated USDⓈ-M perpetual symbols. |

```bash
COINS=BTCUSDT,ETHUSDT,SOLUSDT,XRPUSDT PORT=9000 npm start
```

On Windows (PowerShell): `$env:COINS="BTCUSDT,XRPUSDT"; npm start`.

Coins outside the backtest are marked as not backtested on the page.

## The rule

1. Three times a day, at **00:00, 08:00 and 16:00 UTC**, read the global long/short **account** ratio of the coin's perpetual contract.
2. If the value is in the **highest 5 %** of the last 365 days (the crowd is heavily long), go **short**.
3. If it is in the **lowest 5 %** (the crowd is heavily short), go **long**.
4. Hold for **72 hours**, then close at market. There is no stop loss.
5. While a position is open, new signals for that coin are skipped.

Results are net of an assumed 0.14 % round-trip cost for fees and slippage, and of the funding paid or received during the hold.

The ratio counts accounts, not money: it shows how many traders lean one way, regardless of position size. When most accounts are positioned on one side, the price has tended to move the other way over the next few days.

## What the page shows

- **Overview**: one row per coin with the price, the current ratio, where it sits in the last year, the open position and the average result per trade. Click a row (or use the arrow keys) to open the coin.
- **Position**: the open trade with its result after costs and funding, and a timeline to the exit with the 24 h and 48 h marks. Without a position, the values that would open one at the next check.
- **Ratio now**: the current value and its percentile among the last 365 days, with the long and short zones.
- **Last 365 days**: trades, winners and average results of the rule, and of the same trades closed after 24 and 48 hours.
- **Chart**: the ratio at every check with the long and short zones and the signals, over 3 months, 6 months or a year. Hover for details.
- **Signals**: every trade the rule would have made over the last 365 days, with results at 24, 48 and 72 hours. These are simulated by replaying the rule over the archived data, not records of real trades.

## Backtest

`research/backtest.py` checks the rule on any symbol against the full Binance archive (the long/short ratio is available from September 2020). It needs Python 3.8 or newer and uses the standard library only.

```bash
python3 research/backtest.py BTCUSDT ETHUSDT SOLUSDT
python3 research/backtest.py XRPUSDT --split 2025-01-01
```

On Windows, use `python` or `py` instead of `python3`.

The first run downloads the archives into `research/raw/<SYMBOL>`. Trades are split into a discovery period and a hold-out period (from 2024-07-01 by default). For each symbol the script prints the rule and nearby variants, the same trades closed after 24 and 48 hours, the same trade taken without a signal, and the rule's worst trade and drawdown. With several symbols, a pooled summary follows.

Average net result per trade with the default settings:

| Coin | Discovery (to 2024-06) | Hold-out (2024-07 to 2026-11) |
|---|---|---|
| BTC | +1.38 % (t 2.5) | +0.99 % (t 1.7) |
| ETH | +1.12 % (t 1.6) | +1.72 % (t 1.9) |
| SOL | +3.54 % (t 2.6) | +1.14 % (t 1.3) |

Holding long or short at every check without a signal returns between −0.9 % and +0.6 % per trade over the same periods, and the rule trades both sides, so the result is mostly not the market's overall drift.

The full results, the comparison with no signal, early exits, nearby variants, risk and the method are in [research/RESULTS.md](research/RESULTS.md).

Limitations:

- The edge is thin compared with the risk. About 54 % of trades win, single trades lost up to 17 %, and the running sum of trades fell by 22–33 % at its worst, without leverage.
- Each coin on its own is close to the edge of statistical significance (t between 1.3 and 2.6), with 46 to 116 trades per period.
- The 8-hour check interval was chosen after looking at BTC results, so BTC is not a clean out-of-sample test. Coins that were not used to design the rule are the fairer check.
- The three coins are strongly correlated, so the results are not three independent confirmations.
- Fills are assumed at the hourly close at the check time. Real fills, fees and funding depend on the account and the moment.

## Privacy

crowd-watch only reads public market data from `data.binance.vision` and `fapi.binance.com`. The server listens on `127.0.0.1` and rejects requests for other host names. Nothing is sent anywhere else, and nothing is stored outside the project folder.

## Project layout

```
server.mjs              data download, the rule and the local HTTP server
index.html              the dashboard (plain HTML, CSS and JavaScript)
research/backtest.py    historical test of the rule
research/RESULTS.md     backtest results, method and caveats
start.command           macOS launcher
start.cmd               Windows launcher
docs/                   screenshot for this README
data/                   cached market data (created on first start, not committed)
research/raw/           backtest archives (created by backtest.py, not committed)
```

## License

[MIT](LICENSE)
