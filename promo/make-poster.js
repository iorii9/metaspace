const fs = require('fs');
const path = require('path');
const { chromium } = require('/home/iurii/tools/playwright-global/node_modules/playwright');

const ROOT = '/home/iurii/metaspace';
const avatar = fs.readFileSync(path.join(ROOT, 'app/assets/avatar.webp')).toString('base64');
const dataUri = 'data:image/webp;base64,' + avatar;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  :root { --gold:#FFC94D; --ink:#efe9da; --bg:#05050f; }
  * { box-sizing:border-box; }
  html,body { margin:0; padding:0; width:1080px; height:1350px; background:var(--bg); overflow:hidden; }
  body { font-family:"Lato", "Segoe UI", Arial, sans-serif; color:var(--ink); }
  .poster { position:relative; width:1080px; height:1350px; overflow:hidden;
    background: radial-gradient(120% 85% at 50% 28%, #151235 0%, #0a091b 48%, #05050f 100%); }
  #sky { position:absolute; inset:0; z-index:1; display:block; width:1080px; height:1350px; }
  .nebula { position:absolute; inset:-10%; z-index:0; filter:blur(24px);
    background:
      radial-gradient(44% 30% at 50% 30%, rgba(86,54,224,.25), transparent 70%),
      radial-gradient(32% 28% at 16% 82%, rgba(48,103,235,.12), transparent 72%),
      radial-gradient(34% 30% at 86% 78%, rgba(255,201,77,.055), transparent 72%); }
  .shade { position:absolute; inset:0; z-index:2; pointer-events:none;
    background: linear-gradient(180deg, transparent 0%, transparent 45%, rgba(5,5,15,.58) 67%, rgba(5,5,15,.88) 86%, rgba(5,5,15,.96) 100%); }
  .vignette { position:absolute; inset:0; z-index:3; pointer-events:none;
    background: radial-gradient(ellipse at 50% 36%, transparent 34%, rgba(0,0,0,.46) 100%); }
  .bar { position:absolute; top:42px; left:56px; right:56px; z-index:6; display:flex; align-items:center; justify-content:space-between; }
  .brand { display:flex; align-items:center; gap:15px; }
  .brand img { width:56px; height:56px; border-radius:50%; object-fit:cover; border:1px solid rgba(255,255,255,.23); box-shadow:0 0 26px rgba(160,100,255,.35); }
  .brand span { font-size:21px; font-weight:900; letter-spacing:.32em; color:rgba(247,242,231,.82); }
  .badge { border:1px solid rgba(255,201,77,.55); border-radius:999px; padding:11px 20px 10px; color:var(--gold); font-size:17px; font-weight:700; letter-spacing:.25em; background:rgba(255,201,77,.055); }
  .hero { position:absolute; top:124px; left:50%; width:600px; height:600px; transform:translateX(-50%); z-index:5; }
  .hero .aura { position:absolute; inset:-78px; z-index:0; border-radius:50%; filter:blur(28px); background:radial-gradient(circle, rgba(255,201,77,.16) 0%, rgba(112,78,255,.16) 38%, transparent 70%); }
  .hero .orbit { position:absolute; inset:-22px; z-index:1; border:1px solid rgba(255,201,77,.15); border-radius:50%; }
  .hero .emblem { position:relative; z-index:2; width:600px; height:600px; object-fit:contain; mix-blend-mode:screen; filter:saturate(.92) contrast(1.04) brightness(1.03); opacity:.98; clip-path:circle(49.2% at 50% 50%); -webkit-clip-path:circle(49.2% at 50% 50%); }
  .star { position:absolute; z-index:4; border-radius:50%; display:block; }
  .star.white { left:10px; top:255px; width:9px; height:9px; background:#fff; box-shadow:0 0 16px 4px rgba(255,255,255,.9), 0 0 42px 12px rgba(180,200,255,.28); }
  .star.gold { right:20px; top:164px; width:12px; height:12px; background:var(--gold); box-shadow:0 0 20px 5px rgba(255,201,77,.88), 0 0 48px 15px rgba(255,180,50,.3); }
  .star.white.small { left:34px; top:490px; width:5px; height:5px; opacity:.8; }
  .copy { position:absolute; top:748px; left:0; right:0; z-index:6; text-align:center; }
  .kicker { font-size:21px; line-height:1.2; font-weight:700; letter-spacing:.40em; color:var(--gold); opacity:.96; }
  h1 { margin:24px 0 0; font-size:108px; line-height:.92; font-weight:900; letter-spacing:-.035em; color:#f8f3e8; text-shadow:0 0 40px rgba(255,255,255,.16), 0 0 130px rgba(140,90,255,.25); }
  h1 span { color:var(--gold); text-shadow:0 0 34px rgba(255,201,77,.28), 0 0 90px rgba(255,160,40,.18); }
  .sub { margin:22px 0 0; font-size:31px; line-height:1.35; color:rgba(239,233,218,.77); letter-spacing:.005em; }
  .features { margin-top:46px; display:flex; align-items:stretch; justify-content:center; }
  .feature { min-width:250px; padding:0 34px; border-left:1px solid rgba(255,255,255,.14); }
  .feature:first-child { border-left:0; }
  .feature b { display:block; font-size:29px; line-height:1.1; font-weight:900; color:var(--gold); letter-spacing:.008em; }
  .feature span { display:block; margin-top:9px; font-size:14px; line-height:1.2; font-weight:700; letter-spacing:.21em; color:rgba(239,233,218,.53); }
  .foot { margin-top:42px; display:flex; flex-direction:column; align-items:center; gap:15px; }
  .starsline { font-size:14px; line-height:1.2; font-weight:700; letter-spacing:.23em; color:rgba(239,233,218,.43); }
  .open { display:inline-flex; align-items:center; gap:14px; font-size:20px; line-height:1.2; font-weight:700; letter-spacing:.31em; color:var(--gold); }
  .open::before, .open::after { content:""; display:block; width:72px; height:1px; background:linear-gradient(90deg, transparent, rgba(255,201,77,.68)); }
  .open::after { transform:scaleX(-1); }
</style>
</head>
<body>
<div class="poster">
  <canvas id="sky" width="1080" height="1350"></canvas>
  <div class="nebula"></div>
  <div class="shade"></div>
  <div class="vignette"></div>
  <div class="bar">
    <div class="brand"><img src="${dataUri}" alt=""><span>METASPACE</span></div>
    <div class="badge">THE TON SITE</div>
  </div>
  <div class="hero">
    <div class="aura"></div>
    <div class="orbit"></div>
    <img class="emblem" src="${dataUri}" alt="Metaspace emblem">
    <span class="star white"></span>
    <span class="star gold"></span>
    <span class="star white small"></span>
  </div>
  <div class="copy">
    <div class="kicker">A STARRY VOICE ROOM</div>
    <h1>METASPACE<span>.TON</span></h1>
    <p class="sub">One address. One room. Inside Telegram.</p>
    <div class="features">
      <div class="feature"><b>1,000 Æ</b><span>HOLDER GATE</span></div>
      <div class="feature"><b>FREE</b><span>ROOM CHAT</span></div>
      <div class="feature"><b>1 Æ/MIN</b><span>VOICE</span></div>
    </div>
    <div class="foot">
      <span class="starsline">WHITE STARS LISTEN · GOLD STARS SPEAK</span>
      <span class="open">OPEN IN TELEGRAM</span>
    </div>
  </div>
</div>
<script>
(() => {
  const canvas = document.getElementById('sky');
  const ctx = canvas.getContext('2d');
  let seed = 0x9e3779b9;
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return ((seed >>> 0) / 4294967296); };
  function glowStar(x, y, r, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 7);
    g.addColorStop(0, color);
    g.addColorStop(.16, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r * 7, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }
  for (let i = 0; i < 310; i++) {
    const x = rnd() * 1080, y = rnd() * 1350;
    const r = .35 + Math.pow(rnd(), 2.2) * 1.45;
    const a = .18 + rnd() * .65;
    const tint = rnd();
    const color = tint > .86 ? 'rgba(255,205,110,' + a + ')' : tint > .72 ? 'rgba(180,198,255,' + a + ')' : 'rgba(255,255,255,' + a + ')';
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    if (r > 1.25) glowStar(x, y, r, color, .18);
  }
  // a few deliberate bright stars around the emblem
  glowStar(834, 352, 2.1, 'rgba(255,255,255,.95)', .55);
  glowStar(174, 510, 1.7, 'rgba(255,201,77,.95)', .5);
})();
</script>
</body>
</html>`;

const htmlPath = path.join(ROOT, 'promo/metaspace-ton-site.html');
fs.writeFileSync(htmlPath, html, 'utf8');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1 });
  await page.goto('file://' + htmlPath, { waitUntil: 'load' });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images).map(img => img.decode().catch(() => {})));
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(ROOT, 'promo/metaspace-ton-site.png') });
  console.log('poster saved', path.join(ROOT, 'promo/metaspace-ton-site.png'));
  await browser.close();
})().catch(err => { console.error(err); process.exit(1); });
