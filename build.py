#!/usr/bin/env python3
"""Build selinebeci.com from src/pages into site/.

Each page in src/pages starts with a JSON comment:
  <!-- {"title": "...", "description": "...", "path": "/speaking"} -->
The rest of the file is the page body. Shared header and footer live below.

  python3 build.py            # production build (absolute links)
  python3 build.py --preview  # relative links, noindex (for previews)
"""
import hashlib, html, json, re, shutil, sys
from datetime import date
from pathlib import Path

CSS_VER = hashlib.md5((Path(__file__).parent / "src/assets/styles.css").read_bytes()).hexdigest()[:8]
JS_VER = hashlib.md5((Path(__file__).parent / "src/assets/booking.js").read_bytes()).hexdigest()[:8]
YOGA_VER = hashlib.md5(b"".join((Path(__file__).parent / "src/assets" / n).read_bytes() for n in ("yoga.css", "yoga.js", "yoga-login.js", "yoga-pay.js"))).hexdigest()[:8]
SESSIONS_JS_VER = hashlib.md5((Path(__file__).parent / "src/assets/book-sessions.js").read_bytes()).hexdigest()[:8]

ROOT = Path(__file__).parent
SRC, OUT = ROOT / "src", ROOT / "site"
PREVIEW = "--preview" in sys.argv

SITE_URL = "https://www.selinebeci.com"
BOOKING_URL = "https://authenticselfhypnotherapy.as.me/?appointmentType=101316430"
AUTHENTIC = "https://www.authenticselfhypnotherapy.com.au"
EMAIL = "hello@selinebeci.com"
PHONE_DISPLAY, PHONE_TEL = "0466 480 926", "+61466480926"
INSTAGRAM = "https://www.instagram.com/selinonthemind/"
FACEBOOK = "https://www.facebook.com/selinebecihypnotherapy"
GOOGLE_REVIEWS = ("https://www.google.com/maps/place/Selin+Ebeci+Hypnotherapy/@-28.6345903,153.5846361,17z/"
                  "data=!4m8!3m7!1s0x6b9063ed61006ce5:0x63cf826f93681525!8m2!3d-28.6345903!4d153.587211!9m1!1b1!16s%2Fg%2F11y3mckg40"
                  "?entry=ttu&g_ep=EgoyMDI2MTIwMi4wIKXMDSoASAFQAw%3D%3D")
ADOBE_FONTS_ID = "hfx0nru"
META_PIXEL_ID = "1191668803412601"  # Meta dataset "Selin Ebeci Website"
# Pages opened from a client's private link (?token=, ?c=...). No Meta Pixel here, and the link is kept out of the
# referrer, so the private address never reaches Meta from the next page either.
PRIVATE_PAGES = {"/booking", "/book-sessions", "/next-steps", "/strategy/booked"}

NAV = [("About Selin", "/about"), ("The Method", "/method"), ("Packages", "/packages"),
       ("Testimonials", "/testimonials"), ("Speaking", "/speaking"),
       ("Book Your Free Strategy Session", "/strategy"),
       ("Blog", "/blog"), ("Free Guide", "/free-guide"), ("Buy My Book", "/book"),
       ("Yoga at Coorabell", "/yoga")]

YOGA_NAV = [("About Selin", "/yoga/about"), ("Pricing", "/yoga/#plans"), ("Holiday Pass", "/yoga/holiday-pass"), ("Timetable", "/yoga/#classes"),
            ("Get in Touch", "/yoga/contact"), ("Join the Waitlist", "/yoga/#yoga-updates"), ("Member Login", "/yoga/#login"),
            ("Book a First Class Free", "/yoga/?offer=free#classes")]

ICON = {
    "pin": '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    "globe": '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    "mail": '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    "phone": '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
    "ig": '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".6"/>',
    "fb": '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M15.5 8H14a2 2 0 0 0-2 2v11M9.5 13h5"/>',
}
def icon(name):
    return f'<svg class="f-icon" viewBox="0 0 24 24" aria-hidden="true">{ICON[name]}</svg>'


