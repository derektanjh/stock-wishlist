# Daily holdings sync

A scheduled Claude task follows these steps every weekday morning (Malaysia time), after the US close. It reads
your positions from Moomoo and eToro through their Claude connectors, works out a plain call for each one with
`scripts/holdings_calls.py`, and saves `holdings.json`. The portal's **Today** card and the Telegram alert read
that file. Nothing here places, changes or cancels an order: only read tools are used.

## Steps

1. **Get the repository** at `derektanjh/stock-wishlist` with write access, cloned to a folder of your choice
   (called `REPO` below), on its `main` branch.
2. **Moomoo positions.** Call `account_authorized_trd_accs`, then `account_positions` for every account
   (use `account_id_str` as `acc_id`; it keeps every digit). Keep each position with `qty` > 0.
3. **eToro positions.** Call `get-my-portfolio-summary` with `includeLogos: false`, `includeOrders: false`,
   `includeCopiedTraders: false` (account `real`). Every holding in `holdings` is a position.
4. **Write `positions.json`** (outside the repository, e.g. in your scratch folder): a JSON list with one entry
   per position:
   - `sym`: Moomoo's code as it comes (`US.NVDA`, `BMS.5347`); for eToro, `US.` + symbol for stocks and ETFs,
     `CRYPTO.` + symbol for crypto (eToro's `market.symbol`; crypto has an instrumentId of 100000 or more)
   - `name`, `broker` (`Moomoo` or `eToro`), `qty`, `cost` (Moomoo `cost_price`, eToro `avgOpenRate`),
     `price` (Moomoo `nominal_price`, eToro `currentRate`), `ccy` (`USD` or `MYR`)
5. **Daily prices.** For every `sym` that isn't `CRYPTO.*`, call Moomoo's `quote_history_kline` with
   `symbol` = that sym, `end` = today, `num` = 260. A long answer is saved to a file and you are given its path:
   use that path. A short answer (a new listing) comes back inline: save it exactly as returned to a file named
   after the sym. If a symbol fails, leave it out; it is then marked HOLD with "no price history to check".
6. **Work out the calls:**
   `python3 REPO/scripts/holdings_calls.py positions.json SYM=FILE SYM=FILE ...`
   It writes `REPO/holdings.json` and prints one line per stock.
7. **Save:** in `REPO`, commit only `holdings.json` with the message `Update holdings`, then push to `main`
   (if the push is rejected, pull with rebase and push again, up to 3 times).
8. **Report** the printed lines in your final message. If Moomoo or eToro could not be reached, save nothing
   (a half list would hide stocks you still own) and say which one failed; yesterday's `holdings.json` stays.
