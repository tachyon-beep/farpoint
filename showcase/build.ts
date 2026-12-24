/** Makes the pages in docs/flights from the logs in showcase/flights. Run with: npm run showcase */
import { readFileSync, writeFileSync } from 'node:fs';
import type { Recording } from '../src/server/contract.ts';
import { page, record } from '../src/server/recording.ts';

interface Flight {
  file: string;
  by: string;
  score: number;
  title: string;
  blurb: string;
  run: string;
  moments: Recording['moments'];
}
const list = JSON.parse(readFileSync(new URL('flights.json', import.meta.url), 'utf8')) as Flight[];
for (const f of list) {
  const { recording, result } = record(new URL(`flights/${f.file}.jsonl`, import.meta.url).pathname, f.by, f.moments);
  if (!result.match) throw new Error(`${f.file} differs from its log at call ${result.divergedAt}.`);
  const score = result.session.report().score;
  if (score !== f.score) throw new Error(`${f.file} scores ${score}, but flights.json says ${f.score}.`);
  const html = page(recording);
  writeFileSync(new URL(`../docs/flights/${f.file}.html`, import.meta.url), html);
  console.log(`${f.file}: ${result.calls} calls verified, score ${score}, ${(html.length / 1e6).toFixed(1)} MB`);
}

const card = (
  f: Flight,
): string => `<a href="flights/${f.file}.html"><img src="media/${f.file}.webp" alt="" width="720" height="405" loading="lazy" />
        <h2>${f.title}</h2>
        <p>${f.blurb}</p>
        <p class="by">Flown by ${f.by}, ${f.score} of 100 points (${f.run})</p></a>`;
writeFileSync(
  new URL('../docs/index.html', import.meta.url),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Farpoint: flights by language models</title>
    <link rel="icon" href="data:," />
    <style>
      :root { color-scheme: dark; }
      body { margin: 0 auto; max-width: 1180px; padding: 40px 20px 64px; background: #0a0e13; color: #dbe4ec; font: 16px/1.5 ui-sans-serif, system-ui, 'Segoe UI', Roboto, sans-serif; }
      h1 { margin: 0; font-size: 34px; }
      header p { max-width: 68ch; color: #b4c1cd; }
      main { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 22px; margin-top: 28px; }
      main a { display: block; border: 1px solid #243140; border-radius: 6px; overflow: hidden; background: #10161d; color: inherit; text-decoration: none; }
      main a:hover, main a:focus-visible { border-color: #4fc3f7; outline: none; }
      img { display: block; width: 100%; height: auto; }
      h2 { margin: 14px 16px 0; font-size: 18px; }
      main p { margin: 6px 16px 0; color: #b4c1cd; font-size: 15px; }
      main .by { margin-bottom: 16px; color: #7f909f; font-size: 14px; }
    </style>
  </head>
  <body>
    <header>
      <h1>Farpoint</h1>
      <p>Six real flights by language models in the Farpoint simulator, taken from the benchmark. Each page holds the whole flight in 3D: play it, scrub through it, look around, and read what the model did. Every one was flown again from its log and matched it call for call.</p>
    </header>
    <main>
      ${list.map(card).join('\n      ')}
    </main>
  </body>
</html>
`,
);