def header(current, minimal=False, yoga=False):
    # Yoga at Coorabell pages (/yoga and everything under it): the yoga menu (like Bloom Yoga Ballina's), no hypnotherapy links.
    if yoga:
        links = []
        for label, href in YOGA_NAV:
            cls = ' class="nav-cta" data-yt-mode="free"' if "offer=free" in href else (' class="nav-login" data-yt-login' if href.endswith("#login") else "")
            cur = ' aria-current="page"' if href.rstrip("/") == current.rstrip("/") else ""
            links.append(f'<a href="{href}"{cls}{cur}>{label}</a>')
        return f'''<header class="site-header yoga-header">
  <a class="name-left" href="/yoga/" aria-label="Yoga with Selin, home"><img src="/assets/brand/selin.svg" alt="Selin" width="1017" height="672"></a>
  <nav class="nav" id="site-nav" aria-label="Main">{"".join(links)}</nav>
  <a class="name-right" href="/yoga/" tabindex="-1" aria-hidden="true"><img src="/assets/brand/ebeci.svg" alt="" width="1017" height="672"></a>
  <button class="menu-toggle" aria-expanded="false" aria-controls="site-nav"><span></span><span></span><span class="visually-hidden">Menu</span></button>
</header>'''
    if minimal:
        # A minimal page can name its own header button: "minimal": ["Reserve my copy", "#order"].
        label, href = minimal if isinstance(minimal, list) else ("Book your free strategy session", "/strategy")
        return f'''<header class="site-header minimal">
  <a class="name-left" href="/" aria-label="Selin Ebeci, home"><img src="/assets/brand/selin.svg" alt="Selin" width="1017" height="672"></a>
  <span></span>
  <a class="name-right" href="/" tabindex="-1" aria-hidden="true"><img src="/assets/brand/ebeci.svg" alt="" width="1017" height="672"></a>
  <a class="nav-cta min-cta" href="{href}">{label}</a>
</header>'''
    links = []
    for label, href in NAV:
        cls = ' class="nav-cta"' if href.startswith("/strategy") else ""
        if href == "/yoga":
            cls = ' class="nav-yoga"'
        cur = ' aria-current="page"' if href.split("#")[0] == current else ""
        links.append(f'<a href="{href}"{cls}{cur}>{label}</a>')
    return f'''<header class="site-header">
  <a class="name-left" href="/" aria-label="Selin Ebeci, home"><img src="/assets/brand/selin.svg" alt="Selin" width="1017" height="672"></a>
  <nav class="nav" id="site-nav" aria-label="Main">{"".join(links)}</nav>
  <a class="name-right" href="/" tabindex="-1" aria-hidden="true"><img src="/assets/brand/ebeci.svg" alt="" width="1017" height="672"></a>
  <button class="menu-toggle" aria-expanded="false" aria-controls="site-nav"><span></span><span></span><span class="visually-hidden">Menu</span></button>
</header>'''


FOOTER = f'''<footer class="site-footer"><div class="footer-inner">
  <a class="f-logo" href="/" aria-label="Selin Ebeci, home"><img src="/assets/brand/selin.svg" alt="Selin" width="1017" height="672"><img src="/assets/brand/ebeci.svg" alt="Ebeci" width="1017" height="672"></a>
  <ul class="f-list">
    <li>{icon("pin")}<span>Byron Bay NSW and Online, worldwide</span></li>
    <li>{icon("globe")}<a href="/">www.selinebeci.com</a></li>
    <li>{icon("mail")}<a href="mailto:{EMAIL}">{EMAIL}</a></li>
    <li>{icon("phone")}<a href="tel:{PHONE_TEL}">{PHONE_DISPLAY}</a></li>
    <li>{icon("ig")}<a href="{INSTAGRAM}" target="_blank" rel="noopener">@selinonthemind</a></li>
    <li>{icon("fb")}<a href="{FACEBOOK}" target="_blank" rel="noopener">Facebook</a></li>
  </ul>
  <div class="f-legal">
    <p class="f-copy">&copy; <span id="f-year">{date.today().year}</span> Selin Ebeci Hypnotherapy</p>
    <a href="/faq">Hypnotherapy FAQ</a>
    <a href="/terms-and-conditions">Terms and Conditions</a>
    <a href="/privacy-policy">Privacy Policy</a>
    <button type="button" id="cookie-settings" hidden>Cookie settings</button>
  </div>
</div></footer>'''


