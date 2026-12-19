# Draw history

`numbers3.json` and `numbers4.json` are ordered by draw number and store each winning number as a string so leading zeroes remain intact.

- N3: imported from the supplied `NUMBERS3_ALL.csv` (draws 1–7106, through 2026/11/03), then completed with draw 7107 (`533`, 2026/11/04), checked against published results.
- N4: imported from the supplied `NUMBERS4_ALL.csv` (draws 1–7104, through 2026/10/30), then completed with draws 7105 (`0149`, 2026/11/02), 7106 (`5870`, 2026/11/03), and 7107 (`7541`, 2026/11/04), checked against published results.
- Scheduled updates read the latest table row from the MK-MODE N3/N4 result pages. They append only the immediately following draw and stop on an invalid row, a mismatch, or a round gap.
- `payouts3.json` and `payouts4.json` are generated from the full-history CSV linked by くじしるべ. Each payout row is accepted only when draw number, date, and winning number match the corresponding history JSON. If a draw identity conflicts, the round is retained but both payout values are stored as `null`; the discrepancy is recorded in the JSON `mismatches` array. This prevents a payout from being assigned to a different winning number. The source is a third-party aggregation, not an official Mizuho publication; verify against Mizuho for authoritative results. Blank or unverified award amounts are stored as null, not zero.
- Payout source: https://kujishirube.info/numbers3/csv/ and https://kujishirube.info/numbers4/csv/. The updater records retrieval time and source metadata in each JSON file.

The app displays statistics only from these history records. Generated numbers are entertainment and do not predict or guarantee future results.


