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
      radial-gradient(34% 30% at 86% 78%, rgba(255,201,77,.06), transparent 72%); }
  .shade { position:absolute; inset:0; z-index:2; pointer-events:none;
    background: linear-gradient(180deg, transparent 0%, transparent 42%, rgba(5,5,15,.55) 62%, rgba(5,5,15,.88) 84%, rgba(5,5,15,.97) 100%); }
  .vignette { position:absolute; inset:0; z-index:3; pointer-events:none;
    background: radial-gradient(ellipse at 50% 34%, transparent 34%, rgba(0,0,0,.46) 100%); }
  .bar { position:absolute; top:42px; left:56px; right:56px; z-index:6; display:flex; align-items:center; justify-content:space-between; }
  .brand { display:flex; align-items:center; gap:15px; }
  .brand img { width:56px; height:56px; border-radius:50%; object-fit:cover; border:1px solid rgba(255,255,255,.23); box-shadow:0 0 26px rgba(160,100,255,.35); }
  .brand span { font-size:21px; font-weight:900; letter-spacing:.32em; color:rgba(247,242,231,.82); }
  .badge { border:1px solid rgba(255,201,77,.55); border-radius:999px; padding:11px 20px 10px; color:var(--gold); font-size:16px; font-weight:700; letter-spacing:.24em; background:rgba(255,201,77,.055); }
  .hero { position:absolute; top:122px; left:50%; width:640px; height:610px; transform:translateX(-50%); z-index:5; }
  .hero .aura { position:absolute; left:50%; top:44%; width:560px; height:560px; transform:translate(-50%,-50%); z-index:0; border-radius:50%; filter:blur(30px);
    background:radial-gradient(circle, rgba(255,201,77,.20) 0%, rgba(112,78,255,.16) 36%, transparent 70%); }
  .hero .orbit { position:absolute; left:50%; top:44%; border-radius:50%; border:1px solid rgba(255,201,77,.16); transform:translate(-50%,-50%); }
  .hero .orbit.o1 { width:470px; height:470px; }
  .hero .orbit.o2 { width:600px; height:600px; border-color:rgba(255,255,255,.07); }
  .star-core { position:absolute; left:50%; top:44%; width:330px; height:330px; transform:translate(-50%,-50%); z-index:2;
    background:
      radial-gradient(circle at 50% 42%, #fffdf4 0%, #ffe9a8 16%, #ffc94d 40%, #d9952c 62%, #7a4a12 78%, transparent 80%);
    clip-path: polygon(50% 0%, 61% 39%, 100% 50%, 61% 61%, 50% 100%, 39% 61%, 0% 50%, 39% 39%);
    filter: drop-shadow(0 0 46px rgba(255,201,77,.55)) drop-shadow(0 0 120px rgba(255,160,40,.28)); }
  .star-core::after { content:""; position:absolute; inset:0; background:radial-gradient(circle at 50% 44%, rgba(255,255,255,.95) 0%, rgba(255,255,255,.35) 10%, transparent 26%);
    clip-path: polygon(50% 0%, 61% 39%, 100% 50%, 61% 61%, 50% 100%, 39% 61%, 0% 50%, 39% 39%); }
  .star { position:absolute; z-index:4; border-radius:50%; display:block; }
  .star.white { background:#fff; box-shadow:0 0 16px 4px rgba(255,255,255,.9), 0 0 42px 12px rgba(180,200,255,.28); }
  .star.gold { background:var(--gold); box-shadow:0 0 20px 5px rgba(255,201,77,.88), 0 0 48px 15px rgba(255,180,50,.3); }
  .s1 { left:52px; top:208px; width:9px; height:9px; }
  .s2 { right:44px; top:150px; width:12px; height:12px; }
  .s3 { right:96px; top:388px; width:6px; height:6px; opacity:.85; }
  .s4 { left:108px; top:420px; width:5px; height:5px; opacity:.75; }
  .domain { position:absolute; left:50%; top:506px; transform:translateX(-50%); z-index:5;
    display:inline-flex; align-items:center; gap:12px; padding:13px 30px 12px 24px; border-radius:999px;
    border:1px solid rgba(255,201,77,.5); background:rgba(8,8,22,.72); box-shadow:0 0 34px rgba(255,201,77,.12);
    font-size:26px; font-weight:700; letter-spacing:.06em; color:#f6f1e4; white-space:nowrap; }
  .domain i { width:9px; height:9px; border-radius:50%; background:var(--gold); box-shadow:0 0 14px 3px rgba(255,201,77,.8); }
  .copy { position:absolute; top:752px; left:0; right:0; z-index:6; text-align:center; }
  .kicker { font-size:20px; line-height:1.2; font-weight:700; letter-spacing:.40em; color:var(--gold); opacity:.96; }
  h1 { margin:22px 0 0; font-size:104px; line-height:.93; font-weight:900; letter-spacing:-.035em; color:#f8f3e8; text-shadow:0 0 40px rgba(255,255,255,.16), 0 0 130px rgba(140,90,255,.25); }
  h1 span { color:var(--gold); text-shadow:0 0 34px rgba(255,201,77,.28), 0 0 90px rgba(255,160,40,.18); }
  .sub { margin:20px auto 0; max-width:860px; font-size:28px; line-height:1.36; color:rgba(239,233,218,.78); letter-spacing:.005em; }
  .features { margin-top:42px; display:flex; align-items:stretch; justify-content:center; }
  .feature { min-width:246px; padding:0 22px; border-left:1px solid rgba(255,255,255,.14); }
  .feature:first-child { border-left:0; }
  .feature b { display:block; font-size:27px; line-height:1.1; font-weight:900; color:var(--gold); letter-spacing:.02em; }
  .feature span { display:block; margin-top:9px; font-size:13px; line-height:1.2; font-weight:700; letter-spacing:.20em; color:rgba(239,233,218,.53); }
  .foot { margin-top:40px; display:flex; flex-direction:column; align-items:center; gap:15px; }
  .open { display:inline-flex; align-items:center; gap:14px; font-size:21px; line-height:1.2; font-weight:700; letter-spacing:.31em; color:var(--gold); }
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
    <div class="badge">TON SITE · TON STORAGE</div>
  </div>
  <div class="hero">
    <div class="aura"></div>
    <div class="orbit o2"></div>
    <div class="orbit o1"></div>
    <div class="star-core"></div>
    <span class="star white s1"></span>
    <span class="star gold s2"></span>
    <span class="star white s3"></span>
    <span class="star gold s4"></span>
    <div class="domain"><i></i>yourname.ton</div>
  </div>
  <div class="copy">
    <div class="kicker">PUBLISH FROM MY SPACES</div>
    <h1>YOUR OWN<br><span>TON SITE</span></h1>
    <p class="sub">Every Space gets its own .ton door. The scene goes to TON Storage and the TON Site is live in Telegram.</p>
    <div class="features">
      <div class="feature"><b>TON SITE</b><span>YOUR .TON ADDRESS</span></div>
      <div class="feature"><b>TON STORAGE</b><span>SCENE BAG</span></div>
      <div class="feature"><b>1 SIGN</b><span>TWO DNS RECORDS</span></div>
    </div>
    <div class="foot">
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
  glowStar(812, 330, 2.1, 'rgba(255,255,255,.95)', .55);
  glowStar(196, 470, 1.7, 'rgba(255,201,77,.95)', .5);
})();
</script>
</body>
</html>`;

const htmlPath = path.join(ROOT, 'promo/metaspace-space-ton-site.html');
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
  await page.screenshot({ path: path.join(ROOT, 'promo/metaspace-space-ton-site.png') });
  console.log('poster saved', path.join(ROOT, 'promo/metaspace-space-ton-site.png'));
  await browser.close();
})().catch(err => { console.error(err); process.exit(1); });