# Yoga at Coorabell pages (meta "footer": "yoga"): the yoga business's own details and links.
YOGA_FOOTER = f'''<footer class="site-footer yoga-footer"><div class="footer-inner">
  <a class="f-logo" href="/yoga/" aria-label="Yoga with Selin"><img src="/assets/brand/selin.svg" alt="Selin" width="1017" height="672"><img src="/assets/brand/ebeci.svg" alt="Ebeci" width="1017" height="672"></a>
  <ul class="f-list">
    <li>{icon("pin")}<a href="https://www.google.com/maps/search/?api=1&amp;query=Coorabell+Hall+565+Coolamon+Scenic+Drive+Coorabell+NSW+2479" target="_blank" rel="noopener">Coorabell Hall, 565 Coolamon Scenic Drive, Coorabell NSW</a></li>
    <li>{icon("globe")}<a href="/yoga/">www.selinebeci.com/yoga</a></li>
    <li>{icon("mail")}<a href="mailto:yoga@selinebeci.com">yoga@selinebeci.com</a></li>
    <li>{icon("phone")}<a href="tel:{PHONE_TEL}">{PHONE_DISPLAY}</a></li>
    <li>{icon("ig")}<a href="https://www.instagram.com/selinonthemat/" target="_blank" rel="noopener">@selinonthemat</a></li>
  </ul>
  <div class="f-legal">
    <p class="f-copy">&copy; <span id="f-year">{date.today().year}</span> Yoga with Selin</p>
    <a href="/yoga/?offer=free#classes">Book a First Class Free</a>
    <a href="/yoga/contact">Get in Touch</a>
    <a href="/yoga/account/">My Account</a>
    <a href="/privacy-policy">Privacy Policy</a>
  </div>
</div></footer>'''


SCRIPT = '''<script>
document.getElementById('f-year').textContent = new Date().getFullYear();
var t = document.querySelector('.menu-toggle'), n = document.getElementById('site-nav');
// Minimal pages (ads landing pages) have no menu: skip it, so the rest of this script (the fade-ins) still runs.
if (t) t.addEventListener('click', function () { var o = t.getAttribute('aria-expanded') === 'true'; t.setAttribute('aria-expanded', String(!o)); document.body.classList.toggle('nav-open', !o); });
if (n) n.addEventListener('click', function (e) { if (e.target.tagName === 'A') { t.setAttribute('aria-expanded', 'false'); document.body.classList.remove('nav-open'); } });
if (/[?&]static/.test(location.search)) document.documentElement.classList.add('no-anim');
var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { rootMargin: '0px 0px -8% 0px' }) : null;
document.querySelectorAll('.reveal').forEach(function (el) { io ? io.observe(el) : el.classList.add('in'); });
</script>'''


def uses_pixel(meta):
    """The Meta Pixel is never used on clients' private pages or the yoga pages."""
    return not (PREVIEW or meta["path"] in PRIVATE_PAGES or meta["path"].startswith("/yoga"))


def pixel(meta):
    """Meta Pixel, only after the visitor accepts it in the banner below (choice kept 12 months in localStorage "sbMetaPixel").
    Without a yes, window.fbq doesn't exist, so Lead (/free-guide/thank-you) and Schedule (booking.js) aren't sent either.
    autoConfig is off so Meta doesn't collect button clicks or form details by itself."""
    if not uses_pixel(meta):
        return ""
    return f'''<script>
window.sbPixelChoice = function () {{ try {{ var c = JSON.parse(localStorage.getItem('sbMetaPixel')); return c && Date.now() - c.at < 31536e6 ? c.choice : null; }} catch (e) {{ return null; }} }};
window.sbLoadPixel = function () {{
!function(f,b,e,v,n,t,s){{if(f.fbq)return;n=f.fbq=function(){{n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)}};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('set','autoConfig',false,'{META_PIXEL_ID}');
fbq('init','{META_PIXEL_ID}');
fbq('track','PageView');
}};
if (window.sbPixelChoice() === 'yes') window.sbLoadPixel();
</script>'''


