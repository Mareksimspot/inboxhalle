# Inbox.lv Ledus halle — Ledus noslodze (UHD Signage)

UHD landscape (3840×2160) ice rink weekly timetable designed for Spotlightsignage players, hosted at `https://max.lv/inboxhalle/`.

## How it works

- `api.php` fetches the published Google Sheet CSV (`gid=762440128`), parses the 7 Mon–Sun columns and time ranges into JSON, and caches the last good response in `cache/schedule.json` (TTL 2 minutes). If Google Sheets is temporarily unreachable, screens continue displaying the cached schedule.
- `index.html`, `styles.css`, and `app.js` render the full 7-day timetable natively with proportional viewport scaling (`3840×2160` UHD, `1920×1080` Full HD, and other 16:9 screens), self-hosted Inter fonts with Latvian diacritics, a live header clock, and highlighting for today's column plus the active (`TAGAD`) and next (`NĀKAMAIS`) ice sessions.
- The frontend uses ES5-compatible JavaScript (`XMLHttpRequest`) and polls silently every 3 minutes without page reload flashes.

## Preview & query options

Run locally with PHP:

```bash
php -S 127.0.0.1:8080
```

Supported query parameters:

- `?now=2026-12-10T16:30` (or `?date=2026-12-10&time=16:30`) — simulate any date and time to preview today's column and active/next session highlights.
- `?highlight=0` — disable today and active-session highlighting.

## Configuration

Copy `config.example.php` to `config.php` to change `sheet_id`, `gid`, `cache_ttl`, or `timezone` without editing `api.php`.

## Deploying to max.lv/inboxhalle/

```bash
chmod +x scripts/deploy-maxlv.sh
CPANEL_API_TOKEN=... scripts/deploy-maxlv.sh
```
