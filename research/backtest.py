"""Backtest the crowd-watch rule on any Binance USD-M perpetual.

    python3 research/backtest.py BTCUSDT
    python3 research/backtest.py BTCUSDT ETHUSDT SOLUSDT

On Windows, use `python` or `py` instead of `python3`.

Downloads the public archives from data.binance.vision into research/raw/<SYMBOL> on the first run
(a few thousand small files) and only the missing files afterwards. Standard library only.

Rule: at 00:00, 08:00 and 16:00 UTC, if the global long/short account ratio is in the top 5 % of its
last 365 days, go short; in the bottom 5 %, go long. Hold 72 hours, one position at a time.
Net of a 0.14 % round-trip cost and funding. Trades are split into a discovery period (before the
split date) and a hold-out period (from the split date). Also printed: nearby variants, the rule's
trades closed after 24 and 48 hours, the same trade taken without a signal, and the rule's risk.
With several symbols, a pooled summary follows.
"""
import argparse
import bisect
import csv
import io
import math
import os
import re
import sys
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

BASE = 'https://data.binance.vision/data/futures/um'
RAW_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'raw')
FIRST_DAY = datetime(2020, 9, 1, tzinfo=timezone.utc)  # first long/short ratio archive
COST = 0.0014
HOUR = 3600
DAY = 86400
WINDOW_D = 365
Q = 0.05

RULE = (8, 72)  # check every 8 hours, hold 72 hours
VARIANTS = (
    (8, 72, 'rule: every 8 h, hold 3 d'),
    (8, 48, 'every 8 h, hold 2 d'),
    (8, 24, 'every 8 h, hold 1 d'),
    (24, 72, 'daily check, hold 3 d'),
    (24, 24, 'daily check, hold 1 d'),
)
EARLY_H = (24, 48, 72)
PERIODS = ('discovery', 'hold-out')


def archive_urls(sym):
    now = datetime.now(timezone.utc)
    last_month = (now.replace(day=1) - timedelta(days=1)).strftime('%Y-%m')
    urls = []
    for year in range(FIRST_DAY.year, now.year + 1):
        for month in range(1, 13):
            ym = f'{year}-{month:02d}'
            if ym > last_month:
                break
            urls.append(f'{BASE}/monthly/klines/{sym}/1h/{sym}-1h-{ym}.zip')
            urls.append(f'{BASE}/monthly/fundingRate/{sym}/{sym}-fundingRate-{ym}.zip')
    day = FIRST_DAY
    while day < now - timedelta(days=2):
        urls.append(f'{BASE}/daily/metrics/{sym}/{sym}-metrics-{day:%Y-%m-%d}.zip')
        day += timedelta(days=1)
    return urls