def consent_banner(meta):
    if not uses_pixel(meta):
        return ""
    return '''<section class="consent" id="consent" role="region" aria-labelledby="consent-title" tabindex="-1" hidden>
  <h2 id="consent-title">Is it OK to use the Meta Pixel?</h2>
  <p>If you accept, Meta (Facebook and Instagram) will receive the pages you visit here and whether you request the free guide or book a free session. Because this is a hypnotherapy website, that could suggest something about your health or wellbeing. We use it to measure our ads and show them to you and others.</p>
  <p>The website works the same either way. <a href="/privacy-policy">Privacy Policy</a></p>
  <div class="consent-actions"><button class="btn" type="button" data-consent="yes">Accept</button><button class="btn" type="button" data-consent="no">No thanks</button></div>
</section>
<script>
(function () {
  var box = document.getElementById('consent'), open = document.getElementById('cookie-settings');
  function show(on) { box.hidden = !on; document.body.classList.toggle('consent-open', on); }
  if (open) { open.hidden = false; open.addEventListener('click', function () { show(true); box.focus(); }); }
  box.addEventListener('click', function (e) {
    var choice = e.target.getAttribute('data-consent');
    if (!choice) return;
    var before = window.sbPixelChoice();
    try { localStorage.setItem('sbMetaPixel', JSON.stringify({ choice: choice, at: Date.now() })); } catch (err) {}
    show(false);
    if (choice === 'yes') { if (!window.fbq) window.sbLoadPixel(); return; }
    // Changed from yes to no: remove Meta's cookies and reload, so the pixel is gone from this page too.
    ['_fbp', '_fbc'].forEach(function (n) { ['', ';domain=.selinebeci.com', ';domain=' + location.hostname].forEach(function (d) { document.cookie = n + '=;path=/;max-age=0' + d; }); });
    if (window.fbq || before === 'yes') location.reload();
  });
  if (!window.sbPixelChoice()) show(true);
})();
</script>'''


def layout(meta, body):
    path = meta["path"]
    url = SITE_URL + (path if path != "/" else "/")
    robots = '<meta name="robots" content="noindex">' if PREVIEW or meta.get("hidden") else ""
    referrer = '<meta name="referrer" content="strict-origin">' if path in PRIVATE_PAGES else ""
    return f'''<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{meta["title"]}</title>
<meta name="description" content="{meta["description"]}">
<link rel="canonical" href="{SITE_URL + meta["canonical"] if meta.get("canonical") else url}">
<meta property="og:title" content="{meta["title"]}">
<meta property="og:description" content="{meta["description"]}">
<meta property="og:image" content="{SITE_URL}/assets/img/{meta.get("og", "selin-beach-white.jpg")}">
<meta property="og:url" content="{url}">
{robots}{referrer}
<link rel="icon" type="image/png" sizes="32x32" href="/assets/brand/favicon-32.png?v=s1">
<link rel="icon" type="image/png" sizes="256x256" href="/assets/brand/favicon.png?v=s1">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png?v=s1">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mulish:wght@400;600;800&family=Outfit:wght@200;300;400&display=swap">
<link rel="stylesheet" href="https://use.typekit.net/{ADOBE_FONTS_ID}.css">
<link rel="stylesheet" href="/assets/styles.css?v={CSS_VER}">
{pixel(meta)}
</head>
<body class="page-{path.strip("/").replace("/", "-") or "home"}">
<a class="skip" href="#main">Skip to content</a>
{header("/blog" if path.startswith("/blog/") else path, meta.get("minimal", False), meta.get("footer") == "yoga")}
<main id="main">
{body}
</main>
{YOGA_FOOTER if meta.get('footer') == 'yoga' else FOOTER}
{consent_banner(meta)}
{SCRIPT}
</body>
</html>
'''


