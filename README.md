# selinebeci.com

Website for Selin Ebeci, Hypnotherapy for Elite Performance.

- `src/pages/` one file per page (Home, About, Speaking, Free Guide, Strategy). Each starts with a small settings line (title, description, address).
- `src/assets/` styles, brand logos and images.
- `build.py` builds the site into `site/`.

Publishing: every change pushed to `main` on GitHub (selinebeci-allbusiness/selin-ebeci-website) is built and published to www.selinebeci.com automatically.

Build: `python3 build.py` (live site) or `python3 build.py --preview` (opens straight from the folder, links work without a server).

Placeholders to finish before launch: Free Guide image, guide title and download/sign-up connection; Terms and Conditions page (currently links to the Authentic Self terms); booking calendar (currently the Authentic Self Acuity calendar).