def is_settled(name):
    """True if the file's period ended more than a week ago, so a missing file will not appear later."""
    m = re.search(r'(\d{4})-(\d{2})(?:-(\d{2}))?\.zip$', name)
    if not m:
        return False
    year, month, day = int(m[1]), int(m[2]), m[3]
    if day:
        end = datetime(year, month, int(day), tzinfo=timezone.utc) + timedelta(days=1)
    else:
        end = datetime(year + month // 12, month % 12 + 1, 1, tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - end > timedelta(days=7)


def fetch(url, folder):
    name = url.rsplit('/', 1)[1]
    target = os.path.join(folder, name)
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            data = r.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            # Not published: before the listing date, or not yet. Only the first is remembered.
            if is_settled(name):
                open(f'{target}.missing', 'w').close()
            return True
        print(f'{name}: HTTP {e.code}', file=sys.stderr)
        return False
    except OSError as e:
        print(f'{name}: {e}', file=sys.stderr)
        return False
    with open(f'{target}.tmp', 'wb') as f:
        f.write(data)
    os.replace(f'{target}.tmp', target)
    return True


def download(sym, folder):
    os.makedirs(folder, exist_ok=True)
    todo = []
    for url in archive_urls(sym):
        target = os.path.join(folder, url.rsplit('/', 1)[1])
        if not os.path.exists(target) and not os.path.exists(f'{target}.missing'):
            todo.append(url)
    if not todo:
        return 0
    print(f'Downloading {len(todo)} files into {folder}', file=sys.stderr)
    failed = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, ok in enumerate(pool.map(lambda u: fetch(u, folder), todo), 1):
            failed += not ok
            if i % 250 == 0:
                print(f'  {i} / {len(todo)}', file=sys.stderr)
    return failed


def rows(folder, kind):
    for name in sorted(os.listdir(folder)):
        if f'-{kind}-' not in name or not name.endswith('.zip'):
            continue
        try:
            with zipfile.ZipFile(os.path.join(folder, name)) as z:
                with z.open(z.namelist()[0]) as f:
                    for r in csv.reader(io.TextIOWrapper(f, 'utf-8')):
                        if r and r[0][:1].isdigit():
                            yield r
        except zipfile.BadZipFile:
            print(f'{name}: damaged, delete it to download again', file=sys.stderr)


def load(folder):
    close = {}  # close of the hour that ends at t
    for r in rows(folder, '1h'):
        close[int(r[0]) // 1000 + HOUR] = float(r[4])

    funding = sorted((int(r[0]) // 1000, float(r[2])) for r in rows(folder, 'fundingRate'))
    fund_t = [t for t, _ in funding]
    fund_v = [v for _, v in funding]

    ratio = {}
    for r in rows(folder, 'metrics'):
        if not r[0].endswith(':00:00') or not r[6]:
            continue
        try:
            t = datetime.strptime(r[0], '%Y-%m-%d %H:%M:%S').replace(tzinfo=timezone.utc)
            ratio[int(t.timestamp())] = float(r[6])
        except ValueError:
            pass
    return close, fund_t, fund_v, ratio


def checks(ratio, every_h):
    """Check times with enough history for the thresholds, and the thresholds at each."""
    times = sorted(ratio)
    values = [ratio[t] for t in times]
    for t in times:
        if t % (every_h * HOUR):
            continue
        a = bisect.bisect_left(times, t - WINDOW_D * DAY)
        b = bisect.bisect_left(times, t)
        if b - a < WINDOW_D * 24 // 3:
            continue
        window = sorted(values[a:b])
        yield t, window[int(len(window) * Q)], window[min(len(window) - 1, int(len(window) * (1 - Q)))]


def signals(ratio, every_h):
    out = []
    for t, lo, hi in checks(ratio, every_h):
        if ratio[t] >= hi:
            out.append((t, -1))
        elif ratio[t] <= lo:
            out.append((t, 1))
    return out


def net_result(data, t, side, hours):
    """Net result of a trade opened at t and closed after `hours`, or None without prices."""
    close, fund_t, fund_v = data
    exit_t = t + hours * HOUR
    if t not in close or exit_t not in close:
        return None
    gross = (close[exit_t] / close[t] - 1) * side
    paid = sum(fund_v[bisect.bisect_right(fund_t, t):bisect.bisect_right(fund_t, exit_t)]) * side
    return gross - paid - COST


def taken(sigs, hold_h, data):
    """Signals that become trades: one position at a time, each held for hold_h hours."""
    out = []
    busy_until = -1
    for t, side in sigs:
        if t <= busy_until or net_result(data, t, side, hold_h) is None:
            continue
        out.append((t, side))
        busy_until = t + hold_h * HOUR
    return out


def by_period(items, split):
    result = {p: [] for p in PERIODS}
    for t, value in items:
        result['discovery' if t < split else 'hold-out'].append(value)
    return result


def summary(trades):
    if not trades:
        return 'no trades'
    n = len(trades)
    mean = sum(trades) / n
    sd = math.sqrt(sum((x - mean) ** 2 for x in trades) / max(1, n - 1))
    t_stat = mean / (sd / math.sqrt(n)) if sd else 0
    wins = sum(x > 0 for x in trades) / n
    return f'n {n:4}  win {wins * 100:5.1f} %  avg {mean * 100:+6.2f} %  t {t_stat:+5.2f}  sum {sum(trades) * 100:+7.1f} %'


def risk(trades):
    """Worst trade, deepest fall of the running sum of trades, longest run of losing trades."""
    if not trades:
        return 'no trades'
    peak = total = drawdown = 0
    streak = longest = 0
    for x in trades:
        total += x
        peak = max(peak, total)
        drawdown = min(drawdown, total - peak)
        streak = streak + 1 if x <= 0 else 0
        longest = max(longest, streak)
    return f'worst trade {min(trades) * 100:+.1f} %, max drawdown {drawdown * 100:.1f} %, longest losing run {longest} trades'


def report(sym, split, split_label):
    folder = os.path.join(RAW_DIR, sym)
    failed = download(sym, folder)
    close, fund_t, fund_v, ratio = load(folder)
    if not ratio or not close:
        print(f'{sym}: no data. Check the symbol name.\n')
        return None
    data = (close, fund_t, fund_v)
    first = datetime.fromtimestamp(min(ratio), timezone.utc)
    print(f'{sym}: {len(close)} hourly prices, {len(ratio)} hourly ratios from {first:%Y-%m-%d}, hold-out from {split_label}')

    pooled = {}
    print('\nVariants (net per trade)')
    for every_h, hold_h, label in VARIANTS:
        trades = taken(signals(ratio, every_h), hold_h, data)
        r = by_period(((t, net_result(data, t, s, hold_h)) for t, s in trades), split)
        pooled[label] = r
        print(f'  {label:26} discovery  {summary(r["discovery"])}')
        print(f'  {"":26} hold-out   {summary(r["hold-out"])}')

    rule = taken(signals(ratio, RULE[0]), RULE[1], data)
    print('\nRule entries closed after 24 / 48 / 72 hours')
    for period in PERIODS:
        for hours in EARLY_H:
            r = by_period(((t, net_result(data, t, s, hours)) for t, s in rule), split)[period]
            r = [x for x in r if x is not None]
            print(f'  {period:9} {hours} h  {summary(r)}')

    print('\nNo signal: the same trade at every check where the rule could trade')
    times = [t for t, _, _ in checks(ratio, RULE[0])]
    sides = by_period(rule, split)
    for period in PERIODS:
        line = []
        for side, name in ((1, 'always long'), (-1, 'always short')):
            r = by_period(((t, net_result(data, t, side, RULE[1])) for t in times), split)[period]
            r = [x for x in r if x is not None]
            line.append(f'{name} {sum(r) / len(r) * 100:+.2f} %' if r else f'{name} -')
        s = sides[period]
        print(f'  {period:9} {line[0]}, {line[1]}; the rule took {s.count(1)} longs, {s.count(-1)} shorts')

    print('\nRisk of the rule, all periods (unleveraged, sum of trades)')
    print(f'  {risk([net_result(data, t, s, RULE[1]) for t, s in rule])}')

    if failed:
        print(f'\nWarning: {failed} files failed to download, so these results are incomplete. Run again to fetch them.')
    print()
    return pooled


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('symbols', nargs='*', default=['BTCUSDT'], help='Binance USD-M perpetual symbols, e.g. BTCUSDT ETHUSDT')
    parser.add_argument('--split', default='2024-07-01', help='first day of the hold-out period (default: 2024-07-01)')
    args = parser.parse_args()
    split = int(datetime.strptime(args.split, '%Y-%m-%d').replace(tzinfo=timezone.utc).timestamp())

    results = [r for r in (report(sym.upper(), split, args.split) for sym in args.symbols) if r]
    if len(results) < 2:
        return
    print(f'All {len(results)} symbols together (the symbols are correlated, so t is overstated)')
    for _, _, label in VARIANTS:
        for period in PERIODS:
            trades = [x for r in results for x in r[label][period]]
            print(f'  {label if period == "discovery" else "":26} {period:9}  {summary(trades)}')


if __name__ == '__main__':
    main()