REVIEWERS = {
    "brendan": ("Brendan Browning", 454), "joe": ("Joe Ashford", 538), "lily": ("Lily Rose McDonald", 433),
    "morgan": ("Morgan Minchin", 202), "natua": ("Natua Metuarau", 391), "randall": ("Randall Griffith", 307),
}


REVIEW_TEXT = {'brendan': "I had my first hypnotherapy session with Selin and was genuinely impressed. I went in a bit skeptical but she put me at ease straight away and guided me through the whole process really well. I went much deeper into the state than I expected, while still feeling completely in control the entire time.|What stood out was how naturally the session flowed. Selin has a calm, grounded presence and she's clearly skilled at guiding you to useful insights without forcing anything. I came away with a much clearer understanding of some patterns I'd been stuck in, and it left me feeling very peaceful but motivated to grow further.|I'd recommend Selin to anyone curious about hypnotherapy, even if you're not sure it's for you. Selin makes it a comfortable, completely professional and impactful experience.", 'randall': "I myself am a certified hypnotherapist and I have used Selin's talents off and on for more than a year. She is, by all measures, an exceptional hypnotherapist who takes a methodical and careful approach to one's issues and then develops an individualized session based on your responses. As the other reviews mentioned, she is an outstanding listener, completely non-judgmental and a wonderful guide. I have spontaneously arrived at solutions to my issues with her guidance and suggestions. I could not recommend her more highly.", 'joe': "My hypnotherapy session with Selin was a truly unique experience—unlike anything I've done before. It was incredibly imaginative and deeply visual, almost like being guided through a vivid inner journey crafted specifically for me. The way she led the session made it feel both mystical and grounded, with each step flowing logically and purposefully.|What stood out most was how meaningful it all felt. Every image, feeling, and moment seemed to connect to something deeper within me, and by the end of it, I had a clearer understanding of myself and my patterns. Selin has a real gift for weaving together intuition, insight, and clarity in a way that feels both creative and profoundly healing.|I came out of it feeling shifted—more connected, more aware, and more in tune with what I truly need. I can't recommend her enough if you're looking for an experience that is not only therapeutic but also beautifully imaginative and soul-level meaningful.", 'lily': "I've have done 6 sessions with Selin and it has genuinely changed my life.|When I started I was navigating PTSD and feeling really stuck. Selin has a gift for helping you access the subconscious where I discovered some deeply rooted limiting beliefs and memories that were holding me back. We've done incredible work on rewiring those beliefs and reprocessing old memories that were keeping me stuck.|Her container is very calming and safe. I always leave sessions feeling freer and more like myself.|Highly recommend if you're doing deep healing work! So greatful for Selin 💕💕", 'natua': "I have worked with Selin over 6 session to initially to understand and stop my nail biting. after the first session I had stopped! This was a chronic issue for me and felt like this was the only thing that could help me. From our first meeting on an online face call Seline was really helpful, kind,generous and a great communicator she was very flexible and intuitive into know what my needs were. Along side the nail bitting I did sessions on other areas of my life which needed addressing as they came up in sessions.|I'm planning on doing more sessions with Seline as I've found hypnotherapy is a very effective way to help problems which feel like they are stuck or dwell in the subconscious mind.", 'morgan': 'Selin is an incredible hypnotherapist. She is a very passionate and caring individual, her sessions always feel like a safe space to be vulnerable, share and heal. Selin is a very dedicated and experienced professional and I would definitely recommend her to all'}


