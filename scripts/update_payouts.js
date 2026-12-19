const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const games = [
  {
    size: 3,
    csvUrl: null,
    pageUrl: 'https://kujishirube.info/numbers3/csv/',
  },
  {
    size: 4,
    csvUrl: null,
    pageUrl: 'https://kujishirube.info/numbers4/csv/',
  },
];

function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted field');
  return rows;
}

function headerIndex(headers, name) {
  const wanted = name.replace(/\s/g, '');
  const index = headers.findIndex((value) => value.replace(/^\uFEFF/, '').replace(/\s/g, '') === wanted);
  if (index < 0) throw new Error('CSV is missing required column: ' + name);
  return index;
}

function parseMoney(value, label, round) {
  const raw = String(value ?? '').trim();
  if (raw === '' || raw === '申込不可' || raw === '-' || raw === '—') return null;
  const normalized = raw.replace(/[,\s円￥¥]/g, '');
  if (!/^\d+$/.test(normalized)) {
    throw new Error('Invalid ' + label + ' payout at round ' + round + ': ' + raw);
  }
  const amount = Number(normalized);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error('Out-of-range ' + label + ' payout at round ' + round);
  }
  return amount;
}

async function buildGame({ size, csvUrl, pageUrl }) {
  const pageResponse = await fetch(pageUrl, {
    headers: { 'User-Agent': 'NUMBER-STUDIO payout-data updater' },
    signal: AbortSignal.timeout(30000),
  });
  if (!pageResponse.ok) throw new Error('N' + size + ': source page failed with HTTP ' + pageResponse.status);
  const pageHtml = await pageResponse.text();
  const links = [...pageHtml.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  const csvLink = links.find(([, , label]) => /全回.{0,20}CSV|CSV.{0,20}全回|全回のCSV/i.test(label.replace(/<[^>]*>/g, ' ')));
  if (!csvLink) throw new Error('N' + size + ': could not locate the full-history CSV link on the source page');
  const resolvedCsvUrl = new URL(csvLink[1].replace(/&amp;/g, '&'), pageUrl).toString();
  const response = await fetch(resolvedCsvUrl, {
    headers: { 'User-Agent': 'NUMBER-STUDIO payout-data updater' },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new Error('N' + size + ': CSV download failed with HTTP ' + response.status);
  }

  const rows = parseCsv(await response.text());
  if (rows.length < 2) throw new Error('N' + size + ': CSV is empty');
  const headers = rows[0].map((value) => value.trim());
  const columns = {
    round: headerIndex(headers, '回号'),
    date: headerIndex(headers, '抽選日'),
    number: headerIndex(headers, '当選番号'),
    straight: headerIndex(headers, 'ストレート 当選金'),
    box: headerIndex(headers, 'ボックス 当選金'),
  };

  const historyPath = path.join(root, 'data', 'numbers' + size + '.json');
  const history = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
  if (!Array.isArray(history) || history.length === 0) {
    throw new Error('N' + size + ': existing draw history is empty');
  }

  const csvByRound = new Map();
  const mismatches = [];
  const seen = new Set();
  for (const cells of rows.slice(1)) {
    const round = String(cells[columns.round] ?? '').trim();
    if (!/^\\d+$/.test(round)) throw new Error('N' + size + ': invalid draw number in payout CSV');
    if (seen.has(round)) throw new Error('N' + size + ': duplicate draw number ' + round + ' in payout CSV');
    seen.add(round);
    csvByRound.set(round, cells);
  }

  const maxCsvRound = Math.max(...[...csvByRound.keys()].map(Number));
  if (!csvByRound.has('1')) throw new Error('N' + size + ': payout CSV does not start at round 1');
  for (let round = 1; round <= maxCsvRound; round += 1) {
    if (!csvByRound.has(String(round))) {
      throw new Error('N' + size + ': payout CSV has a gap at round ' + round);
    }
  }

  const records = [];
  const historyRounds = new Set();
  const unavailableRounds = [];
  for (const expected of history) {
    const round = String(expected.round);
    if (!/^\\d+$/.test(round) || historyRounds.has(round)) {
      throw new Error('N' + size + ': invalid or duplicate history round ' + round);
    }
    historyRounds.add(round);
    const cells = csvByRound.get(round);

    // The payout provider can lag behind the draw-history provider. Keep newer
    // history rounds, but do not invent payout values until the CSV publishes them.
    if (!cells) {
      if (Number(round) <= maxCsvRound) {
        throw new Error('N' + size + ': payout CSV is missing historical round ' + round);
      }
      unavailableRounds.push(round);
      records.push({ round, straight: null, box: null });
      continue;
    }

    const drawDate = String(cells[columns.date] ?? '').trim().replace(/-/g, '/');
    const winningNumber = String(cells[columns.number] ?? '').trim().padStart(size, '0');
    const expectedDate = String(expected.date).replace(/-/g, '/');
    const expectedNumber = String(expected.number).padStart(size, '0');
    const matchesHistory = drawDate === expectedDate && winningNumber === expectedNumber;

    if (!matchesHistory) {
      mismatches.push({
        round,
        csvDate: drawDate,
        csvNumber: winningNumber,
        historyDate: expectedDate,
        historyNumber: expectedNumber,
      });
      records.push({ round, straight: null, box: null });
      continue;
    }

    records.push({
      round,
      straight: parseMoney(cells[columns.straight], 'straight', round),
      box: parseMoney(cells[columns.box], 'box', round),
    });
  }

  if (historyRounds.size !== history.length || records.length !== history.length) {
    throw new Error('N' + size + ': failed to create one payout record for every history round');
  }
  records.sort((a, b) => Number(a.round) - Number(b.round));
  for (let i = 0; i < records.length; i += 1) {
    if (Number(records[i].round) !== i + 1) {
      throw new Error('N' + size + ': app history has a gap at round ' + (i + 1));
    }
  }

  return {
    source: 'くじしるべ（みずほ銀行公表情報をもとにした第三者集計）',
    sourceUrl: pageUrl,
    retrievedAt: new Date().toISOString(),
    crossCheck: 'Payouts are accepted only when draw number, date, and winning number match data/numbers' + size + '.json. Mismatched rounds are retained with null payouts.',
    mismatches,
    unavailableRounds,
    records,
  };
}

(async () => {
  // Build both datasets before writing either file, so a failed game cannot leave a half-updated pair.
  const results = await Promise.all(games.map(buildGame));
  for (let i = 0; i < games.length; i += 1) {
    const size = games[i].size;
    const outputPath = path.join(root, 'data', 'payouts' + size + '.json');
    fs.writeFileSync(outputPath, JSON.stringify(results[i], null, 2) + '\n', 'utf8');
    console.log('N' + size + ': validated and saved ' + results[i].records.length + ' payout records');
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
