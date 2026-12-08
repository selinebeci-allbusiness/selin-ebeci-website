#!/usr/bin/env python3
"""Build selinebeci.com from src/pages into site/.

Each page in src/pages starts with a JSON comment:
  <!-- {"title": "...", "description": "...", "path": "/speaking"} -->
The rest of the file is the page body. Shared header and footer live below.

  python3 build.py            # production build (absolute links)
  python3 build.py --preview  # relative links, noindex (for previews)
"""
import hashlib, json, re, shutil, sys
from datetime import date
from pathlib import Path

CSS_VER = hashlib.md5((Path(__file__).parent / "src/assets/styles.css").read_bytes()).hexdigest()[:8]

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

NAV = [("About Selin", "/about"), ("The Method", "/method"), ("Packages", "/packages"),
       ("Book a Free Session", "/strategy"), ("Testimonials", "/testimonials"),
       ("Speaking", "/speaking"), ("Blog", "/blog"), ("Free Guide", "/free-guide")]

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


def header(current, minimal=False):
    if minimal:
        return '''<header class="site-header minimal">
  <a class="name-left" href="/" aria-label="Selin Ebeci, home"><img src="/assets/brand/selin.svg" alt="Selin" width="1017" height="672"></a>
  <span></span>
  <a class="name-right" href="/" tabindex="-1" aria-hidden="true"><img src="/assets/brand/ebeci.svg" alt="" width="1017" height="672"></a>
  <a class="nav-cta min-cta" href="#book">Book a free call</a>
</header>'''
    links = []
    for label, href in NAV:
        cls = ' class="nav-cta"' if href == "/strategy" else ""
        cur = ' aria-current="page"' if href == current else ""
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
    <a href="{AUTHENTIC}/terms-and-conditions">Terms and Conditions</a>
  </div>
</div></footer>'''


SCRIPT = '''<script>
document.getElementById('f-year').textContent = new Date().getFullYear();
var t = document.querySelector('.menu-toggle'), n = document.getElementById('site-nav');
t.addEventListener('click', function () { var o = t.getAttribute('aria-expanded') === 'true'; t.setAttribute('aria-expanded', String(!o)); document.body.classList.toggle('nav-open', !o); });
n.addEventListener('click', function (e) { if (e.target.tagName === 'A') { t.setAttribute('aria-expanded', 'false'); document.body.classList.remove('nav-open'); } });
if (/[?&]static/.test(location.search)) document.documentElement.classList.add('no-anim');
var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { rootMargin: '0px 0px -8% 0px' }) : null;
document.querySelectorAll('.reveal').forEach(function (el) { io ? io.observe(el) : el.classList.add('in'); });
</script>'''


def layout(meta, body):
    path = meta["path"]
    url = SITE_URL + (path if path != "/" else "/")
    robots = '<meta name="robots" content="noindex">' if PREVIEW or meta.get("hidden") else ""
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
{robots}
<link rel="icon" type="image/png" sizes="32x32" href="/assets/brand/favicon-32.png?v=s1">
<link rel="icon" type="image/png" sizes="256x256" href="/assets/brand/favicon.png?v=s1">
<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png?v=s1">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Mulish:wght@400;600;800&family=Outfit:wght@200;300;400&display=swap">
<link rel="stylesheet" href="https://use.typekit.net/{ADOBE_FONTS_ID}.css">
<link rel="stylesheet" href="/assets/styles.css?v={CSS_VER}">
</head>
<body class="page-{path.strip("/").replace("/", "-") or "home"}">
<a class="skip" href="#main">Skip to content</a>
{header("/blog" if path.startswith("/blog/") else path, meta.get("minimal", False))}
<main id="main">
{body}
</main>
{FOOTER}
{SCRIPT}
</body>
</html>
'''


REVIEWERS = {
    "brendan": ("Brendan Browning", 454), "joe": ("Joe Ashford", 538), "lily": ("Lily Rose McDonald", 433),
    "morgan": ("Morgan Minchin", 202), "natua": ("Natua Metuarau", 391), "randall": ("Randall Griffith", 307),
}


def reviews(m):
    """{{REVIEWS:joe,lily}} -> grid of Google review cards (screenshots), linking to the Google reviews page."""
    keys = [k.strip() for k in m.group(1).split(",")]
    cards = "".join(
        f'<figure class="greview reveal"><a href="{{{{GOOGLE}}}}" target="_blank" rel="noopener">'
        f'<img src="/assets/img/reviews/google-review-{k}.png" alt="Google review by {REVIEWERS[k][0]}, 5 stars" '
        f'width="384" height="{REVIEWERS[k][1]}" loading="lazy"></a></figure>' for k in keys)
    cls = "greviews" + (" two" if len(keys) == 2 else "")
    return (f'<div class="{cls}">{cards}</div>'
            '<p class="greviews-more"><a class="rating" href="{{GOOGLE}}" target="_blank" rel="noopener">'
            '<span class="stars" aria-hidden="true">★★★★★</span> Read all 26 five-star Google reviews</a></p>')


def fill(text):
    text = re.sub(r"\{\{REVIEWS:([a-z, ]+)\}\}", reviews, text)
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
        html = layout(meta, body)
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