def reviews(m):
    """{{REVIEWS:joe,lily}} -> grid of Google review cards (screenshots + the review as text), linking to the Google reviews page.
    {{REVIEWS_NOLINK:...}} leaves out the 'Read all 26' line."""
    nolink, keys = m.group(1), [k.strip() for k in m.group(2).split(",")]
    def card(k):
        paras = "".join(f"<p>{html.escape(p)}</p>" for p in REVIEW_TEXT[k].split("|"))
        return (f'<figure class="greview reveal"><a href="{{{{GOOGLE}}}}" target="_blank" rel="noopener">'
                f'<img src="/assets/img/reviews/google-review-{k}.png" alt="Google review by {REVIEWERS[k][0]}, five stars" '
                f'width="384" height="{REVIEWERS[k][1]}" loading="lazy"></a>'
                f'<details class="greview-text"><summary>Read as text</summary><blockquote>{paras}'
                f'<footer>{REVIEWERS[k][0]}, Google review, five stars</footer></blockquote></details></figure>')
    cls = "greviews" + (" two" if len(keys) == 2 else "")
    more = "" if nolink else ('<p class="greviews-more"><a class="rating" href="{{GOOGLE}}" target="_blank" rel="noopener">'
                              '<span class="stars" aria-hidden="true">★★★★★</span> Read all 26 five-star Google reviews</a></p>')
    return f'<div class="{cls}">{"".join(card(k) for k in keys)}</div>' + more


def fill(text):
    text = re.sub(r"\{\{REVIEWS(_NOLINK)?:([a-z, ]+)\}\}", reviews, text)
    return (text.replace("{{BOOK}}", "/strategy").replace("{{BOOKING_URL}}", BOOKING_URL)
                .replace("{{AUTHENTIC}}", AUTHENTIC).replace("{{EMAIL}}", EMAIL)
                .replace("{{GOOGLE}}", GOOGLE_REVIEWS).replace("{{PHONE_TEL}}", PHONE_TEL))


def relative_links(html, path):
    depth = 0 if path == "/" else path.strip("/").count("/") + 1
    prefix = "./" if depth == 0 else "../" * depth
    def sub(m):
        attr, url = m.group(1), m.group(2)
        url = url[1:]
        if url.startswith("#") or url == "":
            url = (prefix + "index.html" + url) if url else prefix + "index.html"
        elif "." not in url.split("/")[-1].split("#")[0]:
            base, _, frag = url.partition("#")
            url = prefix + base.rstrip("/") + "/index.html" + ("#" + frag if frag else "")
        else:
            url = prefix + url
        return f'{attr}="{url}"'
    html = re.sub(r'(href|src|poster|action)="(/(?!/)[^"]*)"', sub, html)
    return re.sub(r'url\(/(?!/)', "url(" + prefix, html)


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(SRC / "assets", OUT / "assets")
    pages = []
    for f in sorted((SRC / "pages").glob("*.html")):
        raw = f.read_text()
        m = re.match(r"\s*<!--\s*(\{.*?\})\s*-->\s*", raw, re.S)
        meta = json.loads(m.group(1)); body = fill(raw[m.end():])
        html = layout(meta, body).replace('src="/assets/booking.js"', f'src="/assets/booking.js?v={JS_VER}"')
        for n in ("yoga.css", "yoga.js", "yoga-login.js", "yoga-pay.js"):
            html = html.replace(f'/assets/{n}"', f'/assets/{n}?v={YOGA_VER}"')
        html = html.replace('src="/assets/book-sessions.js"', f'src="/assets/book-sessions.js?v={SESSIONS_JS_VER}"')
        if PREVIEW:
            html = relative_links(html, meta["path"])
        dest = OUT / meta["path"].strip("/") / "index.html" if meta["path"] != "/" else OUT / "index.html"
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(html)
        pages.append(meta)
    if PREVIEW:
        css = (OUT / "assets/styles.css").read_text()
        (OUT / "assets/styles.css").write_text(re.sub(r'url\(/assets/', "url(./", css))
    else:
        (OUT / "CNAME").write_text("www.selinebeci.com\n")
    (OUT / "robots.txt").write_text("User-agent: *\n" + ("Disallow: /\n" if PREVIEW else f"Allow: /\nSitemap: {SITE_URL}/sitemap.xml\n"))
    urls = "".join(f"<url><loc>{SITE_URL}{p['path']}</loc></url>" for p in pages if not p.get("hidden"))
    (OUT / "sitemap.xml").write_text(f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n')
    print(f"Built {len(pages)} pages into {OUT}{' (preview)' if PREVIEW else ''}")


if __name__ == "__main__":
    main()
